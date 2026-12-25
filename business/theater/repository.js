import { DRAFT_PREFIX } from './constants.js';
import { cloneTheaterList, cloneTheaterPiece, normalizeTheaterList, theaterPieceBaseline } from './schema.js';

export function createTheaterRepository({ storage, metadata, persist, keyForChat, legacyKey, cap = 10 } = {}) {
    let permanentQueue = Promise.resolve();
    const enqueuePermanent = operation => { const task = permanentQueue.then(operation, operation); permanentQueue = task.catch(() => {}); return task; };
    const draftKey = target => target?.draftKey || keyForChat?.(target?.chatId ?? target);
    const readDrafts = chatId => {
        const key = draftKey(chatId); if (!key) return [];
        try { return cloneTheaterList(JSON.parse(storage?.getItem?.(key) || '[]')); } catch { return []; }
    };
    const writeDrafts = (chatId, list) => {
        const key = draftKey(chatId); if (!key) return false;
        try { storage?.setItem?.(key, JSON.stringify(normalizeTheaterList(list).slice(-cap))); return { ok: true }; } catch (error) { return { ok: false, error }; }
    };
    function moveDrafts(from, to) {
        if (from === to) return;
        try {
            const raw = storage?.getItem(from);
            if (!raw) return;
            const previous = storage.getItem(to);
            if (previous && previous !== '[]') {
                const pieces = JSON.parse(previous);
                const ids = new Set(pieces.map(p => p.id));
                storage.setItem(to, JSON.stringify([...pieces, ...JSON.parse(raw).filter(p => !ids.has(p.id))]));
            } else storage.setItem(to, raw);
            storage.removeItem(from);
        } catch (error) { console.warn('[SP theater] 草稿改名未完成', error); }
    }
    const readMeta = target => {
        const m = target?.metadata || metadata?.(); if (!m || typeof m !== 'object') return null;
        if (!Array.isArray(m.saved)) m.saved = []; if (m.version !== 1) m.version = 1;
        return m;
    };
    const changed = () => ({ ok: false, conflict: true, commitState: 'conflict', error: new Error('theater-piece-conflict') });
    const save = target => {
        try { const pending = (target?.persist || persist)?.(); pending?.catch?.(error => console.warn('[SP theater] host save rejected after local apply', error)); }
        catch (error) { console.warn('[SP theater] host save threw after local apply', error); }
        return { ok: true, chatId: target?.chatId, dispatched: true, commitState: 'local-applied' };
    };
    return {
        draftTarget: (chatId, layer, context) => ({ chatId, draftKey: layer === 'legacy' ? legacyKey?.(chatId) : keyForChat?.(chatId, context) }),
        loadLegacyDrafts: chatId => legacyKey ? readDrafts({ draftKey: legacyKey(chatId) }) : [],
        loadDrafts: readDrafts,
        renameDrafts(oldId, newId, context) {
            const from = keyForChat(oldId, context), to = keyForChat(newId, context);
            moveDrafts(from, to);
        },
        renameCharacter(oldAvatar, newAvatar) {
            if (!oldAvatar || !newAvatar || oldAvatar === newAvatar) return;
            const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
            for (const key of keys) {
                if (!key?.startsWith(DRAFT_PREFIX)) continue;
                let parts;
                try { parts = JSON.parse(key.slice(DRAFT_PREFIX.length)); } catch { continue; }
                if (parts?.[0] === 'character' && parts[1] === oldAvatar) moveDrafts(key, keyForChat(parts[2], { avatarId: newAvatar }));
            }
        },
        pushDraft: (chatId, piece) => writeDrafts(chatId, [...readDrafts(chatId), cloneTheaterPiece(piece)]),
        updateDraft(chatId, id, patch, baseline) {
            const list = readDrafts(chatId), i = list.findIndex(p => String(p.id) === String(id));
            if (i < 0) return { ok: false, error: new Error('draft-not-found') };
            if (baseline && theaterPieceBaseline(list[i]) !== baseline) return changed();
            list[i] = { ...list[i], ...patch, id: list[i].id }; return writeDrafts(chatId, list);
        },
        deleteDraft(chatId, id, baseline) {
            const list = readDrafts(chatId), current = list.find(p => String(p.id) === String(id));
            if (!current) return { ok: false, missing: true };
            if (baseline && theaterPieceBaseline(current) !== baseline) return changed();
            return writeDrafts(chatId, list.filter(p => String(p.id) !== String(id)));
        },
        loadSaved: target => cloneTheaterList(readMeta(target)?.saved || []),
        promoteToSaved: (target, piece, options = {}) => enqueuePermanent(async () => {
            const m = readMeta(target); if (!m) return { ok: false, error: new Error('metadata-unavailable') };
            if (options.draftBaseline && theaterPieceBaseline(readDrafts(target).find(item => item.id === piece?.id)) !== options.draftBaseline) return changed();
            if (options.savedBaseline && theaterPieceBaseline(m.saved.find(item => item.id === piece?.id)) !== options.savedBaseline) return changed();
            if (m.saved.some(p => p.id === piece?.id)) return { ok: true, duplicate: true };
            m.saved = [...m.saved, cloneTheaterPiece(piece)]; return save(target);
        }),
        updateSavedTitle: (target, id, title, options = {}) => enqueuePermanent(async () => {
            const m = readMeta(target); if (!m) return { ok: false, error: new Error('metadata-unavailable') };
            const index = m.saved.findIndex(item => String(item.id) === String(id));
            if (index < 0) return { ok: false, missing: true, error: new Error('saved-piece-not-found') };
            if (options.savedBaseline && theaterPieceBaseline(m.saved[index]) !== options.savedBaseline) return changed();
            m.saved = m.saved.map((item, i) => i === index ? { ...item, title: String(title ?? '').trim() } : item); return save(target);
        }),
        deleteSaved: (target, id, options = {}) => enqueuePermanent(async () => {
            const m = readMeta(target); if (!m) return { ok: false, error: new Error('metadata-unavailable') };
            if (options.baseline && theaterPieceBaseline(m.saved.find(item => item.id === id)) !== options.baseline) return changed();
            const next = m.saved.filter(p => String(p.id) !== String(id));
            if (next.length === m.saved.length) return { ok: true, missing: true };
            m.saved = next; return save(target);
        }),
        clearSaved: target => enqueuePermanent(async () => {
            const m = readMeta(target); if (!m) return { ok: false, error: new Error('metadata-unavailable') };
            if (!m.saved.length) return { ok: true, missing: true };
            m.saved = []; return save(target);
        }),
        draftBaseline: (chatId, id) => theaterPieceBaseline(readDrafts(chatId).find(piece => piece.id === String(id))),
        savedBaseline: (target, id) => theaterPieceBaseline(readMeta(target)?.saved?.find(piece => String(piece.id) === String(id))),
    };
}
