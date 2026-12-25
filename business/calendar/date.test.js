import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { addCalendarDays, calendarDate, dateFromOrdinal, daysInMonth, formatCalendarDate, ordinalOf, parseCalendarDate, validateCalendarDate, weekdayFor } from './date.js';
import { calendarDayOrdinal, daysBetweenCalendarDates } from '../axis/full-ordinal.js';

test('calendar date construction distinguishes explicit zero from unknown and invalid years', () => {
    for (const year of [0, '0', '0000', ' 0 ']) {
        const date = calendarDate(year, 1, 1);
        assert.equal(date.year, 0);
        assert.equal(validateCalendarDate(date), true);
    }
    for (const year of [null, undefined, '', ' ', '\t\n', false, true]) {
        const date = calendarDate(year, 1, 1);
        assert.equal(date.year, null, String(year));
        assert.equal(validateCalendarDate(date), true, String(year));
    }
    for (const year of ['unknown', NaN, {}, []]) {
        const date = calendarDate(year, 1, 1);
        assert.equal(Number.isNaN(date.year), true, String(year));
        assert.equal(validateCalendarDate(date), false, String(year));
    }
});

test('built-in year zero follows the fixed February and story weekday reference', () => {
    const lastDay = { year: 0, month: 2, day: 28 };
    assert.equal(validateCalendarDate(lastDay), true);
    assert.equal(daysInMonth(null, 2, 0), 28);
    assert.equal(weekdayFor({ year: 0, month: 1, day: 1 }), null);
    assert.equal(ordinalOf(lastDay), 59);
    assert.equal(weekdayFor(lastDay, null, { ordinal: 58, weekday: 2 }), 3);
    assert.deepEqual(dateFromOrdinal(59, null, 0), lastDay);
    assert.deepEqual(parseCalendarDate(formatCalendarDate(lastDay)), lastDay);
    assert.equal(calendarDayOrdinal({ year: 0, month: 1, day: 1 }, { kind: 'gregorian' }), 0);
    assert.equal(daysBetweenCalendarDates({ year: 0, month: 12, day: 31 }, { year: 1, month: 1, day: 1 }, { kind: 'gregorian' }), 1);
    assert.equal(validateCalendarDate({ year: 0, month: 2, day: 30 }), false);
    assert.equal(validateCalendarDate({ year: 1, month: 2, day: 29 }), false);
    assert.equal(validateCalendarDate({ year: -1, month: 1, day: 1 }), false);
});

test('calendar arithmetic crosses zero to one and stops at the nonnegative year boundary', () => {
    assert.deepEqual(addCalendarDays({ year: 0, month: 12, day: 31 }, 1), { year: 1, month: 1, day: 1 });
    assert.deepEqual(addCalendarDays({ year: 1, month: 1, day: 1 }, -1), { year: 0, month: 12, day: 31 });
    assert.deepEqual(addCalendarDays({ year: 0, month: 2, day: 28 }, 1), { year: 0, month: 3, day: 1 });
    assert.equal(addCalendarDays({ year: 0, month: 1, day: 1 }, -1), null);
    const custom = { kind: 'custom', months: [{ name: '始月', days: 30 }, { name: '末月', days: 20 }], epochYear: 0, epochWeekday: 2 };
    const last = { year: 0, month: 2, day: 20 };
    assert.deepEqual(addCalendarDays(last, 1, custom), { year: 1, month: 1, day: 1 });
    assert.equal(addCalendarDays({ year: 0, month: 1, day: 1 }, -1, custom), null);
    assert.equal(weekdayFor({ year: 0, month: 1, day: 1 }, custom), 2);
    assert.deepEqual(dateFromOrdinal(ordinalOf(last, custom), custom, 0), last);
});

test('axis day keys retain zero in numeric and Chinese keys through the real data module', async () => {
    const dataUrl = new URL('../axis/data.js', import.meta.url).href;
    const stubs = {
        '../../store.js': 'export const keyDesc = () => ""; export const readStore = () => null; export const writeStore = () => true; export const writeStoreConfirmed = async () => ({ ok: true });',
        '../../runtime/settings.js': 'export const getSettings = () => ({});',
        '../../../../../../script.js': 'export const saveSettingsDebounced = () => {};',
        '../../../../../extensions.js': 'export const getContext = () => ({});',
    };
    const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
        if (context.parentURL === dataUrl && Object.hasOwn(stubs, specifier)) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
        return nextResolve(specifier, context);
    } });
    try {
        const { monthDayFromDayKey } = await import(dataUrl);
        for (const key of ['0000-02-28', '0-2-28', 'cn-0-2-28']) assert.deepEqual(monthDayFromDayKey(key), { month: 2, day: 28, year: 0 }, key);
        assert.deepEqual(monthDayFromDayKey('2026-4-8'), { month: 4, day: 8, year: 2026 });
        assert.equal(monthDayFromDayKey('cn-0-2-30'), null);
    } finally { hooks.deregister(); }
});

test('月表已经足以推算已知年跨年日期，无需星期纪元', () => {
    const cal = { kind: 'custom', months: [{ name: '初', days: 30 }, { name: '末', days: 20 }] };
    assert.deepEqual(addCalendarDays({ year: 12345, month: 2, day: 20 }, 1, cal), { year: 12346, month: 1, day: 1 });
});

test('剧情年跨越万位时，内置平年的日期、星期和相隔天数一致', () => {
    for (const year of [9999, 31200, 99998]) {
        const end = { year, month: 12, day: 31 };
        const next = { year: year + 1, month: 1, day: 1 };
        assert.deepEqual(addCalendarDays(end, 1), next);
        assert.deepEqual(addCalendarDays(next, -1), end);
        assert.equal(daysBetweenCalendarDates(end, next), 1);
        assert.equal(weekdayFor(next, null, { epochYear: year, ordinal: 365, weekday: 3 }), 4);
        assert.deepEqual(parseCalendarDate(formatCalendarDate(next)), next);
    }
    assert.equal(addCalendarDays({ year: 99999, month: 12, day: 31 }, 1), null);
});
