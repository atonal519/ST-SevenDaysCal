import { normalizeEditableText, validatePointDescription } from '../utils/text-edit.js';
import { replacePointEventBlock, pointEventToRawLine } from './parse.js';

export function editPointDescription(raw, dayKey, eventIndex, value) {
    return editPointFields(raw, dayKey, eventIndex, { desc: value });
}

export function editPointFields(raw, dayKey, eventIndex, values = {}) {
    const desc = normalizeEditableText(values.desc);
    const dynamic = Object.hasOwn(values, 'npcAction') ? normalizeEditableText(values.npcAction) : null;
    if (validatePointDescription(desc + (dynamic ?? ''))) return { ok: false, reason: 'pipe', raw };
    let npcAction;
    const next = replacePointEventBlock(raw, { dayKey, eventIndex }, event => {
        npcAction = dynamic ?? event.npcAction;
        return pointEventToRawLine({ ...event, desc, npcAction, adult: false });
    });
    if (next == null) return { ok: false, reason: 'not-found', raw };
    return { ok: true, raw: next, value: desc, values: { desc, npcAction } };
}
