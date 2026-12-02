import { icon } from '../../utils/icons.js';
import { createCoordinateController } from './controller.js';
import { createCoordinateUI } from './ui.js';
import { captureMesText, sanitizeSnapshot, makePreview } from './capture.js';
import { createCoordinateRenderer, createFullscreenController, renderSpaceNoteContent } from './render.js';
import { clearReplyMarker, normalizeId, readReplyMarker, replyVersion, writeReplyMarker } from './identity.js';
import { SPACE_NOTE_KIND } from './schema.js';
import { createPanelFailureStore } from '../ui/panel-failure.js';

export function createCoordinateFeature({ repository, root = null, capture = captureMesText, ports = null, host = {} } = {}) {
    const ui = createCoordinateUI({ root });
    const controller = createCoordinateController({ repository, ui, capture: source => capture(source, { ports }) });
    const failureNotes = createPanelFailureStore({ escapeHtml: host.escapeHtml });
    const failureTarget = () => { const ctx = host.context?.() || {}; return JSON.stringify([String(ctx.chatId || ''), String(ctx.chatMetadata?.chat_id_hash || ''), String(ctx.name2 || ctx.character || '')]); };
    const renderFailure = () => {
        if (!root) return;
        root.querySelector('.sp-panel-failure-hint')?.remove();
        const html = failureNotes.html('coordinate', failureTarget());
        if (html) root.querySelector('.sp-anchor-head')?.insertAdjacentHTML('afterend', html);
    };
    let currentTheme = host.theme?.() || 'day';
    let renderToken = 0; let activeRender = null;
    const rendererImpl = createCoordinateRenderer({ repository, captureRender: () => activeRender, setBody: (html, request) => { if (!root || !request || activeRender !== request || request.token !== renderToken || !controller.isCurrent(request.revision)) return false; root.innerHTML = html; renderFailure(); return true; }, getState: () => { const state = ui.state?.() || {}; return { ...state, level: state.level || ui.route(), charName: state.charName, chatId: state.chatId || (state.level === 'items' ? state.itemId : null), itemId: state.itemId }; }, setState: next => ui.setRoute(next), getTheme: () => currentTheme, formatSpaceReply: host.formatSpaceReply, documentRef: host.document || globalThis.document, queryRoot: root });
    const renderCurrent = task => { const current = { token: ++renderToken, revision: controller.snapshotRevision() }; activeRender = current; return Promise.resolve(task()).finally(() => { if (activeRender === current) activeRender = null; }); };
    const renderer = new Proxy(rendererImpl, { get(target, key) { const value = target[key]; return typeof value === 'function' && ['render', 'chars', 'chats', 'items', 'full', 'tags'].includes(key) ? (...args) => renderCurrent(() => value.apply(target, args)) : value; } });
    const fullscreen = createFullscreenController({ body: root, sheet: host.sheet?.(), documentRef: host.document || globalThis.document });
    let initialized = false; let gestureCleanup = null;
    let savedItems = new Map();
    const busyReplies = new WeakSet();
    const buttonSources = new WeakMap();
    const buttonClicks = new WeakMap();
    const mutationErrorText = error => {
        const base = '本次操作未完成';
        if (error?.completedItemIds?.length) return `${base}（已有 ${error.completedItemIds.length} 条收藏完成去标签；刷新后会重读目录）`;
        if (error?.detailWritten) return `${base}（收藏详情已写入，但目录更新失败；本次操作未完成）`;
        if (error?.recovered) return `${base}（原收藏已恢复）`;
        if (error?.uncertain) return `${base}（存储状态未确认，请刷新后核实）`;
        return base;
    };
    const recordFloorFailure = (label, error, source, expected) => {
        if (!currentOperation(source, expected)) return;
        failureNotes.set('coordinate', failureTarget(), `上次${label}失败：${mutationErrorText(error)}`);
        renderFailure();
    };
    const mutationAttempts = new Map();
    const trackedMutation = (slot, label, run) => async (...args) => {
        const expected = controller.snapshotRevision(); const target = failureTarget();
        const attempt = (mutationAttempts.get(slot) || 0) + 1; mutationAttempts.set(slot, attempt);
        failureNotes.clear('coordinate', target); renderFailure();
        try {
            const result = await run(...args);
            if (controller.isCurrent(expected) && failureTarget() === target && mutationAttempts.get(slot) === attempt) { failureNotes.clear('coordinate', target); renderFailure(); }
            return result;
        } catch (error) {
            if (controller.isCurrent(expected) && failureTarget() === target && mutationAttempts.get(slot) === attempt) {
                failureNotes.set('coordinate', target, `上次${label}失败：${mutationErrorText(error)}`); renderFailure();
            }
            throw error;
        }
    };
    const messageAt = (ctx, mid) => { const id = Number(mid); return Number.isInteger(id) && id >= 0 ? ctx?.chat?.[id] : null; };
    const sourceFor = (ctx, mes) => { const mid = mes?.getAttribute?.('mesid'); const message = messageAt(ctx, mid); const version = replyVersion(message); return message && version ? { chatId: ctx?.chatId ?? null, mid: String(mid), message, version } : null; };
    const sameSource = (left, right) => !!left && !!right && normalizeId(left.chatId) === normalizeId(right.chatId) && left.mid === right.mid && left.message === right.message && left.version === right.version;
    const savedItemFor = (message, chatId) => { const marker = readReplyMarker(message); if (!marker) return null; const item = savedItems.get(marker.itemId); return item && normalizeId(item.chatId) === normalizeId(chatId) ? item : null; };
    const setButtonClass = (button, name, enabled) => { const next = Boolean(enabled); if (button?.classList?.contains?.(name) !== next) button?.classList?.toggle?.(name, next); };
    const setButtonAttribute = (button, name, value) => { const next = String(value); if (button?.getAttribute?.(name) !== next) button?.setAttribute?.(name, next); };
    const setButtonState = (button, saved) => { if (!button) return; const active = Boolean(saved); const title = active ? '已收藏 · 点击取消' : '收藏此楼'; setButtonClass(button, 'sp-anchor-saved', active); if (button.title !== title) button.title = title; setButtonAttribute(button, 'aria-label', title); setButtonAttribute(button, 'aria-pressed', active); };
    const bindButton = (button, source) => { if (button && source) buttonSources.set(button, source); };
    const buttonsFor = mes => Array.from(mes?.querySelectorAll?.('.sp-anchor-btn') || []);
    const removeButton = button => {
        const click = buttonClicks.get(button);
        if (click) button.removeEventListener?.('click', click);
        buttonClicks.delete(button);
        buttonSources.delete(button);
        button.remove();
    };
    const removeFloorButtons = mes => buttonsFor(mes).forEach(removeButton);
    const mountedButtons = () => host.managedFloors?.()?.flatMap(buttonsFor)
        ?? Array.from(host.document?.querySelectorAll?.('#chat .sp-anchor-btn') || []);
    const buttonsForSource = (mes, source) => buttonsFor(mes).filter(button => sameSource(buttonSources.get(button), source));
    const setReplyButtonState = (mes, source, saved) => buttonsForSource(mes, source).forEach(button => setButtonState(button, saved));
    const setReplyBusy = (mes, source, busy) => buttonsForSource(mes, source).forEach(button => setButtonClass(button, 'sp-anchor-busy', busy));
    const syncReplyBusy = mes => buttonsFor(mes).forEach(button => setButtonClass(button, 'sp-anchor-busy', busyReplies.has(buttonSources.get(button)?.message)));
    const refreshButton = (mes, button, { trusted = false, context = undefined } = {}) => {
        const ctx = context === undefined ? (host.context?.() || {}) : context; const source = sourceFor(ctx, mes); const bound = buttonSources.get(button);
        const sameMessage = bound && source && normalizeId(bound.chatId) === normalizeId(source.chatId) && bound.message === source.message;
        if (!bound || trusted || sameMessage) bindButton(button, source);
        const active = buttonSources.get(button);
        if (!sameSource(active, source)) return false;
        setButtonState(button, savedItemFor(source.message, source.chatId));
        setButtonClass(button, 'sp-anchor-busy', busyReplies.has(source.message));
        return true;
    };
    const currentOperation = (source, expected) => { const ctx = host.context?.() || {}; return sameSource(source, sourceFor(ctx, { getAttribute: name => name === 'mesid' ? source.mid : null })) && controller.isCurrent(expected); };
    const persistChat = async () => { if (typeof host.saveChatDebounced === 'function') return await host.saveChatDebounced(); if (typeof host.saveChat === 'function') return await host.saveChat(); };
    const persistMarker = async task => { try { if (task() === false) throw new Error('marker update rejected'); await persistChat(); return true; } catch (error) { host.warn?.('[SP anchor] 回复关联保存失败', error); return false; } };
    const refreshSavedKeys = async () => { try { const items = await repository.getAllItems(); savedItems = new Map(items.map(item => [normalizeId(item.id), item])); mountedButtons().forEach(btn => refreshButton(btn.closest('.mes'), btn)); } catch (error) { host.warn?.('[SP anchor] 读取已收藏键失败', error); } return new Set(savedItems.keys()); };
    const scanButtons = ({ rebindMessageId = null, floorElements = null, context = undefined } = {}) => {
        const doc = host.document;
        if (!doc) return;
        const settings = host.settings?.() || {};
        const inlineEnabled = settings.anchorInlineBtn !== false;
        const menuEnabled = settings.anchorMenuBtn === true;
        if (!host.enabled?.() || (!inlineEnabled && !menuEnabled)) {
            if (floorElements) Array.from(floorElements).forEach(removeFloorButtons);
            else mountedButtons().forEach(removeButton);
            return;
        }
        const hasExternalMenuEntry = menuEnabled && mountedButtons().some(button => {
            if (button.getAttribute('data-sp-anchor-entry') !== 'menu') return false;
            const classes = String(button.className || '').split(/\s+/).filter(Boolean);
            const mes = button.closest?.('.mes');
            return classes[0] === 'sp-anchor-menu-btn' && mes && button.parentElement === mes.querySelector?.('.mes_buttons');
        });
        const isTauriTavern = globalThis.__TAURITAVERN__?.abiVersion >= 1;
        const hasTrustedId = rebindMessageId !== null && rebindMessageId !== undefined && Number.isInteger(Number(rebindMessageId));
        const scanContext = context === undefined ? (host.context?.() || {}) : context;
        const floors = floorElements ?? host.managedFloors?.();
        const messages = floors ? Array.from(floors).filter(mes => mes.getAttribute('is_user') === 'false') : Array.from(doc.querySelectorAll('#chat .mes[is_user="false"]') || []);
        messages.forEach(mes => {
            const inlineTarget = isTauriTavern
                ? mes.querySelector('.mes_buttons')
                : (mes.querySelector('.mes_buttons, .extraMesButtons, .name_text') || mes.querySelector('.mes_block') || mes);
            const actionBar = hasExternalMenuEntry ? mes.querySelector('.mes_buttons') : null;
            const menuTarget = actionBar || mes.querySelector('.extraMesButtons');
            const trusted = hasTrustedId && Number(mes.getAttribute('mesid')) === Number(rebindMessageId);
            const ensureButton = (entry, enabled, target, asMesButton) => {
                const matches = buttonsFor(mes).filter(button => button.getAttribute?.('data-sp-anchor-entry') === entry);
                const button = matches.shift();
                matches.forEach(removeButton);
                if (!enabled) {
                    if (button) removeButton(button);
                    return;
                }
                if (!button && !target) return;
                const active = button || doc.createElement('button');
                // 只在新建时挂载；移动既有节点会触发 chat observer 循环，也会覆盖第三方排序。
                if (!button) {
                    active.type = 'button';
                    active.className = entry === 'menu' ? 'sp-anchor-menu-btn sp-anchor-btn' : 'sp-anchor-inline-btn sp-anchor-btn';
                    active.setAttribute('data-sp-anchor-entry', entry);
                    const click = event => {
                        event.preventDefault();
                        event.stopPropagation();
                        api.onFloorButton(mes, active);
                    };
                    active.addEventListener('click', click);
                    buttonClicks.set(active, click);
                    setButtonClass(active, 'mes_button', asMesButton);
                    if (entry === 'inline' && isTauriTavern) target.insertBefore(active, target.querySelector('.mes_edit'));
                    else target.appendChild(active);
                } else setButtonClass(active, 'mes_button', asMesButton);
                // Native toolbars own the button; the SVG is isolated without replacing that entry or its listeners.
                if (!active.querySelector('sp-anchor-icon')?.shadowRoot) {
                    const iconHost = doc.createElement('sp-anchor-icon');
                    iconHost.setAttribute('aria-hidden', 'true');
                    const shadow = iconHost.attachShadow({ mode: 'open' });
                    shadow.innerHTML = `<style>:host{all:initial;display:inline-flex;flex:0 0 auto;width:var(--sp-anchor-icon-size,14.25px);height:var(--sp-anchor-icon-size,14.25px);font:inherit;line-height:1;color:inherit;pointer-events:none}svg{display:block;width:100%;height:100%;color:inherit;pointer-events:none}</style>${host.svg?.('sp-anchor-btn-svg') || icon('map-pin', 'sp-anchor-btn-svg')}`;
                    active.replaceChildren(iconHost);
                }
                refreshButton(mes, active, { trusted, context: scanContext });
            };
            // 未标记的旧节点可能仍带旧 runtime listener；当前实例只复用自己创建并标明入口的节点。
            buttonsFor(mes).filter(button => !button.getAttribute?.('data-sp-anchor-entry')).forEach(removeButton);
            ensureButton('inline', inlineEnabled, inlineTarget, isTauriTavern);
            ensureButton('menu', menuEnabled, menuTarget, true);
        });
    };
    const onFloorButton = async (mes, clickedButton = null) => {
        const ctx = host.context?.() || {}; const source = sourceFor(ctx, mes);
        const btn = clickedButton || mes?.querySelector?.('.sp-anchor-btn[data-sp-anchor-entry="inline"], .sp-anchor-btn');
        if (!source) return host.toast?.('找不到楼层数据', null, true);
        const bound = btn ? buttonSources.get(btn) : null;
        if (bound && !sameSource(bound, source)) return host.toast?.('楼层已变化，请稍后重试', null, true);
        if (btn && !bound) bindButton(btn, source);
        if (busyReplies.has(source.message)) return;
        const expected = controller.snapshotRevision();
        failureNotes.clear('coordinate', failureTarget()); renderFailure();
        busyReplies.add(source.message); setReplyBusy(mes, source, true);
        const finish = () => {
            busyReplies.delete(source.message);
            const floors = host.managedFloors?.();
            if (!floors) { syncReplyBusy(mes); return; }
            const current = host.context?.();
            for (const floor of floors) {
                if (floor.getAttribute('mesid') === source.mid) buttonsFor(floor).forEach(button => refreshButton(floor, button, { context: current }));
            }
        };
        const savedItem = savedItemFor(source.message, source.chatId);
        if (savedItem) {
            try {
                await controller.delete(savedItem.id, expected);
            } catch (error) {
                recordFloorFailure('取消收藏', error, source, expected);
                if (currentOperation(source, expected)) host.toast?.(`取消收藏失败：${mutationErrorText(error)}`, null, true);
                finish();
                return;
            }
            savedItems.delete(normalizeId(savedItem.id));
            if (currentOperation(source, expected)) {
                setReplyButtonState(mes, source, false);
                const markerSaved = await persistMarker(() => clearReplyMarker(source.message, savedItem.id));
                if (!markerSaved) recordFloorFailure('取消收藏关联保存', new Error('收藏已删除，但楼层关联标记保存失败'), source, expected);
                host.toast?.(markerSaved ? '已取消收藏' : '已取消收藏，但标记保存失败', null, !markerSaved);
            }
            finish();
            return;
        }
        const textEl = mes?.querySelector?.('.mes_text');
        if (!textEl) { finish(); return host.toast?.('找不到楼层内容', null, true); }
        let saved;
        try {
            const raw = host.capture?.(textEl, Number.isFinite(+source.mid) ? +source.mid : null) ?? textEl.innerHTML;
            const sourceHtml = typeof raw === 'string' ? raw : raw?.html;
            const html = typeof raw === 'object' && raw?.html != null ? raw.html : sanitizeSnapshot(sourceHtml);
            const item = { id: globalThis.crypto?.randomUUID?.() || `a-${Date.now()}`, chatId: source.chatId, chatIdHash: ctx.chatMetadata?.chat_id_hash ?? null, chatName: host.chatName?.() || '', charName: mes.getAttribute('ch_name') || ctx.name2 || '角色', messageId: source.mid, floorIndex: Number.isFinite(+source.mid) ? +source.mid : null, textPreview: raw?.preview || makePreview(html), ts: Date.now(), tags: [] };
            if (host.selectMany) {
                const tags = await repository.getTags();
                const customValue = '__new_tag__';
                const result = await host.selectMany({ title: '给这条收藏加标签', body: '可多选已有标签；跳过标签仍会收藏。', choices: [...tags.map(tag => ({ value: tag.id, label: tag.name })), { value: customValue, label: '新建标签' }], initialValues: [], custom: { value: customValue, placeholder: '输入新标签名…', maxLength: 20, rows: 1 } });
                if (result) {
                    const selected = new Set((result.values || []).filter(id => id !== customValue));
                    if (result.values?.includes(customValue) && result.customValue) {
                        const tag = await repository.addTag(result.customValue, 'slate');
                        if (tag?.id) selected.add(tag.id);
                    }
                    item.tags = [...selected];
                }
            }
            saved = await controller.save(item, { html, preview: item.textPreview }, expected);
        } catch (error) {
            recordFloorFailure('收藏此楼', error, source, expected);
            if (currentOperation(source, expected)) host.toast?.(`收藏失败：${mutationErrorText(error)}`, null, true);
            finish();
            return;
        }
        savedItems.set(normalizeId(saved.id), saved);
        if (!currentOperation(source, expected)) { finish(); return; }
        setReplyButtonState(mes, source, true);
        const markerSaved = await persistMarker(() => !!writeReplyMarker(source.message, saved.id));
        if (!markerSaved) recordFloorFailure('楼层关联保存', new Error('收藏已保存，但回复关联保存失败'), source, expected);
        try { await repository.checkSize(); } catch (error) { host.warn?.('[SP anchor] 收藏空间检查失败', error); }
        host.toast?.(markerSaved ? '已收藏此楼' : '收藏已保存，但回复关联保存失败', null, !markerSaved);
        finish();
    };
    const toggleNotePreview = async button => {
        const card = button.closest('.sp-anchor-note-card');
        const preview = card?.querySelector('.sp-anchor-note-preview');
        const body = card?.querySelector('.sp-anchor-note-body');
        if (!preview || !body || button.disabled) return;
        const expanding = body.hidden;
        if (expanding && !body.textContent) {
            button.disabled = true;
            button.textContent = '读取中…';
            try {
                const note = await repository.getItem(button.dataset.id);
                if (button.isConnected === false) return;
                if (note?.kind !== SPACE_NOTE_KIND || typeof note.text !== 'string') throw new Error('missing note');
                body.innerHTML = renderSpaceNoteContent(note.text, note.role, host.formatSpaceReply);
            } catch {
                if (button.isConnected !== false) host.toast?.('便签读取失败，请重试', null, true);
                return;
            } finally {
                button.disabled = false;
                button.textContent = '展开全文';
            }
        }
        preview.hidden = expanding;
        body.hidden = !expanding;
        button.setAttribute('aria-expanded', String(expanding));
        button.textContent = expanding ? '收起' : '展开全文';
    };
    const tagColor = color => ['rose', 'amber', 'olive', 'teal', 'indigo', 'plum', 'slate', 'clay'].includes(String(color)) ? String(color) : 'slate';
    const api = { addTag: trackedMutation('coordinate-tag-add', '新建标签', (name, color) => controller.action(() => repository.addTag(name, tagColor(color))).then(result => result.value)), deleteTag: trackedMutation('coordinate-tag-delete', '删除标签', id => controller.action(() => repository.deleteTag(id)).then(result => result.value)), setItemTags: trackedMutation('coordinate-item-tags', '更新收藏标签', (id, tags) => controller.action(() => repository.setItemTags(id, tags)).then(result => result.value)), renameTag: trackedMutation('coordinate-tag-rename', '重命名标签', (id, name) => controller.action(() => repository.renameTag(id, name)).then(result => result.value)), recolorTag: trackedMutation('coordinate-tag-color', '更改标签颜色', (id, color) => controller.action(() => repository.recolorTag(id, tagColor(color))).then(result => result.value)), updateTag: trackedMutation('coordinate-tag-update', '保存标签', (id, name, color) => controller.action(() => repository.updateTag(id, name, tagColor(color))).then(result => result.value)), onFloorButton };
    return {
        repository, controller, ui,
        init(meta) { if (!initialized) { initialized = true; controller.beginChat(meta); } return this; },
        refreshSavedKeys, scanButtons, removeFloorButtons, onFloorButton,
        saveSpaceNote({ id, text, role }) {
            const ctx = host.context?.();
            return repository.addSpaceNote({
                id,
                chatId: ctx?.chatId,
                chatIdHash: ctx?.chatMetadata?.chat_id_hash ?? null,
                chatName: host.chatName?.() || ctx?.chatId,
                charName: ctx?.name2 || '角色',
                text,
                role,
                ts: ports?.now?.() ?? Date.now(),
            });
        },
        addTag: (name, color) => api.addTag(name, color),
        renameTag: (id, name) => api.renameTag(id, name),
        recolorTag: (id, color) => api.recolorTag(id, color),
        updateTag: (id, name, color) => api.updateTag(id, name, color),
        deleteTag: id => api.deleteTag(id),
        setItemTags: (id, tags) => api.setItemTags(id, tags),
        renameChatId: (...args) => repository.renameChatId(...args),
        healChatByHash: (...args) => repository.healChatByHash(...args),
        adoptOrphans: (...args) => repository.adoptOrphans(...args),
        open(route) { ui.open(route); controller.beginView(route || ui.route()); return renderCurrent(() => renderer.render()); },
        openAtChat(chatId) { ui.setRoute({ level: 'items', chatId }); controller.beginView('items', chatId); return renderCurrent(() => renderer.render()); },
        close() { controller.invalidate(); fullscreen.clear(); ui.close(); controller.beginView('chars'); },
        bind(...args) { return ui.bind(...args); },
        bindInteractionCapture(target) {
            const clickOff = ui.bind(target, 'click', event => {
                const el = event.target?.closest?.('.sp-anchor-tagmgr-btn, .sp-tagmgr-swatch, .sp-tagmgr-del, .sp-tagmgr-del-yes, .sp-tagmgr-del-no, .sp-tagmgr-new-add');
                if (el?.matches('.sp-tagmgr-swatch')) { event.stopImmediatePropagation(); el.closest('.sp-anchor-tagmgr-new') ? ui.setTagNewColor(el.dataset.color) : ui.setTagEditColor(el.dataset.color); return renderer.tags(); }
                if (el?.matches('.sp-anchor-tagmgr-btn')) { event.stopImmediatePropagation(); ui.setRoute({ level: 'tags', tagEditId: null, tagDeleteId: null }); return renderer.render(); }
                if (el?.matches('.sp-tagmgr-del')) { event.stopImmediatePropagation(); ui.setTagDelete(el.closest('[data-id]')?.dataset.id); return renderer.tags(); }
                if (el?.matches('.sp-tagmgr-del-no')) { event.stopImmediatePropagation(); ui.setTagDelete(null); return renderer.tags(); }
                if (el?.matches('.sp-tagmgr-del-yes')) { event.stopImmediatePropagation(); const id = el.closest('[data-id]')?.dataset.id; return api.deleteTag(id).then(() => { if (ui.state().filter === id) ui.setFilter(null); ui.setTagDelete(null); return renderer.tags(); }).catch(error => { host.toast?.(`删除标签失败：${mutationErrorText(error)}`, null, true); return renderer.tags(); }); }
                if (el?.matches('.sp-tagmgr-new-add')) { event.stopImmediatePropagation(); const input = target.querySelector('.sp-tagmgr-new-name'); if (!input?.value?.trim()) return; return api.addTag(input.value.trim(), ui.state().tagNewColor).then(() => renderer.tags()); }
            }, true);
            const keyOff = ui.bind(target, 'keydown', event => { const input = event.target?.closest?.('.sp-tagmgr-new-name'); if (event.key !== 'Enter' || !input?.value?.trim()) return; event.preventDefault(); event.stopImmediatePropagation(); api.addTag(input.value.trim(), ui.state().tagNewColor).then(() => renderer.tags()); }, true);
            return () => { clickOff?.(); keyOff?.(); };
        },
        bindUi(target) {
            const renderFullIfSelected = itemId => { const state = ui.state(); return state.level === 'full' && String(state.itemId) === String(itemId) ? renderer.full(itemId) : undefined; };
            const off = ui.bind(target, 'click', async event => {
                const el = event.target?.closest?.('[data-to], .sp-anchor-tagmgr-btn, .sp-anchor-tag-edit, .sp-anchor-ftag-chip, .sp-anchor-ftag-add, .sp-anchor-ftag-done, .sp-anchor-filter-chip, .sp-anchor-char-card, .sp-anchor-chat-card, .sp-anchor-item-card, .sp-anchor-note-open, .sp-anchor-note-expand, .sp-anchor-fullscreen, .sp-tagmgr-new-add, .sp-tagmgr-edit, .sp-tagmgr-save, .sp-tagmgr-cancel, .sp-tagmgr-swatch, .sp-tagmgr-del');
                if (!el) return;
                const row = el.closest('[data-id]');
                const itemId = ui.state().itemId;
                if (el.matches('.sp-anchor-tagmgr-btn')) { ui.setRoute('tags'); return renderer.render(); }
                if (el.matches('.sp-tagmgr-edit')) { ui.setTagEdit(row?.dataset.id, (await repository.getTags()).find(t => t.id === row?.dataset.id)?.color); return renderer.tags(); }
                if (el.matches('.sp-tagmgr-swatch')) { ui.setTagEditColor(el.dataset.color); return renderer.tags(); }
                if (el.matches('.sp-tagmgr-cancel')) { ui.setTagEdit(null); return renderer.tags(); }
                if (el.matches('.sp-tagmgr-save')) { const input = row?.querySelector('.sp-tagmgr-name-input'); await api.updateTag(row?.dataset.id, input?.value, ui.state().tagEditColor); ui.setTagEdit(null); return renderer.tags(); }
                if (el.matches('.sp-anchor-tag-edit')) { ui.setFullTagEdit(true); return renderFullIfSelected(itemId); }
                if (el.matches('.sp-anchor-ftag-chip')) { const item = await repository.getItem(itemId); const next = new Set(item?.tags || []); next.has(el.dataset.id) ? next.delete(el.dataset.id) : next.add(el.dataset.id); await api.setItemTags(itemId, [...next]); return renderFullIfSelected(itemId); }
                if (el.matches('.sp-anchor-ftag-add')) { const input = target.querySelector('.sp-anchor-ftag-name'); const name = input?.value?.trim(); if (name) { const tag = await api.addTag(name, 'slate'); const item = await repository.getItem(itemId); await api.setItemTags(itemId, [...new Set([...(item?.tags || []), tag.id])]); return renderFullIfSelected(itemId); } }
                if (el.matches('.sp-anchor-ftag-done')) { ui.setFullTagEdit(false); return renderFullIfSelected(itemId); }
                if (el.matches('.sp-tagmgr-new-add')) { const input = target.querySelector('.sp-tagmgr-new-name'); if (input?.value?.trim()) { await api.addTag(input.value.trim(), 'slate'); return renderer.tags(); } }
                if (el.matches('.sp-anchor-filter-chip')) { ui.setFilter(el.dataset.id); return renderer.render(); }
                if (el.matches('.sp-anchor-char-card')) { ui.setRoute('chats', el.dataset.char); return renderer.render(); }
                if (el.matches('.sp-anchor-chat-card')) { ui.setRoute('items', el.dataset.chatid); return renderer.render(); }
                if (el.matches('.sp-anchor-note-expand')) return toggleNotePreview(el);
                if (el.matches('.sp-anchor-item-card, .sp-anchor-note-open')) { ui.setRoute('full', el.dataset.id); return renderer.full(el.dataset.id); }
                if (el.matches('.sp-anchor-fullscreen')) return fullscreen.toggle();
                if (el.dataset.to) { ui.setRoute(el.dataset.to, el.dataset.chatid || null); return renderer.render(); }
            });
            const keyOff = ui.bind(target, 'keydown', async event => {
                if (event.key !== 'Enter') return;
                const input = event.target?.closest?.('.sp-tagmgr-new-name, .sp-anchor-ftag-name, .sp-tagmgr-name-input');
                const name = input?.value?.trim();
                if (!name) return;
                event.preventDefault();
                const itemId = ui.state().itemId;
                if (input.matches('.sp-tagmgr-name-input')) { const row = input.closest('[data-id]'); await api.updateTag(row?.dataset.id, name, ui.state().tagEditColor); ui.setTagEdit(null); return renderer.tags(); }
                const tag = await api.addTag(name, 'slate');
                if (input.matches('.sp-anchor-ftag-name')) { const item = await repository.getItem(itemId); await api.setItemTags(itemId, [...new Set([...(item?.tags || []), tag.id])]); return renderFullIfSelected(itemId); }
                return renderer.tags();
            });
            return () => { off?.(); keyOff?.(); fullscreen.destroy(); };
        },
        bindGestures(target) { gestureCleanup?.(); const offStart = ui.bind(target, 'mousedown', event => { const el = event.target?.closest?.('.sp-anchor-fs-resize, .sp-anchor-fs-on .sp-anchor-head'); if (!el || (globalThis.innerWidth || 0) <= 640) return; if (el.matches('.sp-anchor-fs-on .sp-anchor-head') && event.target?.closest?.('button, .sp-icon-btn, .sp-anchor-back')) return; fullscreen.beginGesture(el.matches('.sp-anchor-fs-resize') ? 'resize' : 'move', event); }); const doc = host.document || globalThis.document; const move = event => fullscreen.moveGesture(event); const end = () => fullscreen.endGesture(); doc?.addEventListener?.('mousemove', move); doc?.addEventListener?.('mouseup', end); gestureCleanup = () => { offStart?.(); doc?.removeEventListener?.('mousemove', move); doc?.removeEventListener?.('mouseup', end); fullscreen.endGesture(); gestureCleanup = null; }; return gestureCleanup; },
        bindDelete(target) { return ui.bind(target, 'click', async event => { const el = event.target?.closest?.('.sp-anchor-del'); if (!el) return; const clickState = ui.state(); const itemId = clickState.itemId; if (!itemId) return; const expected = controller.snapshotRevision(); const failureKey = failureTarget(); if ((await host.confirm?.('删除这条收藏？')) === false) return; failureNotes.clear('coordinate', failureKey); renderFailure(); try { const item = await repository.getItem(itemId); const chatId = item?.chatId ?? clickState.chatId ?? controller.chat()?.chatId; await controller.delete(itemId, expected); await refreshSavedKeys(); const state = ui.state(); if (state.level !== 'full' || String(state.itemId) !== String(itemId)) return true; fullscreen.clear(); ui.setRoute({ level: 'items', chatId }); return renderCurrent(() => renderer.render()); } catch (error) { const state = ui.state(); if (controller.isCurrent(expected) && state.level === 'full' && String(state.itemId) === String(itemId) && failureTarget() === failureKey) { failureNotes.set('coordinate', failureKey, `上次删除收藏失败：${mutationErrorText(error)}`); renderFailure(); } host.toast?.(`删除收藏失败：${mutationErrorText(error)}`, null, true); return false; } }); },
        renderer,
        onChatChanged(meta = {}) { fullscreen.clear(); controller.beginChat(meta); failureNotes.clearAll(); renderFailure(); const revision = controller.snapshotRevision(); if (meta.enabled === false || host.enabled?.() === false) { this.close(); return Promise.resolve(0); } const ctx = host.context?.() || {}; const currentId = meta.chatId ?? ctx.chatId; const hash = meta.chatIdHash ?? ctx.chatMetadata?.chat_id_hash; const name = meta.chatName || host.chatName?.() || currentId; const charName = meta.charName || ctx.name2 || ctx.character || ''; return (async () => { if (currentId == null) return 0; await repository.healChatByHash?.(currentId, name, hash); if (!controller.isCurrent(revision)) return 0; const existing = await ports?.listCharacterChatIds?.(); if (!controller.isCurrent(revision) || (host.context?.()?.chatId ?? currentId) !== currentId || !existing) return 0; return repository.adoptOrphans?.(charName, existing, currentId, name, hash) || 0; })().catch(error => { host.warn?.('[SP anchor] 切 chat 自愈失败', error); return 0; }); },
        onChatRenamed(meta) { controller.beginChat(meta); },
        onCharacterRendered(meta = {}) { scanButtons({ rebindMessageId: meta.messageId }); }, onChatDomChanged(input = {}) { scanButtons({ floorElements: input.floors, context: input.context }); }, onThemeChanged(theme) { currentTheme = theme || currentTheme; scanButtons(); const itemId = ui.state().itemId; if (ui.state().level === 'full' && itemId) return renderer.full(itemId, null, currentTheme); },
        storageUsage: async () => { const usage = await repository.checkSize(); return { ...usage, count: await repository.countItems(), bytesText: repository.formatBytes(usage.bytes) }; },
        formatBytes: bytes => repository.formatBytes(bytes),
        clearAll: async () => { const items = await repository.getAllItems(); for (const item of items) await repository.deleteItem(item.id); await refreshSavedKeys(); },
        destroy() { controller.invalidate(); gestureCleanup?.(); mountedButtons().forEach(removeButton); fullscreen.destroy(); ui.close(); ui.destroy(); initialized = false; },
    };
}
