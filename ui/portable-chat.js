import {
    PORTABLE_CHAT_MAX_BYTES, PORTABLE_MODULES, buildPortableChatPackage,
    createPortableImportPlan, parsePortableChatPackage, portableModuleLabel,
} from '../runtime/portable-chat-data.js';
import { normalizeSpaceHistory } from '../business/space/schema.js';

export function createPortableImportOverlay({ document = globalThis.document, stylesheetUrl, themeClass }) {
    const blockedEvents = ['keydown', 'keyup', 'pointerdown', 'mousedown', 'touchstart', 'click'];
    let activePortableImportOverlayClose = null;

    function closeActivePortableImportOverlay() {
        activePortableImportOverlayClose?.();
    }

    function mountPortableImportOverlay() {
        closeActivePortableImportOverlay();
        document.getElementById('sp-portable-import-overlay')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'sp-portable-import-overlay';
        // Explicit viewport dimensions also cover ST's transformed html with a fixed body.
        overlay.style.cssText = 'all:initial;position:fixed;inset:0;width:100dvw;height:100dvh;z-index:2147483647';
        const shadow = overlay.attachShadow({ mode: 'open' });
        const overlayTheme = themeClass();
        shadow.innerHTML = `<link rel="stylesheet" href="${stylesheetUrl}">
          <div class="sp-progress-overlay"><div class="sp-root sp-progress-card sp-dialog-sheet ${overlayTheme}" role="dialog" aria-modal="true">
            <div class="sp-dialog-head">正在导入所选模块</div>
            <div data-sp-portable-status class="sp-dialog-body">正在应用所选模块并更新界面…</div>
        </div></div>`;
        const block = event => { if (!overlay.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); } };
        for (const name of blockedEvents) document.addEventListener(name, block, true);
        document.documentElement.appendChild(overlay);
        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            for (const name of blockedEvents) document.removeEventListener(name, block, true);
            overlay.remove();
            if (activePortableImportOverlayClose === close) activePortableImportOverlayClose = null;
        };
        activePortableImportOverlayClose = close;
        return { close };
    }

    return { mountPortableImportOverlay, closeActivePortableImportOverlay };
}

