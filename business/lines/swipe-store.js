const PREFIX = 'sp-lines-swipe-';

function normalizePart(value) {
    return String(value ?? '').replace(/[\u0000\n\r]/g, '');
}
// 旧版按聊天和楼号保存候选线。当前只清理对应聊天的旧键，不再复制正式记录。
export function createSwipeLinesStore({ storage = globalThis.localStorage } = {}) {
    const clearAll = chatId => {
        const prefix = `${PREFIX}${normalizePart(chatId)}-`;
        if (!chatId || !storage?.length || !storage?.key || !storage?.removeItem) return 0;
        const keys = [];
        try {
            for (let i = 0; i < storage.length; i++) {
                const key = storage.key(i);
                if (key?.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length))) keys.push(key);
            }
            keys.forEach(key => storage.removeItem(key));
            return keys.length;
        } catch { return 0; }
    };
    return { clearAll };
}
