import { icon } from '../../utils/icons.js';
import { safePlainTextHtml, sanitizeHtml } from './html.js';

export function renderTheaterPieceHtml(piece, options = {}) {
    const raw = String(piece?.raw || '');
    const html = String(piece?.html || '');
    if (html) {
        let purified = '';
        try { purified = sanitizeHtml(html, options); } catch { purified = ''; }
        return purified || safePlainTextHtml(raw || html);
    }
    return raw ? safePlainTextHtml(raw) : '';
}

export function renderTheaterSource(piece, { escapeHtml = value => String(value ?? '') } = {}) {
    const source = piece?.templateSource;
    if (!source?.input) return '';
    return `<div class="sp-theater-source-wrap">` +
        `<button type="button" class="sp-theater-source-toggle" aria-expanded="false" title="查看本次实际使用内容">` +
        `${icon("file-text")}<span>模板 · ${escapeHtml(source.title || '(无标题)')}</span>${icon("chevron-down", "sp-theater-source-chevron")}</button>` +
        `<div id="sp-theater-source-detail" class="sp-theater-source-detail" style="display:none">` +
        `<div class="sp-theater-source-caption">本次实际使用内容</div><pre>${escapeHtml(source.input)}</pre></div></div>`;
}

function renderCard(piece, layer, esc, attr) {
    const saved = layer === 'saved';
    const source = `data-layer="${layer}" data-id="${attr(piece.id)}"`;
    return `<div class="sp-theater-card" ${source}>` +
        `<div class="sp-theater-card-head"><span class="sp-theater-card-title">${esc(piece.title || '(未命名)')}</span>` +
        `<span class="sp-theater-card-time">${esc(piece.ts ? new Date(piece.ts).toLocaleString('zh-CN', { hour12: false }) : '')}</span></div>` +
        `<div class="sp-theater-card-actions"><button class="sp-theater-view" ${source}>查看</button>` +
        `${saved
            ? `<button class="sp-theater-del-saved" ${source}>删除</button>`
            : `<button class="sp-theater-promote" ${source}>永久保存</button><button class="sp-theater-del-draft" ${source}>删除</button>`}</div></div>`;
}

function renderResult(piece, esc, attr, htmlOptions) {
    if (!piece) return `<div class="sp-theater-result" id="sp-theater-result">` +
        `<div class="sp-empty sp-theater-result-empty">${icon("prism")}<p>填写场景与要求，生成一段小剧场</p></div></div>`;
    const result = `<div class="sp-theater-result-inner">${renderTheaterPieceHtml(piece, htmlOptions)}</div>`;
    const op = `<div class="sp-theater-opbar"><button class="sp-btn sp-theater-regen">重新生成</button>` +
        `<input type="text" id="sp-theater-title" class="sp-input" placeholder="标题（可选）" value="${attr(piece.title || '')}">` +
        `<button class="sp-btn sp-btn-primary sp-theater-save">永久保存</button></div>`;
    const resultBlock = `<div class="sp-theater-result-wrap">` +
        `<button class="sp-theater-fullscreen-btn" type="button" title="全屏浏览小剧场">${icon("arrows-maximize")}</button>` +
        `<button class="sp-theater-fold-toggle" type="button" style="display:none">${icon("chevron-down")}<span class="sp-theater-fold-label">展开全文</span></button>` +
        `<div class="sp-theater-result sp-theater-result-collapsible" id="sp-theater-result">${result}</div></div>`;
    return resultBlock + renderTheaterSource(piece, { escapeHtml: esc }) + op;
}

export function renderTheaterPanel({ piece, drafts, saved, legacy, draftCap, templateButtons, esc, attr, htmlOptions }) {
    const cards = (items, layer) => items.map(item => renderCard(item, layer, esc, attr)).join('');
    const legacyList = legacy.length
        ? '<details class="sp-theater-list-group"><summary>同名旧草稿（未区分角色）</summary>' +
            `<div class="sp-theater-list">${cards(legacy, 'legacy')}</div></details>`
        : '';
    const composer = `<div class="sp-theater-input-area">` +
        `<details class="sp-theater-tpl-picker" id="sp-theater-tpl-picker">` +
        `<summary class="sp-theater-tpl-picker-summary">${icon("chevron-right", "sp-theater-tpl-picker-chevron")}<span>选择模板起草（可选）</span></summary>` +
        `<div class="sp-theater-tpl-picker-body" id="sp-theater-tpl-picker-list">${templateButtons}</div></details>` +
        `<textarea id="sp-theater-input" class="sp-input sp-theater-textarea" placeholder="描述这段小剧场：场景、人物状态、想看的走向、字数等…">` +
        `${esc(piece?.request || piece?.templateSource?.input || '')}</textarea>` +
        `<div class="sp-theater-btn-row">` +
        `<button class="sp-btn sp-theater-random" title="从模板库随机填入一个模板，确认后再生成">${icon("arrows-shuffle")} 随机</button>` +
        `<button class="sp-btn sp-btn-primary sp-theater-generate">生成小剧场</button></div></div><hr class="sp-theater-divider">`;
    const lists = `<hr class="sp-theater-divider"><div class="sp-theater-lists">` +
        `<details class="sp-theater-list-group" open><summary>草稿（最多 ${draftCap} 条，新挤旧）</summary><div class="sp-theater-list">` +
        `${drafts.length ? cards(drafts, 'draft') : '<div class="sp-theater-list-empty">暂无草稿</div>'}</div></details>` +
        `${legacyList}<details class="sp-theater-list-group"` +
        `${saved.length ? ' open' : ''}>` +
        `<summary>已永久保存（本对话）</summary><div class="sp-theater-list">${saved.length ? cards(saved, 'saved') : '<div class="sp-theater-list-empty">暂无永久保存</div>'}</div></details></div>`;
    return composer + renderResult(piece, esc, attr, htmlOptions) + lists;
}
