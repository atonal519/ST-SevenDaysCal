import * as worldInfoCore from '../../../../world-info.js';
import { equalsIgnoreCaseAndAccents, getCharaFilename } from '../../../../utils.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { currentCharacterAvatar as charStableKey } from './character-exclusion.js';
import { getSettings } from './settings.js';
import { initializeWorldInfoSelection, normalizeWorldInfoSelectionBucket } from './world-info-selection.js';

// 每个聊天只在首次遇到条目时采用宿主开关。旧的按角色、按聊天过滤表仅用来迁移选择。

function getLegacyWiFilter() {
    const s = getSettings();
    if (!s.wiFilter) s.wiFilter = {};
    return s.wiFilter;
}

function chatStableKey(ctx) {
    const hash = String(ctx?.chatMetadata?.chat_id_hash || '').trim();
    if (hash) return `hash:${hash}`;
    const chatId = String(ctx?.chatId || '').trim();
    const avatar = String(charStableKey(ctx) || '').trim();
    return chatId && avatar ? `legacy:${avatar}:${chatId}` : null;
}

function getLegacyWiFilterByChat() {
    const s = getSettings();
    if (!s.wiFilterByChat || typeof s.wiFilterByChat !== 'object' || Array.isArray(s.wiFilterByChat)) s.wiFilterByChat = {};
    return s.wiFilterByChat;
}

function getWiSelectionByChat() {
    const s = getSettings();
    if (!s.wiSelectionByChat || typeof s.wiSelectionByChat !== 'object' || Array.isArray(s.wiSelectionByChat)) s.wiSelectionByChat = {};
    return s.wiSelectionByChat;
}

function getLegacyDisabledKeys(ctx) {
    const chatKey = chatStableKey(ctx);
    if (chatKey) {
        const byChat = getLegacyWiFilterByChat();
        // An explicitly stored empty chat bucket means "all formerly visible entries allowed".
        if (Object.prototype.hasOwnProperty.call(byChat, chatKey)) {
            return Array.isArray(byChat[chatKey]) ? byChat[chatKey] : [];
        }
    }
    const charKey = charStableKey(ctx);
    const byCharacter = getLegacyWiFilter();
    return charKey && Array.isArray(byCharacter[charKey]) ? byCharacter[charKey] : [];
}

function ensureCurrentWiSelection(ctx, entries) {
    const chatKey = chatStableKey(ctx);
    const stored = chatKey ? getWiSelectionByChat()[chatKey] : null;
    const initialized = initializeWorldInfoSelection({
        stored,
        candidates: entries,
        legacyDisabled: getLegacyDisabledKeys(ctx),
    });
    if (chatKey && initialized.changed) {
        getWiSelectionByChat()[chatKey] = initialized.bucket;
        saveSettingsDebounced();
    }
    return initialized.bucket;
}

function setCurrentWiSelection(ctx, bucket) {
    const chatKey = chatStableKey(ctx);
    const normalized = normalizeWorldInfoSelectionBucket(bucket);
    if (!chatKey || !normalized) return;
    getWiSelectionByChat()[chatKey] = normalized;
    saveSettingsDebounced();
}

// ─── World-book global exclusion ────────────────────────────────────────────
// 全局、按书名（非按条目、也非按角色卡）。被排除的书构画**一律不读**——优先级高于「角色卡
// 关联 / 全局启用 / persona 链接」任何一条收录途径（这类书通常是给主楼 AI 读的，不该混进
// 点/线/轴/暗历的判定）。剔除发生在 getCharBookEntries 末尾这一咽喉处，故连设置里「按角色卡
// 挑选」列表也不再显示被排除的书。存 extension_settings[PLUGIN_ID].wiExcludeBooks = [书名,…]
// （书名即 ctx.getWorldInfoNames() 的项）。照 wiFilter 的懒创建：无 DEFAULT_SETTINGS 项，getter 兜空。
function getWiExcludeSet() {
    const s = getSettings();
    const arr = Array.isArray(s.wiExcludeBooks) ? s.wiExcludeBooks : [];
    return new Set(arr.filter(x => typeof x === 'string' && x));
}
function hasWiExcluded(bookName, excluded = getWiExcludeSet()) {
    const name = String(bookName || '').trim();
    return !!name && [...excluded].some(saved => equalsIgnoreCaseAndAccents(saved, name));
}

