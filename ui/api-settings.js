import { getContext } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, escapeAttr } from '../utils/dom.js';
import { getSettings, loadCfg, parseAdditionalParams, parseExcludeParams } from '../runtime/settings.js';
import { normalizeApiUrl } from '../api/sse.js';
import { openApiPresetEditor } from '../business/ui/api-preset-editor.js';
import { createApiEditorActions } from '../runtime/api-editor.js';

async function fetchApiEditorModels(cfg) {
    parseAdditionalParams(cfg.spAdditionalParams);
    if (!cfg.url || !cfg.key) throw new Error('请先填写 URL 和 Key。');
    let status = 0;
    try {
        const res = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: getContext().getRequestHeaders(),
            body: JSON.stringify({ chat_completion_source: 'openai', reverse_proxy: normalizeApiUrl(cfg.url), proxy_password: cfg.key })
        });
        status = res.status;
        if (!res.ok) throw new Error('request');
        const data = await res.json();
        if (data?.error) throw new Error('request');
        const models = (data.data || data.models || []).map(m => typeof m === 'string' ? m : m?.id).filter(value => typeof value === 'string' && value).sort();
        if (!models.length) throw new Error('empty');
        return models;
    } catch (error) {
        if (status === 401 || status === 403) throw new Error('模型列表读取失败：请检查 URL 和 Key。');
        if (status === 404) throw new Error('模型列表读取失败：请检查 URL。');
        if (error.message === 'empty') throw new Error('接口没有返回模型，请检查模型服务。');
        throw new Error('模型列表读取失败，请稍后重试。');
    }
}

export function createApiSettings({ $in, customDialog }) {
    const apiEditorActions = createApiEditorActions({ getSettings, saveSettings: saveSettingsDebounced, validateAdditional: parseAdditionalParams });

    function renderApiPresetList() {
        const list = apiEditorActions.list(), s = getSettings();
        const rows = (selected, follow) => {
            const button = (id, name) => {
                const active = id === selected || (!id && !selected);
                return `<button type="button" class="sp-preset-item${active ? ' sp-preset-item-active' : ''}" data-id="${escapeAttr(id)}">${escapeHtml(name)}</button>`;
            };
            return button('', follow) + list.map(p => button(p.id, p.name || '未命名')).join('');
        };
        const active = list.find(p => p.id === s.apiPresetActiveId);
        $in('#sp-preset-list').html(rows(active?.id, '主配置'));
        $in('#sp-preset-label').text(active ? active.name || '未命名' : '主配置');
        for (const [prefix, id] of [['sp-util', s.utilityPresetId], ['sp-theater', s.theaterPresetId]]) {
            const preset = list.find(p => p.id === id);
            $in(`#${prefix}-preset-list`).html(rows(preset?.id, '跟随内容 API'));
            const name = preset?.name || '未命名';
            $in(`#${prefix}-preset-label`).text(!preset ? '跟随内容 API' : preset.url && preset.key ? name : `${name}（未配置完整，跟随内容 API）`);
        }
        const cfg = loadCfg();
        const ready = !!(cfg.url && cfg.key);
        $in('#sp-api-status').toggleClass('sp-notice-ok', ready).toggleClass('sp-notice-warn', !ready).html(`${icon(ready ? 'circle-check' : 'alert-triangle')}${ready ? '已配置独立 API，后台生成不影响聊天' : '未配置内容 API：可编辑主配置，或新增 API 后选择'}`);
    }
    function showPresetHint(message) { $in('#sp-preset-hint').text(message).show(); }
    function edit(role) {
        void openApiPresetEditor({
            dialog: customDialog, actions: apiEditorActions, role,
            parseExcludeParams, fetchModels: fetchApiEditorModels, onSaved: renderApiPresetList,
        }).catch(() => {});
    }

    function bindApiPresetEvents() {
        for (const [role, prefix] of [['content', 'sp'], ['utility', 'sp-util'], ['theater', 'sp-theater']]) {
            $in(`#${prefix}-preset-box`).on('click', function (event) {
                event.preventDefault();
                renderApiPresetList();
                $in(`#${prefix}-preset-list`).slideToggle(120);
                $(this).toggleClass('sp-preset-box-open');
            });
            $in(`#${prefix}-preset-list`).on('click', '.sp-preset-item', async function () {
                try {
                    await apiEditorActions.select(role, $(this).attr('data-id') || '');
                    $in(`#${prefix}-preset-list`).slideUp(120);
                    $in(`#${prefix}-preset-box`).removeClass('sp-preset-box-open');
                    renderApiPresetList();
                }
                catch (error) { showPresetHint(error?.message || '保存 API 选择失败。'); }
            });
            $in(`#sp-api-edit-${role}`).on('click', () => edit(role));
        }
        $in('#sp-api-new').on('click', () => edit());
    }

    return { renderApiPresetList, bindApiPresetEvents };
}
