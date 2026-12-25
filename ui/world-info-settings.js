import { getContext } from '../../../../extensions.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, escapeAttr } from '../utils/dom.js';
import { diagnosticMessage } from '../api/diagnostics.js';
import { currentCharacterAvatar as charStableKey } from '../runtime/character-exclusion.js';
import { mergeWorldInfoSelection, worldInfoSelectionAllows } from '../runtime/world-info-selection.js';
import {
    chatStableKey, ensureCurrentWiSelection, setCurrentWiSelection,
    getWiExcludeSet, hasWiExcluded, setWiExcluded, getCharBookEntries, getAllWorldNames,
} from '../runtime/world-info-books.js';

export function createWorldInfoSettings({ $in, $inAll }) {
    // Render world-info entry checklist for the current character into #sp-wi-list.
    // Perf: builds one HTML string + inserts once, uses event delegation on the list root.
    let _wiEntryCache = new Map();   // key → entry object, for eye-button popup lookup
    let _wiListRevision = 0;

    function saveCurrentWiSelection() {
        const ctx = getContext();
        const chatKey = chatStableKey(ctx);
        if (!chatKey) return;
        const visible = [];
        $inAll('#sp-wi-list .sp-wi-cb').each(function () { visible.push({ key: $(this).data('key'), checked: this.checked }); });
        const current = ensureCurrentWiSelection(ctx, [..._wiEntryCache.values()]);
        const merged = mergeWorldInfoSelection(current, visible);
        if (merged.changed) setCurrentWiSelection(ctx, merged.bucket);
    }

    function _wiListIdentity(ctx) {
        return JSON.stringify({
            chatId: String(ctx?.chatId ?? ''),
            characterId: String(ctx?.characterId ?? ''),
            characterKey: charStableKey(ctx),
        });
    }

    // Nearest scrollable ancestor — used to keep the viewport steady across a
    // re-render (adding/removing an extra book rebuilds the whole list).
    function _wiScrollParent(el) {
        let p = el && el.parentElement;
        while (p) {
            const oy = getComputedStyle(p).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
            p = p.parentElement;
        }
        return null;
    }

    async function renderWiList() {
        const ctx = getContext();
        const $list = $in('#sp-wi-list');
        const revision = ++_wiListRevision;
        const identity = _wiListIdentity(ctx);
        const isCurrent = () => revision === _wiListRevision && identity === _wiListIdentity(getContext());

        // Snapshot the current expand + scroll state BEFORE the loading placeholder
        // wipes the DOM, so a re-render doesn't spring every <details> group back open
        // or bounce the viewport. First open has no groups yet → everything defaults
        // open as before.
        const prevSources = new Set();
        const openSources = new Set();
        $list.find('.sp-wi-group').each(function () {
            const src = String(this.getAttribute('data-source') || '');
            prevSources.add(src);
            if (this.open) openSources.add(src);
        });
        const hadGroups = prevSources.size > 0;
        const scrollEl = _wiScrollParent($list[0]);
        const savedScroll = scrollEl ? scrollEl.scrollTop : 0;

        $list.html('<span class="sp-cfg-hint">正在加载世界书条目…</span>');

        let entries;
        try {
            entries = await getCharBookEntries(ctx);
        } catch (err) {
            if (!isCurrent()) return;
            $list.html(`<span class="sp-cfg-hint">加载失败：${escapeHtml(diagnosticMessage(err))}</span>`);
            return;
        }
        if (!isCurrent()) return;

        // Cache entries for the eye-button popup
        if (!isCurrent()) return;
        _wiEntryCache = new Map(entries.map(e => [e.key, e]));

        const selection = ensureCurrentWiSelection(ctx, entries);

        // Two-level group: scope (char / chat / persona / global) → source (book name) → entries.
        // Preserves entry order within each source: char, chat, persona, then global.
        const scopes = new Map([['char', new Map()], ['chat', new Map()], ['persona', new Map()], ['global', new Map()]]);
        for (const e of entries) {
            const scopeGroup = scopes.get(e.scope) || scopes.get('char');
            if (!scopeGroup.has(e.source)) scopeGroup.set(e.source, []);
            scopeGroup.get(e.source).push(e);
        }
        const SCOPE_LABELS = { char: '角色卡世界书', chat: '当前聊天世界书', persona: '用户世界书', global: '全局世界书' };

        // Build HTML in one pass.
        const parts = [];
        const loadFailures = entries.loadFailures || [];
        if (loadFailures.length) {
            parts.push('<span class="sp-cfg-hint">有世界书未能读取，当前列表可能不完整。</span>');
        }
        if (entries.length) {
            parts.push(`<div class="sp-wi-all-row">
                <label class="sp-wi-toggle-all">
                    <input type="checkbox" id="sp-wi-select-all"> 全选 / 全不选
                </label>
                <span class="sp-wi-count">${entries.length} 条</span>
            </div>`);
        } else if (!loadFailures.length) {
            parts.push('<span class="sp-cfg-hint">当前角色没有关联 / 全局启用的世界书。</span>');
        }

        for (const [scope, groups] of scopes) {
            if (!groups.size) continue;
            const scopeCount = [...groups.values()].reduce((n, g) => n + g.length, 0);
            parts.push(`<div class="sp-wi-scope">
                <div class="sp-wi-scope-label">${escapeHtml(SCOPE_LABELS[scope])} <span class="sp-wi-scope-count">${scopeCount} 条</span></div>`);
            for (const [source, group] of groups) {
                // Each book is collapsible; default open. summary shows a
                // per-book "select-all" checkbox (indeterminate when partial).
                const groupChecked = group.filter(e => worldInfoSelectionAllows(selection, e.key)).length;
                const groupAllOn   = groupChecked === group.length;
                const groupAllOff  = groupChecked === 0;
                const escSrc       = escapeAttr(source);
                // Preserve prior expand state across re-renders; open by default on the
                // first render and for a newly-appearing book (source not seen before).
                const groupOpen = !hadGroups || openSources.has(source) || !prevSources.has(source);
                parts.push(`<details class="sp-wi-group" data-source="${escSrc}"${groupOpen ? ' open' : ''}>
                    <summary class="sp-wi-source-label">
                        <input type="checkbox" class="sp-wi-group-cb" data-source="${escSrc}"${groupAllOn ? ' checked' : ''}${!groupAllOn && !groupAllOff ? ' data-indeterminate="true"' : ''}>
                        <span class="sp-wi-source-name">${escapeHtml(source)}</span>
                        <span class="sp-wi-group-count">${group.length} 条</span>
                    </summary>
                    <div class="sp-wi-items">`);
                for (const e of group) {
                    const checked = worldInfoSelectionAllows(selection, e.key);
                    parts.push(`<div class="sp-wi-card${checked ? '' : ' sp-wi-card-off'}" data-key="${escapeAttr(e.key)}" data-source="${escSrc}" role="button" tabindex="0">
                        <div class="sp-wi-card-head">
                            <input type="checkbox" class="sp-wi-cb" data-key="${escapeAttr(e.key)}"${checked ? ' checked' : ''}>
                            <span class="sp-wi-label">${escapeHtml(e.label)}</span>
                        </div>
                        <div class="sp-wi-card-body">
                            <div class="sp-wi-preview">${e.preview ? escapeHtml(e.preview) + '…' : '<span class="sp-wi-empty">（无内容）</span>'}</div>
                            <button class="sp-wi-view-btn" type="button" title="查看全文" data-key="${escapeAttr(e.key)}">${icon("eye")}</button>
                        </div>
                    </div>`);
                }
                parts.push(`</div></details>`);
            }
            parts.push(`</div>`);
        }

        // Single DOM write
        if (!isCurrent()) return;
        $list[0].innerHTML = parts.join('');

        // Event delegation — one handler for the whole list, regardless of entry count
        $list.off('.wi').on('click.wi', '.sp-wi-view-btn', function (ev) {
            ev.stopPropagation();
            const key = $(this).data('key');
            const entry = _wiEntryCache.get(key);
            if (entry) showWiEntryFull(entry);
        }).on('click.wi', '.sp-wi-card', function (ev) {
            if ($(ev.target).closest('.sp-wi-view-btn').length) return;
            const $card = $(this);
            const $cb   = $card.find('.sp-wi-cb');
            if (ev.target !== $cb[0]) {
                $cb.prop('checked', !$cb.prop('checked'));
            }
            $card.toggleClass('sp-wi-card-off', !$cb.prop('checked'));
            syncWiSelectAll();
            saveCurrentWiSelection();
        }).on('keydown.wi', '.sp-wi-card', function (ev) {
            if (ev.key !== ' ' && ev.key !== 'Enter') return;
            ev.preventDefault();
            const $card = $(this);
            const $cb   = $card.find('.sp-wi-cb');
            $cb.prop('checked', !$cb.prop('checked'));
            $card.toggleClass('sp-wi-card-off', !$cb.prop('checked'));
            syncWiSelectAll();
            saveCurrentWiSelection();
        }).on('change.wi', '#sp-wi-select-all', function () {
            const checked = this.checked;
            $list.find('.sp-wi-cb').prop('checked', checked);
            $list.find('.sp-wi-card').toggleClass('sp-wi-card-off', !checked);
            $list.find('.sp-wi-group-cb').prop({ checked, indeterminate: false });
            saveCurrentWiSelection();
        }).on('change.wi', '.sp-wi-group-cb', function (ev) {
            // Per-book select-all — flip every entry in this <details> group
            ev.stopPropagation();
            const $group = $(this).closest('.sp-wi-group');
            const checked = this.checked;
            $group.find('.sp-wi-cb').prop('checked', checked);
            $group.find('.sp-wi-card').toggleClass('sp-wi-card-off', !checked);
            this.indeterminate = false;
            syncWiSelectAll();
            saveCurrentWiSelection();
        }).on('click.wi', '.sp-wi-group-cb', function (ev) {
            // Don't let click on the summary's checkbox also toggle <details> open/close
            ev.stopPropagation();
        });

        // Keep the viewport where it was across a re-render (skip on first open).
        if (scrollEl && hadGroups) scrollEl.scrollTop = savedScroll;

        syncWiSelectAll();
    }

    function syncWiSelectAll() {
        const $cbs = $inAll('#sp-wi-list .sp-wi-cb');
        if (!$cbs.length) return;
        const total   = $cbs.length;
        const checked = $cbs.filter(':checked').length;
        const $all = $in('#sp-wi-select-all')[0];
        if ($all) {
            $all.checked       = checked === total;
            $all.indeterminate = checked > 0 && checked < total;
        }
        // Refresh each group's per-book checkbox based on its own entries
        $inAll('#sp-wi-list .sp-wi-group').each(function () {
            const $g = $(this);
            const $groupCb = $g.find('.sp-wi-group-cb')[0];
            if (!$groupCb) return;
            const gCbs = $g.find('.sp-wi-cb');
            const gTotal = gCbs.length;
            const gChecked = gCbs.filter(':checked').length;
            $groupCb.checked       = gChecked === gTotal;
            $groupCb.indeterminate = gChecked > 0 && gChecked < gTotal;
        });
    }

    // 全局排除清单列出 ST 中所有世界书；勾选后构画不读取该书。
    // 存 s.wiExcludeBooks（全局），与 renderWiList 的按角色卡挑选正交。书多（三四十本）时套进
    // 内联抽屉 + 查找框：本函数只铺行，查找靠 _filterWiExcludeList 纯前端隐/显，不重渲（重渲会
    // 打断查找框输入焦点）。名单经 getAllWorldNames 解析（冷缓存会强刷 /api/worldinfo/list）。
    async function renderWiExcludeList() {
        const $list = $in('#sp-wi-exclude-list');
        if (!$list.length) return;
        const ctx = getContext();
        let names = await getAllWorldNames(ctx);
        names = [...new Set((names || []).filter(n => typeof n === 'string' && n))].sort((a, b) => a.localeCompare(b, 'zh'));
        const excluded = getWiExcludeSet();
        _syncWiExcludeCount(excluded.size, names.length);
        if (!names.length) {
            $list.html('<span class="sp-cfg-hint">当前没有任何世界书。</span>');
            return;
        }
        const rows = names.map(name => {
            const on = hasWiExcluded(name, excluded);
            return `<label class="sp-wi-exclude-row${on ? ' sp-wi-exclude-on' : ''}" data-name="${escapeAttr(name)}">
                <input type="checkbox" class="sp-wi-exclude-cb" data-name="${escapeAttr(name)}"${on ? ' checked' : ''}>
                <span class="sp-wi-exclude-name">${escapeHtml(name)}</span>
            </label>`;
        }).join('');
        $list[0].innerHTML = rows;
        $list.off('.wix').on('change.wix', '.sp-wi-exclude-cb', function () {
            const name = String($(this).data('name') || '');
            setWiExcluded(name, this.checked);
            $(this).closest('.sp-wi-exclude-row').toggleClass('sp-wi-exclude-on', this.checked);
            _syncWiExcludeCount(getWiExcludeSet().size, names.length);
            renderWiList();   // 排除变化即时反映到上面的按角色卡挑选列表（被排除的书从中消失/重现）
        });
        // 查找框：一次性绑定（每次 render 都重绑，off 先解旧的），输入即隐/显匹配行。
        const $search = $in('#sp-wi-exclude-search');
        $search.off('.wix').on('input.wix', function () {
            _filterWiExcludeList(String(this.value || '').trim().toLowerCase());
        });
        if ($search.val()) _filterWiExcludeList(String($search.val()).trim().toLowerCase());
    }

    // 查找框纯前端过滤：名字含关键词的行显示、其余隐藏；空词全显。
    function _filterWiExcludeList(kw) {
        const $rows = $inAll('#sp-wi-exclude-list .sp-wi-exclude-row');
        if (!kw) { $rows.show(); return; }
        $rows.each(function () {
            const name = String(this.getAttribute('data-name') || '').toLowerCase();
            this.style.display = name.includes(kw) ? '' : 'none';
        });
    }

    // 抽屉标题右侧的计数徽标：「已排除 M / 共 N」，M=0 时只显总数、淡化。
    function _syncWiExcludeCount(excludedN, totalN) {
        const $c = $in('#sp-wi-exclude-count');
        if (!$c.length) return;
        $c.text(excludedN > 0 ? `已排除 ${excludedN} / 共 ${totalN}` : `共 ${totalN}`)
          .toggleClass('sp-wi-exclude-count-active', excludedN > 0);
    }

    // Full-text popup for a single world-info entry
    function showWiEntryFull(entry) {
        $in('#sp-wi-fullview').remove();
        const $overlay = $(`<div id="sp-wi-fullview" class="sp-wi-fullview">
            <div class="sp-wi-fullview-sheet">
                <div class="sp-wi-fullview-head">
                    <div class="sp-wi-fullview-title">
                        <div class="sp-wi-fullview-source">${escapeHtml(entry.source)}</div>
                        <div class="sp-wi-fullview-label">${escapeHtml(entry.label)}</div>
                    </div>
                    <button class="sp-icon-btn sp-wi-fullview-close" title="关闭">${icon("x")}</button>
                </div>
                <div class="sp-wi-fullview-body">${escapeHtml(entry.content || '').replace(/\n/g, '<br>')}</div>
            </div>
        </div>`);
        $overlay.on('click', function (e) {
            if (e.target === this) $overlay.remove();
        });
        $overlay.find('.sp-wi-fullview-close').on('click', () => $overlay.remove());
        $in('.sp-sheet').append($overlay);
    }

    return { renderWiList, renderWiExcludeList };
}