export function createPortableChatActions({
    customDialog, showToast, copyPlainText, mountPortableImportOverlay,
    portableStorageAvailable, storageChatIdentity, storageChatStillCurrent,
    currentPortableRoots, commitPortableImport, refreshPortableImportedModules,
}) {
    function portableModuleSummary(portablePackage, id) {
        if (id === 'theater') return `${portablePackage.modules[id].saved.length} 条`;
        const entries = portablePackage.modules[id].entries || {};
        if (id === 'space') return `${normalizeSpaceHistory(entries['space-chat-user']).length} 条对话`;
        return `${Object.keys(entries).length} 项`;
    }

    function downloadPortablePackage(data) {
        const text = JSON.stringify(data);
        const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
        if (blob.size > PORTABLE_CHAT_MAX_BYTES) {
            showToast('所选数据超过 8 MB，无法导回。请分模块导出。', null, true);
            return null;
        }
        const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        anchor.href = url; anchor.download = `gouhua-modules-${stamp}.json`; anchor.style.display = 'none';
        document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        return text;
    }

    async function exportPortableModules(preselected = null) {
        if (!portableStorageAvailable('导出数据')) return false;
        const identity = storageChatIdentity();
        let selected = Array.isArray(preselected) ? preselected : null;
        if (!selected) {
            const result = await customDialog.selectMany({
                title: '导出当前聊天的构画数据',
                body: '按需勾选模块；默认不全选。至少选择一项。',
                choices: PORTABLE_MODULES.map(item => ({ value: item.id, label: item.label })),
                initialValues: [],
                confirmText: '导出所选模块', cancelText: '取消',
                validate: value => value.values.length ? '' : '请至少选择一个模块',
            });
            if (!result) return false;
            selected = result.values;
        }
        if (!storageChatStillCurrent(identity) || !portableStorageAvailable('导出数据')) return false;
        const built = buildPortableChatPackage({ selectedModules: selected, roots: currentPortableRoots() });
        if (!built.ok) {
            if (built.reason === 'no-content') {
                const emptyLabels = (built.emptyModules || selected).map(portableModuleLabel);
                await customDialog.choose({
                    title: '没有可导出的内容',
                    body: `所选模块没有内容：${emptyLabels.join('、')}。`,
                    note: '本次未生成导出文件。',
                    choices: [{ value: 'close', label: '知道了', primary: true }],
                });
            } else {
                showToast(built.message || '没有可导出的数据', null, true);
            }
            return false;
        }
        const text = downloadPortablePackage(built.package);
        if (!text) return false;
        const emptyLabels = built.emptyModules.map(portableModuleLabel);
        const exportedLabels = built.package.selectedModules.map(portableModuleLabel);
        if (emptyLabels.length) {
            await customDialog.choose({
                title: '导出完成',
                body: `已导出：${exportedLabels.join('、')}。无内容，已跳过：${emptyLabels.join('、')}。`,
                note: '已生成下载文件，文件中只包含有内容的模块。',
                choices: [{ value: 'close', label: '知道了', primary: true }],
            });
            return true;
        }
        showToast(`已导出 ${exportedLabels.join('、')}`, async () => {
            if (await copyPlainText(text)) showToast('数据包已复制');
        });
        return true;
    }

    async function importPortableFile(file, identity) {
        if (!file || !identity) return;
        if (file.size > PORTABLE_CHAT_MAX_BYTES) { showToast('数据包超过 8 MB 限制', null, true); return; }
        let text;
        try { text = await file.text(); }
        catch { showToast('无法读取这个文件', null, true); return; }
        if (!portableStorageAvailable('导入数据')) return;
        const parsed = parsePortableChatPackage(text);
        if (!parsed.ok) { showToast(`导入失败：${parsed.message}`, null, true); return; }
        const portablePackage = parsed.package;
        const picked = await customDialog.selectMany({
            title: '选择要导入的模块',
            body: '勾选的模块会替换目标聊天里的对应模块；未勾选模块原样保留。',
            choices: portablePackage.selectedModules.map(id => ({ value: id, label: `${portableModuleLabel(id)} · ${portableModuleSummary(portablePackage, id)}` })),
            initialValues: portablePackage.selectedModules,
            confirmText: '检查替换影响', cancelText: '取消',
            validate: value => value.values.length ? '' : '请至少选择一个模块',
        });
        if (!picked || !portableStorageAvailable('导入数据')) return;
        const previewRoots = currentPortableRoots();
        const preview = createPortableImportPlan({ roots: previewRoots, portablePackage, selectedModules: picked.values, targetChatId: identity.chatId });
        if (!preview.ok) { showToast(`导入失败：${preview.message || preview.reason}`, null, true); return; }
        const selectedLabels = picked.values.map(portableModuleLabel).join('、');
        const existingLabels = preview.existingModules.map(portableModuleLabel).join('、');
        const dateNote = picked.values.includes('points') && !picked.values.includes('calendar') ? '点会沿用目标聊天现有的历法。' : '';
        const decision = await customDialog.choose({
            title: '确认替换所选模块',
            body: `将导入：${selectedLabels}。${existingLabels ? `目标已有 ${existingLabels}，这些对应内容会被替换。` : '目标没有对应旧内容。'} 未选模块会保留。`,
            note: `${dateNote} 如需备份，可先导出目标当前的这些模块；导出后请重新选择文件继续导入。`,
            choices: [
                { value: 'cancel', label: '取消' },
                { value: 'backup', label: '先导出目标数据' },
                { value: 'apply', label: '确认导入', primary: true },
            ],
        });
        if (decision === 'backup') { await exportPortableModules(picked.values); return; }
        if (decision !== 'apply' || !portableStorageAvailable('导入数据')) return;
        const overlay = mountPortableImportOverlay();
        let result;
        try { result = await commitPortableImport({ identity, originalRoots: previewRoots, portablePackage, selectedModules: picked.values }); }
        catch (error) { result = { ok: false, reason: 'import-failed', error, commitState: 'not-dispatched' }; }
        overlay.close();
        if (result.ok && result.commitState === 'local-applied') {
            refreshPortableImportedModules(picked.values);
            showToast(`已导入：${selectedLabels}`);
            return;
        }
        const conflict = result.commitState === 'conflict' || String(result.reason || '').includes('conflict');
        showToast(conflict ? '目标模块在确认期间发生了变化，本次没有覆盖；请重新导入。' : '导入失败，所选模块未完成保存。', null, true);
    }

    return { importPortableFile, exportPortableModules };
}
