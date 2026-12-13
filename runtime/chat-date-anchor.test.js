import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createChatAnchorRepository, normalizeChatAnchor } from './chat-date-anchor.js';

function repository() {
    let saved = null;
    const repo = createChatAnchorRepository({ chatId: 'zero-year', read: () => saved, write: value => { saved = value; return true; } });
    return { repo, saved: () => saved };
}

test('chat anchor set and get preserve numeric and string zero years', () => {
    for (const year of [0, '0', '0000', ' 0 ', 1, '2026']) {
        const h = repository();
        const set = h.repo.set(2, 29, 'detected', { year, eraLabel: '天历' });
        assert.equal(set.ok, true);
        assert.equal(set.anchor.year, Number(year));
        assert.equal(h.saved().anchor.year, Number(year));
        assert.equal(h.repo.get().year, Number(year));
        assert.equal(h.repo.get().eraLabel, '天历');
    }
});

const custom = { kind: 'custom', era: '王国历', months: [{ name: '始月', days: 50 }, { name: '霜月', days: 50 }] };
const anchor = { month: 2, day: 50, year: 12345, eraLabel: '王国历' };

test('chat anchors retain five-digit years only under the active custom calendar', () => {
    let saved;
    let calendar = custom;
    const repo = createChatAnchorRepository({
        chatId: 'custom', calendar: () => calendar, read: () => saved,
        write: value => { saved = structuredClone(value); return true; },
    });
    repo.set(2, 50, 'detected', { year: '12345', eraLabel: custom.era });
    assert.deepEqual(repo.get(), { ...anchor, source: 'detected' });
    calendar = { kind: 'gregorian' };
    assert.equal(repo.get().year, undefined);
    calendar = custom;
    assert.equal(repo.get().year, 12345);
});

test('a floor and its swipe keep the custom year on snapshot write and read', async () => {
    const hooks = registerHooks({ resolve(id, context, next) {
        if (id === '../../../extensions.js') return { url: 'data:text/javascript,export const chat=[{swipe_id:0,swipe_info:[]}],getContext=()=>({chat})', shortCircuit: true };
        return next(id, context);
    } });
    try {
        const { writeSnapshot, readSnapshot, SNAP_KEY } = await import('../snapshot.js');
        const { chat } = await import('../../../extensions.js');
        const oldFlags = { ...custom, kind: 'gregorian', id: 'default-gregorian' };
        for (const calendar of [custom, oldFlags]) {
            assert.equal(writeSnapshot(0, { calendar, anchor }), true);
            assert.deepEqual(chat[0].swipe_info[0].extra[SNAP_KEY].anchor, anchor);
            assert.deepEqual(readSnapshot(0).anchor, anchor);
            assert.equal(writeSnapshot(0, { calendar, anchor }), false);
        }
    } finally { hooks.deregister(); }
});

test('unknown and invalid anchor years stay omitted in both normalization and writes', () => {
    for (const year of [null, undefined, '', ' ', '\t\n', false, true, -1, '-1', 10000, NaN, Infinity, {}, []]) {
        const normalized = normalizeChatAnchor({ schemaVersion: 1, chatId: 'zero-year', month: 1, day: 1, year }, 'zero-year');
        assert.equal(Object.hasOwn(normalized, 'year'), false, String(year));
        const h = repository();
        h.repo.set(1, 1, 'explicit', { year });
        assert.equal(Object.hasOwn(h.saved().anchor, 'year'), false, String(year));
        assert.equal(Object.hasOwn(h.repo.get(), 'year'), false, String(year));
    }
});