function setWiExcluded(bookName, excluded) {
    const name = String(bookName || '').trim();
    if (!name) return;
    const s = getSettings();
    const set = new Set(Array.isArray(s.wiExcludeBooks) ? s.wiExcludeBooks : []);
    for (const saved of set) if (equalsIgnoreCaseAndAccents(saved, name)) set.delete(saved);
    if (excluded) set.add(name);
    s.wiExcludeBooks = [...set];
    saveSettingsDebounced();
}

// Resolve the list of world-book names to load for the current character.
// Prefers TavernHelper's getCharLorebooks (works uniformly across vanilla ST
// and Luker), falls back to reading character.data directly.
function getLinkedWorldNames(ctx) {
    const names = new Set();
    // 1. TavernHelper — most reliable across ST forks
    try {
        const th = globalThis?.TavernHelper;
        if (th && typeof th.getCharLorebooks === 'function') {
            const books = th.getCharLorebooks();   // { primary, additional }
            if (books?.primary) names.add(String(books.primary).trim());
            if (Array.isArray(books?.additional)) {
                for (const n of books.additional) if (n) names.add(String(n).trim());
            }
            if (names.size) return [...names].filter(Boolean);
        }
    } catch {}
    // 2. Vanilla/Luker fallback — read character.data directly
    const char = ctx.characters?.[ctx.characterId] ?? {};
    const primary = String(char.data?.extensions?.world || '').trim();
    if (primary) names.add(primary);
    try {
        const fileName = getCharaFilename(ctx.characterId);
        const extra = worldInfoCore.world_info?.charLore?.find(item => item?.name === fileName)?.extraBooks;
        if (Array.isArray(extra)) for (const name of extra) if (name) names.add(String(name).trim());
    } catch {}
    // Some cards only have the embedded name without linking
    const embeddedName = String(char.data?.character_book?.name || '').trim();
    if (embeddedName && !primary) names.add(embeddedName);
    return [...names].filter(Boolean);
}

// Global world-info names enabled in ST's right-panel WI selector.
// Three-layer resolution — first hit wins:
//   1. TavernHelper.getLorebookSettings().selected_global_lorebooks (universal)
//   2. Luker-only: ctx.chatWorldInfo.globalSelection
//   3. Vanilla ST: globalThis.world_info.globalSelect
// Empty on any failure — plugin still works with just character books.
function getGlobalWorldNames(ctx) {
    // 1. TavernHelper
    try {
        const th = globalThis?.TavernHelper;
        if (th && typeof th.getLorebookSettings === 'function') {
            const s = th.getLorebookSettings();
            if (Array.isArray(s?.selected_global_lorebooks)) {
                return s.selected_global_lorebooks.filter(Boolean);
            }
        }
    } catch {}
    // 2. Luker wrapper on getContext
    try {
        const luker = ctx?.chatWorldInfo?.globalSelection;
        if (Array.isArray(luker)) return luker.filter(Boolean);
    } catch {}
    // 3. Vanilla ST official live export, with legacy global fallback
    try {
        if (Array.isArray(worldInfoCore.selected_world_info)) return worldInfoCore.selected_world_info.filter(Boolean);
        const vanilla = globalThis?.world_info?.globalSelect;
        if (Array.isArray(vanilla)) return vanilla.filter(Boolean);
    } catch {}
    return [];
}

function getChatWorldNames(ctx) {
    const raw = ctx?.chatMetadata?.world_info;
    const list = Array.isArray(raw) ? raw : [raw];
    return [...new Set(list.map(name => String(name || '').trim()).filter(Boolean))];
}

