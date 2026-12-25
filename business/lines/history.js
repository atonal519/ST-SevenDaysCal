// Select the ordinary chat history window. System messages are hidden transport
// records (for example external summary layers), not conversational turns.
// The caller supplies the final content sanitizer so this helper stays unaware
// of prompt formatting and variable substitution.
const PLAYER_FLOORS_PER_TURN = 3;
const isVisibleText = message => message && !message.is_system && !message.is_hidden
    && !message.extra?.is_hidden && String(message.role || '').toLowerCase() !== 'system'
    && String(message.mes ?? '').trim().length > 0;

export function selectVisibleChatHistory(messages = [], historyLimit = 3, { excludedAssistant = null, includePlayers = false, mapMessage = message => message } = {}) {
    if (!(Number(historyLimit) > 0)) return [];
    const all = Array.isArray(messages) ? messages : [];
    const quota = Math.floor(Number(historyLimit));
    const isEligibleAssistant = (message, mesId) =>
        isVisibleText(message) && !message.is_user
        && !(excludedAssistant && mesId === Number(excludedAssistant.mesId) && String(message.mes ?? '') === String(excludedAssistant.text ?? ''));
    if (!includePlayers) {
        const recent = [];
        for (let id = all.length - 1; id >= 0 && recent.length < quota; id--) {
            if (!isEligibleAssistant(all[id], id)) continue;
            const mapped = mapMessage(all[id], id);
            if (mapped != null) recent.push(mapped);
        }
        return recent.reverse();
    }

    // A message removed by the caller's sanitizer cannot occupy an assistant slot or split a turn.
    const selected = [];
    let previous = -1;
    for (let mesId = all.length - 1; mesId >= 0; mesId--) {
        const message = all[mesId];
        if (!isEligibleAssistant(message, mesId)) continue;
        const mapped = mapMessage(message, mesId);
        if (mapped == null) continue;
        if (selected.length === quota) {
            previous = mesId;
            break;
        }
        selected.push({ mesId, mapped });
    }
    const playersBetween = (first, end, limit) => {
        const recent = [];
        for (let mesId = end - 1; mesId >= first && recent.length < limit; mesId--) {
            const message = all[mesId];
            if (!message?.is_user || !isVisibleText(message)) continue;
            const mapped = mapMessage(message, mesId);
            if (mapped != null) recent.push(mapped);
        }
        return recent.reverse();
    };
    const history = [];
    for (const { mesId, mapped } of selected.reverse()) {
        history.push(...playersBetween(previous + 1, mesId, PLAYER_FLOORS_PER_TURN), mapped);
        previous = mesId;
    }
    history.push(...playersBetween(previous + 1, all.length, 1));
    return history;
}
