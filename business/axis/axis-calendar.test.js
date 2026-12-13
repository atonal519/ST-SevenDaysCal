import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createChatAnchorRepository } from '../../runtime/chat-date-anchor.js';
import { createPhoneCalendarApi, createAxisCalendarSource } from './phone.js';
import { createCalendarManager } from './manager.js';
import { createAxisTransactionController } from './transaction.js';
import { bindStoryClock, parseJudgedDate, parseStoryClock } from './story-clock.js';
import { addCalendarDays, isGregorian } from '../calendar/date.js';
import { daysBetweenCalendarDates } from './full-ordinal.js';
import { parseCalendar } from '../point/parse.js';

// 使用历法管理实际的读取和归一逻辑，只替换依赖宿主的入口。
const dataUrl = new URL('./data.js', import.meta.url).href;
const stubs = {
    '../../store.js': 'export let saved; export const set = v => { saved = v }, keyDesc = kind => kind, readStore = kind => kind === "caldesc" ? saved : null, writeStore = null, writeStoreConfirmed = null;',
    '../../runtime/settings.js': 'let templates; export const setTemplates = value => { templates = value }, getSettings = () => { if (!templates) throw Error("settings write path"); return { calendarTemplates: templates }; };',
    '../../../../../../script.js': 'export const saveSettingsDebounced = null;',
    '../../../../../extensions.js': 'export const getContext = () => ({});',
};
const stubUrl = key => 'data:text/javascript,' + encodeURIComponent(stubs[key]);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === dataUrl && Object.hasOwn(stubs, specifier)) return { url: stubUrl(specifier), shortCircuit: true };
    return nextResolve(specifier, context);
} });
const { DEFAULT_CAL, normalizeCalDesc, loadCalDesc, cloneCalDesc, validateCalendarDesc, loadCalendarTemplates,
    almValidMonthDay, calMonthCount, calMonthDays, validRealDate, monthDayFromDayKey } = await import(dataUrl).finally(() => hooks.deregister());
const { set } = await import(stubUrl('../../store.js'));
const { setTemplates } = await import(stubUrl('../../runtime/settings.js'));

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
    const expected = { chatId: 'A', source: 'default', gregorian: true, calendar: loadCalDesc(), anchor: { year: 2025, month: 2, day: 15, eraLabel: '城历' } };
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
    assert.deepEqual(result, { chatId: 'A', source: 'saved', gregorian: false, calendar: loadCalDesc(), anchor: { year: 3020, month: 1, day: 50, eraLabel: '王国历' } });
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
    assert.deepEqual(read('B'), { chatId: 'B', calendar: DEFAULT_CAL, source: 'default', gregorian: true, anchor: null });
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
    assert.deepEqual(read(), { chatId: 'A', calendar: loadCalDesc(), source: 'default', gregorian: true, anchor: null });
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

test('editing the default through calendar management retains display-only Gregorian changes and saves real custom rules', async () => {
    const { data, repository, read } = fixture();
    let draft = { ...cloneCalDesc(DEFAULT_CAL), displayStyle: 'classical', title: '王国历' };
    const tx = createAxisTransactionController({
        monthCount: calMonthCount, monthDays: calMonthDays,
        writeBatch(records) {
            const calendar = records.find(record => record.kind === 'caldesc').value;
            set(calendar);
            data['caldesc-user'] = calendar;
            return true;
        },
    });
    const manager = createCalendarManager({
        clone: cloneCalDesc, load: loadCalDesc, validate: validateCalendarDesc,
        readDraft: () => draft, commit: tx.commit,
    });
    bindStoryClock({ loadCalendar: loadCalDesc, validMonthDay: almValidMonthDay, validRealDate, monthDayFromKey: monthDayFromDayKey });
    const clockDay = raw => parseStoryClock(`<!-- SDC-start | date=${raw} | weekday=周一 | time=07:00 -->`).startMeta.date;
    try {
        manager.begin(); manager.startEditing();
        assert.equal((await manager.saveDraft()).ok, true);
        assert.equal(read().source, 'saved');
        assert.equal(read().gregorian, true);
        assert.equal(isGregorian(read().calendar), true);
        assert.equal(clockDay('王国历1900年2月29日'), null);
        assert.equal(clockDay('王国历2000年2月29日').year, 2000);
        assert.equal(clockDay('王国历12345年2月15日'), null);
        assert.equal(parseCalendar('StartDate: 12345-02-15', read().calendar).startDate, null);
        repository.set(2, 29, 'detected', { year: 1900 });
        assert.equal(read().anchor, null);
        repository.set(2, 29, 'detected', { year: 2000 });
        assert.equal(read().anchor.year, 2000);

        draft = { ...draft, months: [{ name: '始月', days: 50 }, { name: '霜月', days: 50 }] };
        manager.startEditing();
        assert.equal((await manager.saveDraft()).ok, true);
        assert.equal(data['caldesc-user'].kind, 'custom', 'the normal save path writes the effective rule');
        assert.equal(read().source, 'saved');
        assert.equal(read().gregorian, false);
        assert.deepEqual(clockDay('王国历12345年霜月50日'), { year: 12345, month: 2, day: 50, eraLabel: '王国历' });
        assert.equal(clockDay('王国历12345年霜月51日'), null);
        assert.equal(clockDay('王国历0000年霜月50日').year, 0);
        assert.deepEqual(parseJudgedDate('12345-02-15'), { year: 12345, month: 2, day: 15 });
        assert.deepEqual(parseCalendar('StartDate: 12345-02-50', read().calendar).startDate, { year: 12345, month: 2, day: 50 });
        assert.equal(parseCalendar('StartDate: 12345-02-51', read().calendar).startDate, null);
        repository.set(2, 50, 'detected', { year: 12345, eraLabel: '王国历' });
        assert.deepEqual(read().anchor, { year: 12345, month: 2, day: 50, eraLabel: '王国历' });
    } finally { manager.close(); }
});

test('legacy Gregorian flags on saved calendars and templates defer to the actual month table', () => {
    const legacy = { ...DEFAULT_CAL, title: '王国历', months: [{ name: '始月', days: 50 }, { name: '霜月', days: 50 }] };
    const { data, read } = fixture(legacy);
    data['date-anchor-user'] = { schemaVersion: 1, state: 'set', chatId: 'A', anchor: { year: 12345, month: 2, day: 50 } };
    const before = structuredClone(data);
    assert.deepEqual(read().anchor, { year: 12345, month: 2, day: 50 });
    assert.equal(read().gregorian, false);
    assert.deepEqual(data, before);
    const start = { year: 12345, month: 1, day: 50 };
    const next = { year: 12345, month: 2, day: 1 };
    assert.deepEqual(addCalendarDays(start, 1, legacy), next);
    assert.equal(daysBetweenCalendarDates(start, next, legacy), 1);
    setTemplates([{ ...legacy, id: 'cal-old', name: '旧模板' }]);
    try {
        const [template] = loadCalendarTemplates();
        assert.equal(template.id, 'cal-old');
        assert.equal(template.kind, 'custom');
        assert.deepEqual(parseCalendar('StartDate: 12345-01-50', template).startDate, start);
    } finally { setTemplates(null); }
});
