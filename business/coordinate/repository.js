import { INDEX_NAME, emptyIndex, normalizeIndex, fileNameOf, toMeta, formatBytes, SIZE_WARN_BYTES, SPACE_NOTE_KIND, createSpaceNote } from './schema.js';
import { uploadJson, readJson, deleteJson, createCoordinateHostPorts } from '../../runtime/coordinate-host-ports.js';

export function createCoordinateRepository({ ports = createCoordinateHostPorts(), warnBytes = SIZE_WARN_BYTES } = {}) {
    let cache = null;
    let readPromise = null;
    let mutation = Promise.resolve();

    const readIndex = async (force = false) => {
        if (cache && !force) return cache;
        if (readPromise && !force) return readPromise;
        readPromise = (async () => {
            const result = await readJson(ports, INDEX_NAME);
            // 只有明确 404 才认为索引不存在；网络错误、5xx、坏 JSON 直接抛出，禁止空索引覆盖旧数据。
            const next = result.missing ? emptyIndex() : normalizeIndex(result.value);
            if (!next) throw new Error(`invalid coordinate index: ${INDEX_NAME}`);
            cache = next;
            return cache;
        })();
        try { return await readPromise; } finally { readPromise = null; }
    };
    const cloneIndex = value => JSON.parse(JSON.stringify(value));
    const saveIndex = async candidate => {
        const next = candidate || cache;
        if (!next) throw new Error('coordinate index is not loaded');
        try { await uploadJson(ports, INDEX_NAME, next); }
        catch (error) { cache = null; throw error; }
        cache = next;
    };
    const partialError = (error, detail) => Object.assign(error instanceof Error ? error : new Error(String(error || 'coordinate mutation failed')), detail);
    // 同源页面共享文件索引。每次修改先取当前版本，避免旧窗口把后来添加的收藏覆盖掉。
    const serial = task => {
        const update = async () => {
            if (readPromise) await readPromise;
            await readIndex(true);
            return task();
        };
        const run = () => globalThis.navigator?.locks?.request
            ? navigator.locks.request(INDEX_NAME, update) : update();
        const next = mutation.then(run, run);
        mutation = next.catch(() => {});
        return next;
    };
    const ensureTag = (index, name, color) => {
        const existing = index.tags.find(tag => tag.name === name);
        if (existing) return existing;
        const id = globalThis.crypto?.randomUUID?.() || `t-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
        const tag = { id, name, color: String(color || '') };
        index.tags.push(tag);
        return tag;
    };
    const addItemUnlocked = async (source, tagName) => {
        const idx = cloneIndex(await readIndex());
        const i = idx.items.findIndex(item => item.id === String(source.id || ''));
        if (tagName && idx.items[i]?.kind === SPACE_NOTE_KIND) return api.getItem(source.id);
        const item = tagName ? { ...source, tags: [ensureTag(idx, tagName, 'slate').id] } : source;
        const meta = toMeta(item);
        if (i < 0) idx.items.push(meta); else idx.items[i] = meta;
        await uploadJson(ports, fileNameOf(item.id), item);
        try { await saveIndex(idx); }
        catch (error) { throw partialError(error, { partial: true, detailWritten: true, itemId: item.id }); }
        return item;
    };

    const api = {
        ports,
        loadIndex: readIndex,
        invalidate() { cache = null; },
        async getItem(id) {
        if (!id) return null;
        const result = await readJson(ports, fileNameOf(id));
        return result.missing ? null : result.value;
    },
        getAllItems: async () => (await readIndex()).items.map(item => ({ ...item, html: '' })),
        hasSpaceNote: (id, chatId) => cache?.items.some(item => item.kind === SPACE_NOTE_KIND && item.id === id && String(item.chatId) === String(chatId)) ?? null,
        countItems: async () => (await readIndex()).items.length,
        getTags: async () => [...(await readIndex()).tags],
        estimateBytes: async () => (await readIndex()).items.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0),
        formatBytes,
        checkSize: async () => {
        const bytes = await api.estimateBytes();
        return { bytes, over: bytes > (Number(ports.settings()?.anchorSizeWarnBytes) || warnBytes), warnBytes };
    },
        addItem: item => serial(() => addItemUnlocked(item)),
        addSpaceNote(input) {
            const note = createSpaceNote(input);
            return note ? serial(() => addItemUnlocked(note, '间')) : Promise.resolve(null);
        },
        deleteItem: id => serial(async () => {
            if (!id) return;
            const current = await readIndex();
            const removed = current.items.find(item => item.id === id);
            const original = await api.getItem(id);
            const idx = cloneIndex(current);
            await deleteJson(ports, fileNameOf(id));
            const before = idx.items.length; idx.items = idx.items.filter(x => x.id !== id);
            if (before !== idx.items.length) {
                try { await saveIndex(idx); }
                catch (error) {
                    if (original) {
                        try { await uploadJson(ports, fileNameOf(id), original); }
                        catch (restoreError) { cache = null; throw partialError(error, { partial: true, uncertain: true, itemId: id, restoreError }); }
                        throw partialError(error, { recovered: true, itemId: id });
                    }
                    cache = null;
                    throw partialError(error, { partial: true, uncertain: true, itemId: id });
                }
            }
            return removed ? { ...removed } : null;
        }),
        addTag: (name, color) => serial(async () => {
            const nm = String(name || '').trim(); if (!nm) return null;
            const current = await readIndex();
            const old = current.tags.find(tag => tag.name === nm);
            if (old) return old;
            const idx = cloneIndex(current);
            const tag = ensureTag(idx, nm, color); await saveIndex(idx); return tag;
        }),
        renameTag: (id, name) => serial(async () => {
            const idx = cloneIndex(await readIndex());
            const tag = idx.tags.find(item => item.id === id);
            const nextName = String(name || '').trim();
            if (!tag || !nextName || tag.name === nextName) return;
            tag.name = nextName;
            await saveIndex(idx);
        }),
        recolorTag: (id, color) => serial(async () => {
            const idx = cloneIndex(await readIndex());
            const tag = idx.tags.find(item => item.id === id);
            if (!tag) return;
            tag.color = String(color || '');
            await saveIndex(idx);
        }),
        updateTag: (id, name, color) => serial(async () => {
            const idx = cloneIndex(await readIndex());
            const tag = idx.tags.find(item => item.id === id);
            const nextName = String(name || '').trim();
            if (!tag) return;
            const resolvedName = nextName || tag.name;
            const nextColor = String(color || '');
            if (tag.name === resolvedName && tag.color === nextColor) return;
            tag.name = resolvedName; tag.color = nextColor;
            await saveIndex(idx);
        }),
        setItemTags: (id, tags) => serial(async () => {
            const item = await api.getItem(id);
            if (!item) return;
            item.tags = Array.isArray(tags) ? [...tags] : [];
            await addItemUnlocked(item);
        }),
        findItemIdsByFloor: async (chatId, floor) => {
            const { items } = await readIndex();
            return items.filter(item => item.kind !== SPACE_NOTE_KIND
                && String(item.chatId) === String(chatId)
                && (Number(item.messageId) === Number(floor) || Number(item.floorIndex) === Number(floor)))
                .map(item => item.id);
        },
        listByChat: async () => {
            const items = await api.getAllItems();
            const buckets = new Map();
            for (const item of items) {
                // 分支和主聊天可共享 hash，收藏跟随实际文件。
                const key = String(item.chatId ?? '');
                const bucket = buckets.get(key) || {
                    chatId: item.chatId, chatIdHash: item.chatIdHash ?? null,
                    chatName: item.chatName || '(未命名聊天)', charName: item.charName || '',
                    items: [], latestTs: 0,
                };
                bucket.items.push(item);
                if (item.ts >= bucket.latestTs) {
                    bucket.latestTs = item.ts;
                    bucket.chatId = item.chatId ?? bucket.chatId;
                    bucket.chatName = item.chatName || bucket.chatName;
                    bucket.charName = item.charName || bucket.charName;
                }
                buckets.set(key, bucket);
            }
            return [...buckets.values()].map(bucket => ({
                ...bucket,
                count: bucket.items.length,
                items: bucket.items.sort((a, b) => (Number(b.floorIndex) || 0) - (Number(a.floorIndex) || 0) || b.ts - a.ts),
            })).sort((a, b) => b.latestTs - a.latestTs);
        },
        deleteTag: id => serial(async () => {
            const idx = cloneIndex(await readIndex());
            const affected = idx.items.filter(item => item.tags?.includes(id));
            const completedItemIds = [];
            try {
                for (const meta of affected) {
                    const item = await api.getItem(meta.id); if (!item) continue;
                    item.tags = (item.tags || []).filter(tag => tag !== id);
                    await uploadJson(ports, fileNameOf(item.id), item);
                    completedItemIds.push(item.id);
                    meta.tags = (meta.tags || []).filter(tag => tag !== id);
                }
                idx.tags = idx.tags.filter(tag => tag.id !== id);
                await saveIndex(idx);
                return affected.length;
            } catch (error) {
                if (completedItemIds.length) cache = null;
                throw partialError(error, { partial: completedItemIds.length > 0, completedItemIds });
            }
        }),
        renameChatId: (oldId, newId, name = '', hash = null) => serial(async () => {
            const idx = cloneIndex(await readIndex());
            const matches = idx.items.filter(item => String(item.chatId) === String(oldId));
            if (!matches.length) return 0;
            const patch = { chatId: String(newId), chatName: String(name || newId) };
            if (hash != null) patch.chatIdHash = hash;
            for (const meta of matches) {
                const item = await api.getItem(meta.id);
                if (item) await uploadJson(ports, fileNameOf(meta.id), { ...item, ...patch });
                Object.assign(meta, patch);
            }
            await saveIndex(idx);
            return matches.length;
        }),
    };
    return api;
}