// Returns live world-info entries for the current character. Uses ctx.loadWorldInfo
// (the live editable copy), NOT ctx.characters[].data.character_book (stale snapshot).
// Fall back to character_book when no linked entry was loaded; read failures are returned separately.
// Each item: { key, uid, label, preview, content, source, embedded, scope, hostEnabled }
//   scope = 'char'/'chat'/'persona'/'global' → 角色卡、当前聊天、用户 persona 或全局世界书来源
async function getCharBookEntries(ctx, { includeExcluded = false } = {}) {
    const items = [];
    const seen = new Set();
    const loadFailures = [];
    const recordLoadFailure = (name, scope, error) => loadFailures.push({ name, scope, error });

    // 1. Primary linked world book(s) via loadWorldInfo — live state
    const worldNames = getLinkedWorldNames(ctx);
    for (const name of worldNames) {
        try {
            const data = await ctx.loadWorldInfo(name);
            if (!data || !data.entries || typeof data.entries !== 'object') { recordLoadFailure(name, 'char', new Error('世界书返回结构异常')); continue; }
            for (const [uid, entry] of Object.entries(data.entries)) {
                const label = entry.comment
                    || (Array.isArray(entry.key) ? entry.key.join(', ') : entry.key)
                    || `条目 ${uid}`;
                const preview = String(entry.content || '')
                    .replace(/\s+/g, ' ')
                    .slice(0, 120);
                const key = `${name}::${uid}`;
                if (seen.has(key)) continue;
                seen.add(key);
                items.push({
                    key, uid,
                    label,
                    title: typeof entry.comment === 'string' ? entry.comment : '',
                    activationEntry: entry,
                    preview,
                    content: entry.content || '',
                    source : name,
                    embedded: false,
                    scope  : 'char',
                    hostEnabled: entry?.disable !== true,
                });
            }
        } catch (error) { recordLoadFailure(name, 'char', error); }
    }

    // 2. Fallback: character_book embedded in the card (only if no external world worked)
    if (items.length === 0) {
        const char = ctx.characters?.[ctx.characterId] ?? {};
        const charBook = char.data?.character_book;
        if (charBook?.entries?.length) {
            const bookName = charBook.name || '角色内置世界书';
            for (const e of charBook.entries) {
                const uid = String(e.uid ?? e.id ?? '');
                const label = e.comment
                    || (Array.isArray(e.key) ? e.key.join(', ') : e.key)
                    || `条目 ${uid}`;
                const preview = String(e.content || '')
                    .replace(/\s+/g, ' ')
                    .slice(0, 120);
                const key = `${bookName}::${uid}`;
                if (seen.has(key)) continue;
                seen.add(key);
                items.push({
                    key, uid,
                    label,
                    title: typeof e.comment === 'string' ? e.comment : '',
                    activationEntry: e,
                    preview,
                    content: e.content || '',
                    source : bookName,
                    embedded: true,
                    scope  : 'char',
                    // V2 card spec uses enabled; tolerate historical disabled-shaped cards too.
                    hostEnabled: typeof e.enabled === 'boolean' ? e.enabled : e.disabled !== true,
                });
            }
        }
    }

    // 3. Chat Lore：只绑定当前聊天的书，换聊天不跟随。
    for (const name of getChatWorldNames(ctx)) {
        try {
            const data = await ctx.loadWorldInfo(name);
            if (!data || !data.entries || typeof data.entries !== 'object') { recordLoadFailure(name, 'chat', new Error('世界书返回结构异常')); continue; }
            for (const [uid, entry] of Object.entries(data.entries)) {
                const label = entry.comment || (Array.isArray(entry.key) ? entry.key.join(', ') : entry.key) || `条目 ${uid}`;
                const key = `${name}::${uid}`;
                if (seen.has(key)) continue;
                seen.add(key);
                items.push({ key, uid, label, title: typeof entry.comment === 'string' ? entry.comment : '', activationEntry: entry, preview: String(entry.content || '').replace(/\s+/g, ' ').slice(0, 120), content: entry.content || '', source: name, embedded: false, scope: 'chat', hostEnabled: entry?.disable !== true });
            }
        } catch (error) { recordLoadFailure(name, 'chat', error); }
    }

    // 4. Global world-info (enabled via ST's WI panel — top-right世界书面板中间"启用"列表)
    const globalNames = getGlobalWorldNames(ctx);
    for (const name of globalNames) {
        if (worldNames.includes(name)) continue;   // skip if same book is already linked to char
        try {
            const data = await ctx.loadWorldInfo(name);
            if (!data || !data.entries || typeof data.entries !== 'object') { recordLoadFailure(name, 'global', new Error('世界书返回结构异常')); continue; }
            for (const [uid, entry] of Object.entries(data.entries)) {
                const label = entry.comment
                    || (Array.isArray(entry.key) ? entry.key.join(', ') : entry.key)
                    || `条目 ${uid}`;
                const preview = String(entry.content || '')
                    .replace(/\s+/g, ' ')
                    .slice(0, 120);
                const key = `${name}::${uid}`;
                if (seen.has(key)) continue;
                seen.add(key);
                items.push({
                    key, uid,
                    label,
                    title: typeof entry.comment === 'string' ? entry.comment : '',
                    activationEntry: entry,
                    preview,
                    content: entry.content || '',
                    source : name,
                    embedded: false,
                    scope  : 'global',
                    hostEnabled: entry?.disable !== true,
                });
            }
        } catch (error) { recordLoadFailure(name, 'global', error); }
    }

    // 5. 用户/persona 世界书：ST「人物设定」页给当前 persona 链接的世界书（power_user.persona_description_lorebook）。
    //    与角色卡书同源读法（loadWorldInfo 取活状态），scope='persona' 供设置面板单列一栏、可逐条开关。
    //    已作为角色卡书 / 全局书收录过的同名书跳过，避免重复。
    const personaBook = String(ctx.powerUserSettings?.persona_description_lorebook || '').trim();
    if (personaBook && !worldNames.includes(personaBook) && !globalNames.includes(personaBook)) {
        try {
            const data = await ctx.loadWorldInfo(personaBook);
            if (!data || !data.entries || typeof data.entries !== 'object') {
                recordLoadFailure(personaBook, 'persona', new Error('世界书返回结构异常'));
            } else {
                for (const [uid, entry] of Object.entries(data.entries)) {
                    const label = entry.comment
                        || (Array.isArray(entry.key) ? entry.key.join(', ') : entry.key)
                        || `条目 ${uid}`;
                    const preview = String(entry.content || '').replace(/\s+/g, ' ').slice(0, 120);
                    const key = `${personaBook}::${uid}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    items.push({
                        key, uid, label, preview,
                        title: typeof entry.comment === 'string' ? entry.comment : '',
                        activationEntry: entry,
                        content: entry.content || '',
                        source : personaBook,
                        embedded: false,
                        scope  : 'persona',
                        hostEnabled: entry?.disable !== true,
                    });
                }
            }
        } catch (error) { recordLoadFailure(personaBook, 'persona', error); }
    }

    // 全局排除：被拉黑的书名一律剔除，优先级高于其他收录途径。放在最末统一
    // 过滤，故设置里「按角色卡挑选」列表也看不到这些书（buildWorldInfoContext 与 renderWiList 共用本函数）。
    const excluded = getWiExcludeSet();
    Object.defineProperty(items, 'loadFailures', { value: Object.freeze(loadFailures), enumerable: false });
    if (!includeExcluded && excluded.size) {
        const visible = items.filter(e => !hasWiExcluded(e.source, excluded));
        Object.defineProperty(visible, 'loadFailures', { value: items.loadFailures, enumerable: false });
        return visible;
    }
    return items;
}

// 解析 ST 里注册的「全部世界书名」——供全局排除清单用。
// getWorldInfoNames() 只读内存缓存 world_names，而它要 updateWorldInfoList()（拉
// /api/worldinfo/list）才填；用户没开过酒馆 WI 面板 → 缓存冷 → 清单空。读书路径不受影响
// （走 loadWorldInfo/TavernHelper 直取），所以会出现「读书正常、排除清单空」。分层兜底、
// 首个非空即用：
//   1. 暖缓存 getWorldInfoNames()（已填则零成本）
//   2. TavernHelper（跨分支便携：新 getWorldbookNames / 旧 getLorebooks）
//   3. 强制刷新 updateWorldInfoList() 再读——/api/worldinfo/list 权威、根治空清单
async function getAllWorldNames(ctx) {
    try {
        const cached = typeof ctx.getWorldInfoNames === 'function' ? ctx.getWorldInfoNames() : [];
        if (Array.isArray(cached) && cached.length) return cached;
    } catch {}
    try {
        const th = globalThis?.TavernHelper;
        const fn = th?.getWorldbookNames || th?.getLorebooks;
        if (typeof fn === 'function') {
            const list = await fn.call(th);
            if (Array.isArray(list) && list.length) return list;
        }
    } catch {}
    try {
        if (typeof ctx.updateWorldInfoList === 'function') {
            await ctx.updateWorldInfoList();
            const refreshed = typeof ctx.getWorldInfoNames === 'function' ? ctx.getWorldInfoNames() : [];
            if (Array.isArray(refreshed)) return refreshed;
        }
    } catch {}
    return [];
}

export {
    chatStableKey, ensureCurrentWiSelection, setCurrentWiSelection,
    getWiExcludeSet, hasWiExcluded, setWiExcluded, getCharBookEntries, getAllWorldNames,
};
