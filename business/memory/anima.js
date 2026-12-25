import { selectVisibleChatHistory } from '../lines/history.js';

// Anima 按世界书条目保存章节。合并全部章节后按相关性选片，输出恢复剧情顺序。
export function createAnimaReader({ getContext, getSettings, getWrapperSettings, stripTags, helper = () => globalThis.TavernHelper }) {
    function getAnimaRecallCount() {
        const n = parseInt(getSettings().animaRecallCount, 10);
        return Number.isFinite(n) ? Math.max(1, Math.min(50, n)) : 20;
    }
    function animaTextTokens(text) {
        const source = String(text || '').toLowerCase().replace(/\s+/g, ' ');
        const tokens = new Set();
        for (const run of source.match(/[\u3400-\u9fff]{2,}/g) || []) {
            if (run.length <= 8) tokens.add(run);
            for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2));
        }
        for (const word of source.match(/[a-z0-9_]{2,}/g) || []) tokens.add(word);
        return tokens;
    }
    function buildAnimaRecallQuery(explicitQuery = '', { recentText, maxFloor } = {}) {
        let tail = recentText;
        if (tail == null) {
            const chat = getContext()?.chat || [];
            const scoped = Number.isInteger(maxFloor) ? chat.slice(0, maxFloor + 1) : chat;
            const stripOpts = getWrapperSettings();
            tail = selectVisibleChatHistory(scoped, 6, {
                mapMessage: message => stripTags(String(message.mes || ''), stripOpts).trim().slice(-700) || null,
            }).join('\n');
        }
        return (explicitQuery + '\n' + String(tail).slice(-4200)).slice(-6000);
    }
    function selectAnimaSlices(slices, query, limit) {
        const q = animaTextTokens(query);
        return slices.map(item => {
            const hay = animaTextTokens(`${item.tags}\n${item.text}`);
            let score = 0;
            for (const token of q) if (hay.has(token)) score += token.length >= 4 ? 2 : 1;
            return { ...item, score, rankTime: Date.parse(item.time) || 0 };
        }).sort((a, b) => b.score - a.score || b.batch - a.batch || b.slice - a.slice || b.rankTime - a.rankTime)
            .slice(0, limit).sort((a, b) => a.batch - b.batch || a.slice - b.slice || a.rankTime - b.rankTime);
    }

    async function getAnimaMemText(opts = {}) {
        const th = helper();
        if (!th || typeof th.getChatWorldbookName !== 'function' || typeof th.getWorldbook !== 'function') {
            throw new Error('Anima 记忆接口未就绪');
        }
        const wbName = await th.getChatWorldbookName('current');
        if (!wbName) throw Object.assign(new Error('Anima 当前聊天未绑定世界书'), { code: 'memory-source-unavailable' });
        const entries = await th.getWorldbook(wbName);
        if (!Array.isArray(entries)) {
            throw new Error('Anima 世界书读取失败');
        }

        const all = [];
        for (const entry of entries) {
            const ex = entry?.extra;
            if (ex?.createdBy !== 'anima_summary' || !Array.isArray(ex.history)) continue;
            const content = String(entry.content || '');
            for (const h of ex.history) {
                const uid = h.unique_id !== undefined ? h.unique_id : h.index;
                if (uid === undefined || uid === null) continue;
                const sliceTag = String(uid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const sliceMatch = content.match(new RegExp(`<${sliceTag}>([\\s\\S]*?)<\\/${sliceTag}>`));
                const sliceText = sliceMatch?.[1]?.trim();
                if (!sliceText) continue;
                all.push({
                    text          : sliceText,
                    tags          : Array.isArray(h.tags) ? h.tags.join(' ') : String(h.tags || ''),
                    batch         : Number(h.batch_id !== undefined ? h.batch_id : h.index) || 0,
                    slice         : Number(h.slice_id !== undefined ? h.slice_id : 0) || 0,
                    time          : h.narrative_time,
                });
            }
        }
        if (!all.length) return '';

        const selected = selectAnimaSlices(all, opts.full ? '' : buildAnimaRecallQuery(opts.query, opts), opts.full ? all.length : getAnimaRecallCount());
        return selected.map(item => item.text).join('\n\n');
    }

    return { getAnimaRecallCount, buildAnimaRecallQuery, selectAnimaSlices, getAnimaMemText };
}
