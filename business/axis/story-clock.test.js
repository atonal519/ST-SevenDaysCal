import test from 'node:test';
import assert from 'node:assert/strict';
import { bindStoryClock, parseStoryClock, parseJudgedDate, completeStoryClock, storyClockNarrativeBody } from './story-clock.js';
import { _cnToNumber, extractDayFromTime } from '../../utils/cn-date.js';
import { formatTravelDate } from '../../time-travel.js';
import { daysInMonth, ordinalOf } from '../calendar/date.js';

const gregorian = { kind: 'gregorian', months: [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map(days => ({ days })) };
const named = { kind: 'custom', months: [{ name: '始月', days: 30 }, { name: '霜月', days: 30 }] };
bindStoryClock({
    loadCalendar: () => gregorian, defaultCalendar: gregorian, cnToNumber: _cnToNumber,
    validMonthDay: ({ month, day }, calendar) => Number.isInteger(month) && Number.isInteger(day) && day >= 1 && day <= daysInMonth(calendar, month) ? { month, day } : null,
});
const marker = (date, edge = 'start', time = '06:00') => `<!-- SDC-${edge} | date=${date} | weekday=周一 | time=${time} -->`;

test('structured dates use one era and numeral grammar independent of label length', () => {
    for (const eraLabel of ['历', '太初历', '北域联盟共同纪元', '第三远征纪元', '第２远征纪元']) {
        for (const date of [`${eraLabel}三千四百一十二年四月初八`, `${eraLabel}３４１２年４月０８日`, `${eraLabel}叁仟肆佰壹拾贰年肆月初捌`, `${eraLabel}三四一二年四月八日`, `${eraLabel}3412年四月8日`, `${eraLabel}三千四百一十二年4月初八`]) {
            const clock = parseStoryClock(marker(date) + '正文' + marker(date, 'end'));
            assert.deepEqual(clock.startMeta.date, { month: 4, day: 8, year: 3412, eraLabel }, date);
            assert.equal(clock.startMeta.dateText, date);
            assert.equal(clock.startMeta.structured, true);
            assert.equal(completeStoryClock(clock), true);
        }
    }
    for (const date of ['太初历二〇二六年4月初八', '太初历二零二六年四月8日', '太初历贰零贰陆年肆月捌日', '太初历2〇二６年四月初八']) assert.deepEqual(parseStoryClock(marker(date)).startMeta.date, { month: 4, day: 8, year: 2026, eraLabel: '太初历' }, date);
});

test('formal month names win over numeric aliases and month lengths remain calendar-specific', () => {
    const calendar = { kind: 'custom', months: [{ name: '四月', days: 20 }, { name: '月影之月', days: 35 }] };
    assert.deepEqual(parseStoryClock(marker('太初历三千四百一十二年四月初八'), calendar).startMeta.date, { month: 1, day: 8, year: 3412, eraLabel: '太初历' });
    assert.deepEqual(parseStoryClock(marker('太初历3412年月影之月三十五日'), calendar).startMeta.date, { month: 2, day: 35, year: 3412, eraLabel: '太初历' });
    assert.equal(parseStoryClock(marker('太初历3412年雾月初八'), calendar).startMeta.date, null);
    assert.equal(parseStoryClock(marker('公历标记2025年2月29日'), { ...gregorian, title: '公历标记' }).startMeta.date, null);
    assert.equal(parseStoryClock(marker('纪元标记2025年2月29日'), { ...gregorian, era: '纪元标记' }).startMeta.date, null);
    assert.deepEqual(parseStoryClock(marker('743-11-30')).startMeta.date, { month: 11, day: 30, year: 743 });
    assert.equal(parseStoryClock(marker('10000-11-30')).startMeta.year, 10000);
    for (const date of ['太初历100000年4月8日', '太初历十千年4月8日', '太初历三千四百一十二年13月8日', '太初历三千四百一十二年4月31日']) assert.equal(parseStoryClock(marker(date)).startMeta.date, null, date);
});

test('five-digit custom years keep both clock boundaries and validate the configured month length', () => {
    const calendar = { kind: 'custom', era: '王国历', months: [{ name: '始月', days: 50 }, { name: '霜月', days: 50 }] };
    const stamp = '王国历12345年霜月15日';
    const clock = parseStoryClock(marker(stamp, 'start', '22:40') + '正文' + marker(stamp, 'end', '23:15'), calendar);
    const expected = { year: 12345, eraLabel: '王国历', month: 2, day: 15 };
    assert.deepEqual(clock.startMeta.date, expected);
    assert.deepEqual(clock.endMeta.date, expected);
    assert.equal(completeStoryClock(clock), true);
    assert.deepEqual(parseJudgedDate(stamp, calendar), expected);
    assert.deepEqual(parseJudgedDate('12345-02-50', calendar), { year: 12345, month: 2, day: 50 });
    assert.equal(parseStoryClock(marker('王国历100000年霜月15日'), calendar).startMeta.date, null);
    assert.equal(parseStoryClock(marker('王国历12345年霜月50日'), calendar).startMeta.day, 50);
    assert.equal(parseStoryClock(marker('王国历12345年霜月51日'), calendar).startMeta.date, null);
    assert.equal(parseStoryClock(marker('王国历12345年雾月15日'), calendar).startMeta.date, null);
    assert.deepEqual(parseStoryClock(marker('王国历12345年2月15日'), gregorian).startMeta.date, expected);
});

test('万位纪年统一用于时间戳、日期判断和旧正文日期，保留年月日边界', async () => {
    const { storyWeekdayRef } = await import('./story-clock.js');
    bindStoryClock({ dayOfYear: (month, day) => ordinalOf({ month, day }, gregorian) });
    const expected = { year: 31200, eraLabel: '重光', month: 3, day: 29 };
    for (const date of ['重光三万一千二百年三月二十九日', '重光參萬壹仟貳佰年叁月廿九日', '重光３１２００年３月２９日', '重光三一二〇〇年3月29日']) {
        const raw = '<!-- SDC-start | date=' + date + ' | weekday=周三 | time=11:35 -->正文'
            + '<!-- SDC-end | date=' + date + ' | weekday=周三 | time=17:25 -->';
        const clock = parseStoryClock(raw);
        assert.equal(completeStoryClock(clock), true, date);
        assert.deepEqual(clock.startMeta.date, expected);
        assert.deepEqual(clock.endMeta.date, expected);
        assert.equal(clock.endMeta.time, '17:25');
        assert.equal(storyWeekdayRef({ chat: [{ mes: raw }] }, gregorian)?.refWd, 3);
        assert.deepEqual(parseJudgedDate(date), expected);
    }
    assert.equal(extractDayFromTime('重光三万一千二百年三月二十九日 周三'), 'cn-31200-3-29');
    assert.deepEqual(parseJudgedDate('31200-03-29'), { year: 31200, month: 3, day: 29 });
    assert.equal(parseStoryClock(marker('新纪元兩萬零七年霜月初九'), named).startMeta.year, 20007);
    for (const [year, expectedYear] of [['一万', 10000], ['壹萬零壹拾', 10010], ['四万零三百零六', 40306], ['九万九千九百九十九', 99999]]) {
        assert.equal(parseStoryClock(marker('纪元' + year + '年12月31日')).startMeta.year, expectedYear);
    }
    for (const date of ['重光三万年2月29日', '重光十万年3月1日', '重光三万万年3月1日', '重光十千年3月1日']) {
        assert.equal(parseStoryClock(marker(date)).startMeta.date, null, date);
    }
});

test('旧正文日期与紧接的时辰分开，单位后的阿拉伯数字取完整尾数', () => {
    for (const [text, day] of [['初二三更', 2], ['初八三更', 8], ['初十9时', 10], ['十六12:00', 16]]) {
        assert.equal(extractDayFromTime('永熙二十六年冬月' + text), 'cn-26-11-' + day);
    }
    for (const year of ['二千零24', '2千24']) {
        const date = '天历' + year + '年3月29日';
        assert.equal(parseStoryClock(marker(date)).startMeta.year, 2024);
        assert.equal(extractDayFromTime(date), 'cn-2024-3-29');
    }
    for (const text of ['零万', '零十', '三万零百', '一万10000']) assert.equal(_cnToNumber(text), null, text);
    const compact = parseStoryClock('<!-- SDC-end 重光三万一千二百年三月二十九日 周三 17:25 -->');
    assert.equal(compact.endMeta.dateText, '重光三万一千二百年三月二十九日');
});

test('year zero uses the shared numeral grammar and preserves calendar and legacy era boundaries', () => {
    for (const year of ['0', '零', '〇', '０', '0000']) {
        const date = `天历${year}年2月28日`;
        const clock = parseStoryClock(marker(date) + '正文' + marker(date, 'end'));
        assert.deepEqual(clock.startMeta.date, { month: 2, day: 28, year: 0, eraLabel: '天历' }, date);
        assert.equal(completeStoryClock(clock), true, date);
    }
    for (const date of ['0000-02-28', '0-2-28', '零年2月28日']) {
        assert.deepEqual(parseStoryClock(marker(date)).startMeta.date, { month: 2, day: 28, year: 0 }, date);
    }
    const titled = { ...gregorian, title: '王国历' };
    assert.deepEqual(parseStoryClock(marker('王国历零年2月28日'), titled).startMeta.date, { month: 2, day: 28, year: 0, eraLabel: '王国历' });
    assert.deepEqual(parseStoryClock(marker('长纪元零年霜月30日'), named).startMeta.date, { month: 2, day: 30, year: 0, eraLabel: '长纪元' });
    for (const date of ['0000-02-28T09:00:00', '零年2月28日', '天历〇年2月28日', '【太初历】0年2月28日']) {
        const expected = { month: 2, day: 28, year: 0, ...(date.includes('天历') ? { eraLabel: '天历' } : date.includes('太初历') ? { eraLabel: '太初历' } : {}) };
        assert.deepEqual(parseStoryClock(`<!-- SDC-start ${date} 周六 09:00 -->`).startMeta.date, expected, date);
        assert.deepEqual(parseJudgedDate(date), expected, date);
    }
    assert.deepEqual(parseJudgedDate('王国历零年2月28日', titled), { month: 2, day: 28, year: 0, eraLabel: '王国历' });
    assert.equal(parseJudgedDate('太初历0年2月28日'), null, '旧长纪年仍要求登记或括号');
    for (const date of ['0000-02-30', '-0001-01-01', '100000-01-01']) assert.equal(parseStoryClock(marker(date)).startMeta.date, null, date);
});

test('legacy compact clocks share validated dates without broadening free text era recognition', () => {
    for (const date of ['2026-04-08', '2026-04-08T09:00:00', '4月8日', '4/8']) {
        const clock = parseStoryClock(`<!-- SDC-start ${date} 周六 09:00 -->`);
        assert.equal(clock.startMeta.month, 4, date);
        assert.equal(clock.startMeta.day, 8, date);
        assert.equal(clock.startMeta.weekdayText, '周六', date);
        assert.equal(clock.startMeta.time, date.includes('T') ? '9:00:00' : '9:00', date);
    }
    assert.deepEqual(parseJudgedDate('天历三千四百一十二年四月初八'), { month: 4, day: 8, year: 3412, eraLabel: '天历' });
    assert.deepEqual(parseJudgedDate('【太初历】三千四百一十二年四月初八'), { month: 4, day: 8, year: 3412, eraLabel: '太初历' });
    assert.equal(parseJudgedDate('太初历三千四百一十二年四月初八'), null, '旧自由文本仍需已登记或明确括号的长纪年');
    for (const date of ['太初历3412年 四月初八', '太初历10000年 四月初八', '100000年 四月初八', '天历100000年 四月初八']) {
        assert.equal(parseStoryClock(`<!-- SDC-start ${date} 周六 09:00 -->`).startMeta.date, null, date);
        assert.equal(parseJudgedDate(date), null, date);
    }
    assert.equal(parseJudgedDate('截至三年四月初八'), null);
    assert.equal(parseJudgedDate('2025年2月29日'), null);
    for (const date of ['2月30日', '2026-04-08坏尾巴', '他走到4月8日街口']) assert.equal(parseStoryClock(`<!-- SDC-start ${date} 周六 09:00 -->`).startMeta.date, null, date);
    assert.equal(parseStoryClock(marker('太初历三千四百一十二年雾月初八'), named).startMeta.date, null);
});

test('invalid structured dates retain display fields without becoming date anchors', () => {
    const clock = parseStoryClock(marker('太初历三千四百一十二年四月三十一日'));
    assert.equal(clock.startMeta.date, null);
    assert.equal(clock.startMeta.dateText, '太初历三千四百一十二年四月三十一日');
    assert.equal(clock.startMeta.weekdayText, '周一');
    assert.equal(clock.startMeta.time, '6:00');
    assert.equal(clock.startMeta.valid, false);
    assert.equal(clock.startMeta.complete, false);
    assert.equal(parseStoryClock(marker('太初历三千四百一十二年四月初八', 'start', '24:99')).startMeta.time, null);
    assert.equal(parseStoryClock(marker('太初历三千四百一十二年四月初八'), { resolved: false }).startMeta.date, null);
});

test('the reported Chinese era timestamp retains its date, weekday and time', () => {
    const clock = parseStoryClock('<!-- SDC-start | date=天历七百四十三年11月30日 | weekday=周一 | time=06:00 -->');
    assert.deepEqual(clock.startMeta.date, { month: 11, day: 30, year: 743, eraLabel: '天历' });
    assert.equal(clock.startMeta.weekdayIndex, 1);
    assert.equal(clock.startMeta.time, '6:00');
    assert.equal(clock.startMeta.complete, true);
    assert.equal(completeStoryClock(clock), false, 'a valid start alone does not become a complete pair');
});

test('hundreds and thousands keep connecting-zero tails in ordinary and financial numerals', () => {
    for (const [text, year] of [['七百零三', 703], ['一千零一', 1001], ['七千零四十三', 7043], ['七佰零三', 703], ['壹仟零壹', 1001], ['一千零三百零二', 1302], ['七百〇三', 703]]) {
        assert.equal(_cnToNumber(text), year, text);
        assert.deepEqual(parseStoryClock(marker(`天历${text}年11月30日`)).startMeta.date, { month: 11, day: 30, year, eraLabel: '天历' }, text);
    }
    for (const [text, value] of [['廿三', 23], ['卅一', 31], ['四十三', 43], ['743', 743], ['７４３', 743]]) assert.equal(_cnToNumber(text), value, text);
});

test('shared numeral recognition reaches configured labels, unconfigured eras and year-only dates', () => {
    for (const [date, calendar, year, eraLabel] of [
        ['王国历一千七百四十三年11月30日', { ...gregorian, title: '王国历' }, 1743, '王国历'],
        ['天历七百四十三年11月30日', { ...gregorian, era: '天历' }, 743, '天历'],
        ['宁和壹仟柒佰肆拾叁年11月30日', gregorian, 1743, '宁和'],
        ['一千七百四十三年11月30日', gregorian, 1743, null],
        ['七佰四十三年11月30日', gregorian, 743, null],
        ['天历743年11月30日', gregorian, 743, '天历'],
        ['743年11月30日', gregorian, 743, null],
    ]) {
        assert.deepEqual(parseStoryClock(marker(date), calendar).startMeta.date, { month: 11, day: 30, year, ...(eraLabel ? { eraLabel } : {}) }, date);
    }
});

test('Chinese years also work with allowlisted formal month names', () => {
    for (const [date, calendar, year] of [
        ['王国历一千零一年霜月30日', { ...named, title: '王国历' }, 1001],
        ['天历七百四十三年霜月30日', named, 743],
        ['天历七佰四十三年霜月30日', named, 743],
        ['天历743年霜月30日', named, 743],
    ]) assert.deepEqual(parseStoryClock(marker(date), calendar).startMeta.date, { month: 2, day: 30, year, eraLabel: calendar.title || '天历' }, date);
});

test('recognized Chinese years preserve date bounds and the complete-clock contract', () => {
    for (const date of ['十千年11月30日', '100000年11月30日', '天历十千年11月30日', '天历七百四十三年13月1日', '天历七百四十三年11月31日', '七百四十三年2月29日']) {
        assert.equal(parseStoryClock(marker(date)).startMeta.date, null, date);
    }
    assert.equal(parseStoryClock(marker('天历七百四十三年雾月1日'), named).startMeta.date, null);
    const start = marker('天历七百四十三年11月30日');
    const end = marker('天历七百四十三年11月30日', 'end');
    assert.equal(completeStoryClock(parseStoryClock(start + '正文' + end)), true);
    assert.equal(completeStoryClock(parseStoryClock(start + marker('天历七百四十三年11月30日', 'end', '25:00'))), false);
    assert.equal(completeStoryClock(parseStoryClock(start + start + end)), false);
});


test('草稿中的纯占位格式例不覆盖正文真实跨午夜时间戳，正文截取用同一真实对', () => {
    const template = '<draft>格式检查：<!-- SDC-start | date=… | weekday=周X | time=… -->示例正文<!-- SDC-end | date=… | weekday=周X | time=… --></draft>';
    const start = '<!-- SDC-start | date=2025-05-15 | weekday=周四 | time=23:56 -->';
    const end = '<!-- SDC-end | date=2025-05-16 | weekday=周五 | time=00:20 -->';
    const raw = '<content>' + template + start + '真正的正文' + end + '</content>';
    const clock = parseStoryClock(raw);
    assert.equal(completeStoryClock(clock), true);
    assert.equal(clock.duplicate, false);
    assert.equal(clock.startMeta.day, 15);
    assert.equal(clock.endMeta.day, 16);
    assert.equal(clock.endMeta.time, '0:20');
    assert.equal(storyClockNarrativeBody(raw), '真正的正文');
    for (const weekday of ['…', '...']) {
        const actualShape = raw.replaceAll('weekday=周X', `weekday=${weekday}`);
        assert.equal(completeStoryClock(parseStoryClock(actualShape)), true);
        assert.equal(storyClockNarrativeBody(actualShape), '真正的正文');
    }
    const asciiTemplate = template.replaceAll('…', '...').replaceAll('周X', '...');
    assert.equal(completeStoryClock(parseStoryClock(asciiTemplate + start + '正文' + end)), true);
    assert.equal(completeStoryClock(parseStoryClock(template.replaceAll('周X', '周四') + start + '正文' + end)), false);
    assert.equal(completeStoryClock(parseStoryClock(template)), false);
    assert.equal(completeStoryClock(parseStoryClock(template + start + start + '正文' + end)), false);
    const malformed = '<!-- SDC-start | date=2025-05-15 | weekday=周四 | time=未知 -->';
    assert.equal(completeStoryClock(parseStoryClock(malformed + start + '正文' + end)), false);
});

test('unknown weekday and conflicting fields preserve the usable date independently', () => {
    const pair = (ns, date, weekday, time) => `<!-- ${ns}-start | date=${date} | weekday=${weekday} | time=${time} -->正文<!-- ${ns}-end | date=${date} | weekday=${weekday} | time=${time} -->`;
    const unknown = parseStoryClock(pair('QQJ', '永熙二十六年11月16日', '未知', '07:45'));
    assert.equal(completeStoryClock(unknown), true);
    assert.equal(unknown.endMeta.weekdayIndex, null);
    const dual = parseStoryClock(pair('QQJ', '永熙二十六年11月16日', '未知', '07:45') + pair('SDC', '永熙二十六年冬月十六日', '周三', '辰时三刻'));
    assert.deepEqual(dual.endMeta.date, { month: 11, day: 16, year: 26, eraLabel: '永熙' });
    assert.equal(dual.endMeta.time, null);
    assert.equal(dual.endMeta.weekdayIndex, null);
    assert.equal(completeStoryClock(dual), false);
    const bad = parseStoryClock(pair('SDC', '11月16日', '周八', '99:99'));
    assert.deepEqual(bad.endMeta.date, { month: 11, day: 16 });
    assert.equal(bad.endMeta.time, null);
});

test('默认提示词合理补全时间并持续沿用，自定义与双插件注入仍沿既有协作', async () => {
    const { buildStoryClockPrompt, createStoryClockController, storyWeekdayRef } = await import('./story-clock.js');
    const prompt = buildStoryClockPrompt({});
    assert.match(prompt, /缺[少失][^\n]*合理补全[^\n]*年份/);
    assert.match(prompt, /年份[^\n]*星期/);
    assert.match(prompt, /(?:补全|确定)[^\n]*持续沿用/);
    assert.match(prompt, /365 天，二月 28 天/);
    assert.match(prompt, /已有星期按剧情经过顺推/);
    assert.doesNotMatch(prompt, /不补造年份或星期|没有可靠年份时不要补写年份|没有依据时写“未知”/);
    assert.equal(buildStoryClockPrompt({ storyClockPrompt: '  逐字自定义  ' }), '  逐字自定义  ');
    const calls = []; let peer = { active: false, custom: false }; let settings = {};
    const controller = createStoryClockController({ context: () => ({ setExtensionPrompt: (key, value) => calls.push([key, value]) }), pluginEnabled: () => true, enabled: () => true, settings: () => settings, peerState: () => peer });
    assert.equal(controller.refresh().inject, true);
    assert.equal(calls.at(-1)[1], prompt);
    peer = { active: true, custom: false }; assert.equal(controller.refresh().inject, true);
    peer.custom = true; assert.equal(controller.refresh().inject, false);
    settings = { storyClockPrompt: '双自定义保留' }; assert.equal(controller.refresh().inject, true); assert.equal(calls.at(-1)[1], '双自定义保留');
    const stamp = (weekday) => `<!-- QQJ-start | date=11月16日 | weekday=${weekday} | time=07:45 -->正文<!-- QQJ-end | date=11月16日 | weekday=${weekday} | time=07:45 -->`;
    bindStoryClock({ dayOfYear: (_m, d) => d });
    assert.equal(storyWeekdayRef({ chat: [{ mes: stamp('周三') }, { mes: stamp('未知') }] }, gregorian), null, '未知星期不得借历史同日补算');
});

test('duplicate date fields stay unknown while the healthy time survives', () => {
    const raw = '<!-- SDC-start | date=11月16日 | date=11月17日 | weekday=未知 | time=07:45 -->正文<!-- SDC-end | date=11月16日 | date=11月17日 | weekday=未知 | time=07:45 -->';
    const clock = parseStoryClock(raw);
    assert.equal(completeStoryClock(clock), false);
    assert.equal(clock.endMeta.date, null);
    assert.equal(clock.endMeta.time, '7:45');
});

test('weekday consumers need a date and weekday, independent of the clock field', async () => {
    const { storyWeekdayRef } = await import('./story-clock.js');
    const raw = '<!-- SDC-start | date=11月16日 | weekday=周三 | time=未知 -->正文<!-- SDC-end | date=11月16日 | weekday=周三 | time=未知 -->';
    bindStoryClock({ dayOfYear: (_m, d) => d });
    assert.equal(storyWeekdayRef({ chat: [{ mes: raw }] }, gregorian)?.refWd, 3);
});

test('重复或含杂文的星期字段不从原文重捞可靠星期', () => {
    for (const weekday of ['周三 | weekday=周四', '未知周三']) {
        const clock = parseStoryClock(`<!-- SDC-start | date=11月16日 | weekday=${weekday} | time=07:45 -->正文<!-- SDC-end | date=11月16日 | weekday=${weekday} | time=07:45 -->`);
        assert.equal(completeStoryClock(clock), false);
        assert.equal(clock.endMeta.weekdayIndex, null);
        assert.deepEqual(clock.endMeta.date, { month: 11, day: 16 });
    }
});

test('默认只要求本格式一套，不沿历史双套重复追加', async () => {
    const { buildStoryClockPrompt } = await import('./story-clock.js');
    assert.match(buildStoryClockPrompt({}), /一套.*start\/end/);
    assert.match(buildStoryClockPrompt({}), /历史.*QQJ.*myknots.*重复/);
});

test('equivalent dates converge while real date and weekday conflicts stay local', () => {
    const pair = (ns, date, weekday = '周三') => `<!-- ${ns}-start | date=${date} | weekday=${weekday} | time=07:45 -->正文<!-- ${ns}-end | date=${date} | weekday=${weekday} | time=07:45 -->`;
    const equal = parseStoryClock(pair('QQJ', '永熙二十六年11月16日') + pair('SDC', '永熙26年冬月十六日'));
    assert.equal(completeStoryClock(equal), true);
    const weekday = parseStoryClock(pair('QQJ', '11月16日', '周二') + pair('SDC', '11月16日', '周三'));
    assert.deepEqual(weekday.endMeta.date, { month: 11, day: 16 }); assert.equal(weekday.endMeta.time, '7:45'); assert.equal(weekday.endMeta.weekdayIndex, null);
    const date = parseStoryClock(pair('QQJ', '11月16日') + pair('SDC', '11月17日'));
    assert.equal(date.endMeta.date, null); assert.equal(date.endMeta.time, '7:45');
    assert.equal(completeStoryClock(date), false);
    const reverse = parseStoryClock(marker('11月16日', 'end') + marker('11月16日'));
    assert.equal(completeStoryClock(reverse), false);
});

test('an earlier orphan namespace does not hide a closed partial clock', () => {
    const raw = '<!-- SDC-start | date=2026-11-16 | weekday=周三 | time=07:45 --><!-- QQJ-start | date=2026-11-16 | weekday=周三 | time=未知 -->正文<!-- QQJ-end | date=2026-11-16 | weekday=周三 | time=未知 -->';
    const clock = parseStoryClock(raw);
    assert.equal(clock.namespace, 'QQJ');
    assert.equal(clock.ordered, true);
    assert.equal(completeStoryClock(clock), false);
    assert.deepEqual(clock.endMeta.date, { year: 2026, month: 11, day: 16 });
    assert.equal(clock.endMeta.weekdayIndex, 3);
});

test('同名数字月不退回按序号猜测，明示第几月可带年份', () => {
    const custom = { kind: 'custom', months: [{ name: '1月', days: 20 }, { name: '1月', days: 30 }] };
    for (const month of [1, 2]) {
        const date = { year: 2024, month, day: 15 };
        assert.deepEqual(parseJudgedDate(formatTravelDate(date, custom), custom), date);
    }
    const named = { kind: 'custom', months: [{ name: '霜月', days: 20 }, { name: '霜月', days: 30 }] };
    assert.deepEqual(parseJudgedDate('当前剧情日期：霜月25日', named), { month: 2, day: 25 });
    assert.equal(parseJudgedDate('1月15日', custom), null);
    assert.deepEqual(parseJudgedDate('1月25日', custom), { month: 2, day: 25 });
    assert.deepEqual(parseJudgedDate('2024年第2月15日', custom), { year: 2024, month: 2, day: 15 });
});
