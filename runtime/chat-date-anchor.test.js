import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { BUILTIN_MONTH_DAYS } from '../business/calendar/date.js';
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

test('chat anchors retain five-digit story years independently of the month table', () => {
    let saved;
    const repo = createChatAnchorRepository({
        chatId: 'custom', read: () => saved,
        write: value => { saved = structuredClone(value); return true; },
    });
    repo.set(2, 50, 'detected', { year: '12345', eraLabel: custom.era });
    assert.deepEqual(repo.get(), { ...anchor, source: 'detected' });
    repo.set(3, 29, 'detected', { year: 31200, eraLabel: '重光' });
    assert.deepEqual(repo.get(), { month: 3, day: 29, year: 31200, eraLabel: '重光', source: 'detected' });
});

test('a floor and its swipe keep five-digit years on snapshot write and read', async () => {
    const hooks = registerHooks({ resolve(id, context, next) {
        if (id === '../../../extensions.js') return { url: 'data:text/javascript,export const chat=[{swipe_id:0,swipe_info:[]}],getContext=()=>({chat})', shortCircuit: true };
        return next(id, context);
    } });
    try {
        const { writeSnapshot, readSnapshot, SNAP_KEY } = await import('../snapshot.js');
        const { chat } = await import('../../../extensions.js');
        const oldFlags = { ...custom, kind: 'gregorian', id: 'default-gregorian' };
        const builtin = { kind: 'gregorian', months: BUILTIN_MONTH_DAYS.map((days, i) => ({ name: (i + 1) + '月', days })) };
        const builtinAnchor = { month: 3, day: 29, year: 31200, eraLabel: '重光' };
        for (const [calendar, expected] of [[custom, anchor], [oldFlags, anchor], [builtin, builtinAnchor]]) {
            assert.equal(writeSnapshot(0, { calendar, anchor: expected }), true);
            assert.deepEqual(chat[0].swipe_info[0].extra[SNAP_KEY].anchor, expected);
            assert.deepEqual(readSnapshot(0).anchor, expected);
            assert.equal(writeSnapshot(0, { calendar, anchor: expected }), false);
        }
    } finally { hooks.deregister(); }
});

test('unknown and invalid anchor years stay omitted in both normalization and writes', () => {
    for (const year of [null, undefined, '', ' ', '\t\n', false, true, -1, '-1', 100000, NaN, Infinity, {}, []]) {
        const normalized = normalizeChatAnchor({ schemaVersion: 1, chatId: 'zero-year', month: 1, day: 1, year }, 'zero-year');
        assert.equal(Object.hasOwn(normalized, 'year'), false, String(year));
        const h = repository();
        h.repo.set(1, 1, 'explicit', { year });
        assert.equal(Object.hasOwn(h.saved().anchor, 'year'), false, String(year));
        assert.equal(Object.hasOwn(h.repo.get(), 'year'), false, String(year));
    }
});

test('明确聊天改名保留日期、纪年、星期校准与楼层', () => {
    let id = 'A', record;
    const repo = createChatAnchorRepository({ chatId: () => id, read: () => record, write: next => { record = next; return true; } });
    repo.set(1, 2, 'calibration', { year: 2025, weekday: 3, floor: 7, eraLabel: '当代' });
    const expected = repo.get();
    id = 'B';
    assert.equal(repo.rename('X','B'), false);
    assert.ok(repo.rename('A','B'));
    assert.deepEqual(repo.get(), expected);
});
