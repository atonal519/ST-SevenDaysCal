import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createChatAnchorRepository } from '../../runtime/chat-date-anchor.js';
import { createPhoneCalendarApi, createAxisCalendarSource } from './phone.js';

// 使用历法管理实际的读取和归一逻辑，只替换依赖宿主的入口。
const dataUrl = new URL('./data.js', import.meta.url).href;
const stubs = {
    '../../store.js': 'export let saved; export const set = v => { saved = v }, keyDesc = kind => kind, readStore = kind => kind === "caldesc" ? saved : null, writeStore = null, writeStoreConfirmed = null;',
    '../../runtime/settings.js': 'export const getSettings = () => { throw Error("settings write path"); };',
    '../../../../../../script.js': 'export const saveSettingsDebounced = null;',
    '../../../../../extensions.js': 'export const getContext = () => ({});',
};
const stubUrl = key => 'data:text/javascript,' + encodeURIComponent(stubs[key]);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === dataUrl && Object.hasOwn(stubs, specifier)) return { url: stubUrl(specifier), shortCircuit: true };
    return nextResolve(specifier, context);
} });
const { DEFAULT_CAL, normalizeCalDesc, loadCalDesc } = await import(dataUrl).finally(() => hooks.deregister());
const { set } = await import(stubUrl('../../store.js'));

function fixture(saved) {
    set(saved);
    const data = saved ? { 'caldesc-user': saved } : {};
    const ctx = { chatId: 'A', chatMetadata: { 'sp-store': { version: 1, data } }, characterId: 0, characters: [{ avatar: 'a.png' }] };
    const settings = {};
    const repository = createChatAnchorRepository({
        chatId: () => ctx.chatId, calendar: loadCalDesc,
        write: record => { data['date-anchor-user'] = record; return true; },
    });
    let phoneReads = 0;
    const api = createPhoneCalendarApi({
        readAxis: createAxisCalendarSource({ context: () => ctx, settings: () => settings, normalizeCalendar: normalizeCalDesc, defaultCalendar: DEFAULT_CAL }),
        read: () => { phoneReads++; return { calendar: loadCalDesc(), today: { year: 2025, month: 2, day: 1 }, items: [] }; },
    });
    return { api, ctx, data, settings, repository, read: (expectedChatId = 'A') => api.getAxisCalendar({ expectedChatId }), phoneReads: () => phoneReads };
}

test('axis returns the default year table and same-chat era without reading messages, events or schedules', () => {
    const { api, ctx, data, repository, read, phoneReads } = fixture();
    repository.set(2, 15, 'detected', { year: 2025, eraLabel: ' 城历 ', calibration: { weekday: 3, floor: 8 } });
    let touched = 0;
    for (const [owner, key] of [[ctx, 'chat'], [data, 'almanac-user'], [ctx.chatMetadata, 'sp-ledger']]) {
        Object.defineProperty(owner, key, { get() { touched++; throw Error(key); } });
    }
    const expected = { chatId: 'A', source: 'default', calendar: loadCalDesc(), anchor: { year: 2025, month: 2, day: 15, eraLabel: '城历' } };
    const result = read();
    assert.deepEqual(result, expected);
    assert.equal(result.calendar.months[1].days, 29);
    result.calendar.months[1].days = 1;
    result.anchor.eraLabel = '';
    assert.deepEqual(read(), expected);
    assert.equal(touched, 0);
    assert.equal(phoneReads(), 0);
    assert.equal(api.apiVersion, 1);
    assert.equal(api.getPhoneCalendar().days.length, 28);
    assert.equal(api.getPhoneCalendarContext(), null);
});

test('saved calendars preserve month order, metadata and story years without leaking stored references', () => {
    const { data, read, repository } = fixture({
        kind: 'custom', title: ' 星历 ', era: '王国历', weekdayCycle: 8, epochYear: 0, absoluteCycle: true,
        months: [{ name: '长月', days: 50 }, { name: '雪月', days: 20 }], ts: 123, privateData: 'private',
    });
    repository.set(1, 50, 'explicit', { year: 3020, eraLabel: '王国历' });
    const before = structuredClone(data);
    const result = read();
    assert.deepEqual(result, { chatId: 'A', source: 'saved', calendar: loadCalDesc(), anchor: { year: 3020, month: 1, day: 50, eraLabel: '王国历' } });
    result.calendar.months.reverse();
    result.calendar.months[0].name = 'changed';
    result.anchor.day = 1;
    assert.deepEqual(data, before);
    assert.deepEqual(read().calendar, loadCalDesc());
});

test('axis requires a matching active host chat and readable storage, and respects character exclusion', () => {
    const { api, ctx, settings, read } = fixture({ months: [{ name: '旧月', days: 20 }] });
    assert.equal(api.getAxisCalendar(), null);
    assert.equal(read('B'), null);
    settings.pluginEnabled = false;
    assert.equal(read(), null);
    settings.pluginEnabled = true;
    settings.characterExcludeAvatars = ['a.png'];
    assert.equal(read(), null);
    settings.characterExcludeAvatars = [];
    ctx.chatId = 'B';
    ctx.chatMetadata = {};
    assert.equal(read(), null);
    assert.deepEqual(read('B'), { chatId: 'B', calendar: DEFAULT_CAL, source: 'default', anchor: null });
    assert.deepEqual(ctx.chatMetadata, {});
    for (const metadata of [null, { 'sp-storage': {} }, { 'sp-store': {} }, { 'sp-store': { data: [] } }]) {
        ctx.chatMetadata = metadata;
        const before = structuredClone(metadata);
        assert.equal(read('B'), null);
        assert.deepEqual(metadata, before);
    }
    ctx.chatId = '';
    ctx.chatMetadata = {};
    assert.equal(read(''), null);
});

test('axis drops cleared, invalid or foreign anchors and falls back exactly like calendar management', () => {
    const { data, repository, read } = fixture({ months: [] });
    assert.deepEqual(read(), { chatId: 'A', calendar: loadCalDesc(), source: 'default', anchor: null });
    repository.set(1, 3, 'explicit', { year: 0 });
    assert.deepEqual(read().anchor, { month: 1, day: 3, year: 0 });
    repository.set(1, 3, 'explicit', { eraLabel: '初元' });
    assert.deepEqual(read().anchor, { month: 1, day: 3, eraLabel: '初元' });
    data['date-anchor-user'].chatId = 'B';
    assert.equal(read().anchor, null);
    data['date-anchor-user'].chatId = 'A';
    data['date-anchor-user'].anchor.chatId = 'B';
    assert.equal(read().anchor, null);
    repository.set(1, 32);
    assert.equal(read().anchor, null);
    repository.clear();
    assert.equal(read().anchor, null);
});

test('axis rejects a stale request if the host changes during a read and handles unavailable metadata', () => {
    const { ctx, data, read } = fixture();
    ctx.chatId = '   ';
    assert.equal(read('   '), null);
    delete ctx.chatId;
    let active = 'A';
    ctx.getCurrentChatId = () => active;
    assert.equal(read().chatId, 'A');
    Object.defineProperty(data, 'caldesc-user', { get() { active = 'B'; return DEFAULT_CAL; } });
    assert.equal(read(), null);
    Object.defineProperty(ctx, 'chatMetadata', { get() { throw Error('chat unavailable'); } });
    assert.equal(read('B'), null);
});
