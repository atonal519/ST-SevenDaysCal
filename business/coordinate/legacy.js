// 旧版 IndexedDB → 文件仓库：只有每一条都成功落盘后才删除源库，失败可安全重试。
export async function migrateFromIndexedDB({ repository, indexedDBRef = globalThis.indexedDB } = {}) {
    if (!indexedDBRef?.open) return { migrated: 0, skipped: true };
    const db = await new Promise(resolve => {
        let request;
        try { request = indexedDBRef.open('sp-anchor'); } catch { resolve(null); return; }
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onupgradeneeded = () => {};
    });
    if (!db) return { migrated: 0, skipped: true };
    let rows = [];
    try {
        if (db.objectStoreNames?.contains?.('items')) rows = await new Promise(resolve => {
            try { const request = db.transaction('items', 'readonly').objectStore('items').getAll(); request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []); request.onerror = () => resolve(null); }
            catch { resolve(null); }
        });
    } finally { db.close?.(); }
    if (!Array.isArray(rows)) return { migrated: 0, failed: true };
    if (!rows.length) { try { indexedDBRef.deleteDatabase?.('sp-anchor'); } catch {} return { migrated: 0 }; }
    let migrated = 0;
    for (const item of rows) {
        if (!item?.id) return { migrated, failed: true, error: new Error('legacy item missing id') };
        try { await repository.addItem(item); migrated++; } catch (error) { return { migrated, failed: true, error }; }
    }
    try { indexedDBRef.deleteDatabase?.('sp-anchor'); } catch {}
    return { migrated };
}
