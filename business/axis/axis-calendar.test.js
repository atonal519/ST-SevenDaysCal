import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createChatAnchorRepository } from '../../runtime/chat-date-anchor.js';
import { createPhoneCalendarApi, createAxisCalendarSource } from './phone.js';
import { createCalendarManager } from './manager.js';
import { createAxisTransactionController } from './transaction.js';
import { bindStoryClock, parseJudgedDate, parseStoryClock } from './story-clock.js';
import { addCalendarDays, isBuiltinCalendar } from '../calendar/date.js';
import { daysBetweenCalendarDates } from './full-ordinal.js';
import { forceStartDate, parseCalendar } from '../point/parse.js';

// 使用历法管理实际的读取和归一逻辑，只替换依赖宿主的入口。
const dataUrl = new URL('./data.js', import.meta.url).href;
const stubs = {
    '../../store.js': 'export let saved; export const set = v => { saved = v }, keyDesc = kind => kind, readStore = kind => kind === "caldesc" ? saved : null, writeStore = null, writeStoreConfirmed = null;',
    '../../runtime/settings.js': 'let templates; export const setTemplates = value => { templates = value }, getSettings = () => { if (!templates) throw Error("settings write path"); return { calendarTemplates: templates }; };',
    '../../../../../../script.js': 'export const saveSettingsDebounced = null;',
    '../../../../../extensions.js': 'export const chat = [], getContext = () => ({ chat });',
};
const stubUrl = key => 'data:text/javascript,' + encodeURIComponent(stubs[key]);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === dataUrl && Object.hasOwn(stubs, specifier)) return { url: stubUrl(specifier), shortCircuit: true };
    return nextResolve(specifier, context);
} });
const { DEFAULT_CAL, normalizeCalDesc, loadCalDesc, cloneCalDesc, validateCalendarDesc, loadCalendarTemplates,
    almDateFromChat, almValidMonthDay, calMonthCount, calMonthDays, monthDayFromDayKey, normalizeAlmItem, almDateLabel, almItemCoversDoy } = await import(dataUrl).finally(() => hooks.deregister());
const { set } = await import(stubUrl('../../store.js'));
const { setTemplates } = await import(stubUrl('../../runtime/settings.js'));

test('没有锚点的跨日旧聊天按楼末日期回读纪年和星期', async () => {
    const { chat } = await import(stubUrl('../../../../../extensions.js'));
    bindStoryClock({ validMonthDay: almValidMonthDay });
    chat.push({ mes: '<!-- SDC-start | date=重光三万一千二百年三月二十八日 | weekday=周二 | time=23:35 -->正文'
        + '<!-- SDC-end | date=重光三万一千二百年三月二十九日 | weekday=周三 | time=01:25 -->' });
    try {
        assert.deepEqual(almDateFromChat(false, DEFAULT_CAL), { year: 31200, eraLabel: '重光', month: 3, day: 29, wd: 3 });
    } finally { chat.pop(); }
});

function fixture(saved) {
    set(saved);
    const data = saved ? { 'caldesc-user': saved } : {};
    const ctx = { chatId: 'A', chatMetadata: { 'sp-store': { version: 1, data } }, characterId: 0, characters: [{ avatar: 'a.png' }] };
    const settings = {};
    const repository = createChatAnchorRepository({
        chatId: () => ctx.chatId,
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
    assert.equal(result.calendar.months[1].days, 28);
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
    bindStoryClock({ loadCalendar: loadCalDesc, validMonthDay: almValidMonthDay, monthDayFromKey: monthDayFromDayKey });
    const clockDay = raw => parseStoryClock(`<!-- SDC-start | date=${raw} | weekday=周一 | time=07:00 -->`).startMeta.date;
    try {
        manager.begin(); manager.startEditing();
        assert.equal((await manager.saveDraft()).ok, true);
        assert.equal(read().source, 'saved');
        assert.equal(isBuiltinCalendar(read().calendar), true);
        assert.equal(clockDay('王国历1900年2月29日'), null);
        assert.equal(clockDay('王国历2000年2月29日'), null);
        assert.equal(clockDay('王国历2000年2月28日').year, 2000);
        assert.equal(clockDay('王国历12345年2月15日').year, 12345);
        assert.equal(parseCalendar('StartDate: 12345-02-15', read().calendar).startDate.getFullYear(), 12345);
        repository.set(2, 29, 'detected', { year: 1900 });
        assert.equal(read().anchor, null);
        repository.set(2, 29, 'detected', { year: 2000 });
        assert.equal(read().anchor, null);
        draft = { ...draft, months: draft.months.map((month, i) => i === 1 ? { ...month, days: 29 } : month) };
        manager.startEditing();
        assert.equal((await manager.saveDraft()).ok, true);
        assert.equal(read().calendar.kind, 'custom');
        assert.equal(read().calendar.months[1].days, 29);
        assert.equal(clockDay('王国历2025年2月29日').year, 2025);

        draft = { ...draft, months: [{ name: '始月', days: 50 }, { name: '霜月', days: 50 }] };
        manager.startEditing();
        assert.equal((await manager.saveDraft()).ok, true);
        assert.equal(data['caldesc-user'].kind, 'custom', 'the normal save path writes the effective rule');
        assert.equal(read().source, 'saved');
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

test('point order skips the unused date in February and advances the story weekday', async () => {
    const { buildScheduleDateContext, scheduleDateAtOffset, scheduleWeekdayAtOffset } = await import('../point/date-context.js');
    const start = parseCalendar('StartDate: 2024-02-28', DEFAULT_CAL).startDate;
    const context = buildScheduleDateContext(DEFAULT_CAL, start, { refDoy: 59, refWd: 2 });
    assert.deepEqual(scheduleDateAtOffset(context, 1), { year: 2024, month: 3, day: 1 });
    assert.equal(scheduleWeekdayAtOffset(context, 1), 3);
    const yearEnd = buildScheduleDateContext(DEFAULT_CAL,{ year:2024,month:12,day:31 },{ refDoy:365,refWd:6 });
    assert.deepEqual(scheduleDateAtOffset(yearEnd, 1), { year:2025,month:1,day:1 });
    assert.equal(scheduleWeekdayAtOffset(yearEnd, 1), 0);
    const old = '<calendar_widget>\nStartDate: 2024-02-29\n</calendar_widget>';
    assert.equal(parseCalendar(old, DEFAULT_CAL).startDate, null);
    assert.match(forceStartDate(old,2,29,DEFAULT_CAL),/StartDate: 2024-02-29/u);
});

test('a saved February 29 annual item keeps its date without landing on February 28 or March 1', () => {
    const previous = { id:'old', name:'旧日纪念', type:'anniversary', month:2, day:29, days:2 };
    const item = normalizeAlmItem(previous,DEFAULT_CAL);
    assert.equal(item.day,29);
    assert.equal(almDateLabel(item,DEFAULT_CAL),'2月29日');
    assert.equal(almItemCoversDoy(item,59,DEFAULT_CAL),false);
    assert.equal(almItemCoversDoy(item,60,DEFAULT_CAL),false);
    assert.equal(previous.day,29);
});

test('legacy Gregorian flags on saved calendars and templates defer to the actual month table', () => {
    const oldBuiltin = { ...DEFAULT_CAL, months: DEFAULT_CAL.months.map((month, i) => i === 1 ? { ...month, days: 29 } : month) };
    const previous = fixture(oldBuiltin);
    assert.equal(previous.read().calendar.months[1].days, 28);
    assert.equal(previous.data['caldesc-user'].months[1].days, 29);
    const legacy = { ...DEFAULT_CAL, title: '王国历', months: [{ name: '始月', days: 50 }, { name: '霜月', days: 50 }] };
    const { data, read } = fixture(legacy);
    data['date-anchor-user'] = { schemaVersion: 1, state: 'set', chatId: 'A', anchor: { year: 12345, month: 2, day: 50 } };
    const before = structuredClone(data);
    assert.deepEqual(read().anchor, { year: 12345, month: 2, day: 50 });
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
