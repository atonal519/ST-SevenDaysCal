import { daysBetweenCalendarDates } from '../axis/full-ordinal.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindStoryClock, parseStoryClock, parseJudgedDate } from '../axis/story-clock.js';
import { bindLedgerCapture, createLedgerCaptureController, ledgerFloorDateContext, ledgerHistoricalAiFloorRecords, ledgerSourceMap, planLedgerCapture } from './capture.js';
import { bindLedgerSchema, parseLedgerCaptureDetailed, parseLedgerJudge } from './schema.js';
import { createLedgerJudgeController } from './judge.js';
import { bindLedgerDate, fmtLedgerForJudge, ledgerDaysSince, ledgerDueInfo } from './date.js';
import { bindLedgerSelect, selectLedgerForInject } from './select.js';
import { createLedgerInjectionController } from './inject.js';
import { buildLedgerSources, reconcileLedgerEntries } from './reconcile.js';

const calendar = { kind: 'gregorian' };
const date = day => ({ month: 1, day, year: 2026 });
const ai = (body, day, year = 2026) => ({ name: 'Character', mes: day ? `<!-- SDC-start | date=${String(year).padStart(4, '0')}-01-${String(day).padStart(2, '0')} | weekday=周一 | time=08:00 -->${body}<!-- SDC-end | date=${String(year).padStart(4, '0')}-01-${String(day).padStart(2, '0')} | weekday=周一 | time=09:00 -->` : body, is_user: false, is_system: false });
const fixtureChat = () => [
    { is_user: true, mes: 'USER_ZERO' }, ai('EARLIER_BODY', 1),
    { ...ai('HIDDEN_OLD_BODY', 1), is_system: true, is_hidden: true },
    { is_system: true, mes: 'HOST_HELP', extra: { type: 'help' } },
    { is_user: true, mes: 'USER_FOUR' }, ai('CONFIRMED_BODY', 2),
    { is_user: true, mes: 'USER_AFTER_CUTOFF' }, ai('LATEST_UNCONFIRMED_BODY', 8),
];

function setup(chat = fixtureChat(), sourceToken = 'F5E') {
    const ctx = { chatId: 'ledger-fixture', characterId: 0, name1: 'User', name2: 'Character', characters: [{ avatar: 'fixture.png' }], chat };
    const requests = [], writes = [], toasts = [], entries = [];
    let onRequest = () => {};
    let reconcile = async () => ({ summary: { changed: false } });
    let confirm = async () => true;
    bindStoryClock({ loadCalendar: () => calendar, defaultCalendar: calendar, validMonthDay: value => value?.month >= 1 && value.month <= 12 && value.day >= 1 && value.day <= 31 ? value : null, validRealDate: () => true });
    bindLedgerSchema({ parseJudgedDate });
    bindLedgerCapture({ context: () => ctx, parseClock: parseStoryClock, parseDate: parseJudgedDate, calendarForFloor: () => calendar, stripTags: value => value.replace(/<!--\s*SDC-(?:start|end)[\s\S]*?-->/g, ''), settings: () => ({ ledgerHistoryScope: 'all' }), systemTypes: { HELP: 'help' } });
    bindLedgerDate({ today: () => date(8), floor: () => ledgerFloorDateContext().floor, daysUntil: (month, day, anchor) => (month - anchor.month) * 31 + day - anchor.day, daysUntilFull: (from, to) => (to.month - from.month) * 31 + to.day - from.day, listEntries: () => [] });
    bindLedgerSelect({ ledgerDaysSince, ledgerDueInfo });
    const state = { initialized: true, checkpoint: null, ledgerRevision: 'fixture-revision' };
    const entry = { id: 'L1', 事由: '左手伤口', 类型: '持续状态', 现状: '仍在流血。', 标签: ['伤口'], 起始锚: { 楼层: 1, 历日期: date(1) } };
    const settings = { ledgerCaptureEnabled: true, ledgerHistoryScope: 'all', notifyMode: 'off' };
    const common = { context: () => ctx, charKey: () => 'fixture-character', target: () => null, config: () => ({ url: 'offline', key: 'offline' }), calendar: () => calendar, validDate: value => value?.month && value?.day ? value : null, today: () => date(8), settings: () => settings, toast: value => toasts.push(value), appendTravel: value => value, confirm: () => confirm() };
    const capture = createLedgerCaptureController({ ...common, captureState: () => state, parseCaptureDetailed: parseLedgerCaptureDetailed, listEntries: () => entries, callApi: async (...args) => { requests.push(args); onRequest(); return `左手伤口｜持续状态｜Character｜伤口｜伤口仍在流血。｜｜｜${sourceToken}`; }, applyAtomic: async plan => { writes.push(plan); return { ok: true, commitState: 'local-applied', added: plan.additions, patched: plan.patches }; } });
    const judge = createLedgerJudgeController({ ...common, floorContext: ledgerFloorDateContext, listJudgeable: () => [entry], fmtLedger: fmtLedgerForJudge, getEntry: () => entry, reconcile: () => reconcile(), callApi: async (...args) => { requests.push(args); onRequest(); return 'L1｜伤口已止血。｜维持｜'; }, parseJudge: parseLedgerJudge, applyAtomic: async changes => { writes.push(changes); return { ok: true, commitState: 'local-applied' }; } });
    return { ctx, requests, writes, toasts, state, entry, entries, capture, judge, settings, onRequest: fn => { onRequest = fn; }, onReconcile: fn => { reconcile = fn; }, onConfirm: fn => { confirm = fn; } };
}

for (const kind of ['capture', 'judge']) {
    test(`closing the ledger switch during ${kind} preparation blocks model dispatch`, async () => {
        const fixture = kind === 'capture' ? setup(Array.from({ length: 8 }, (_, index) => ai(`AI ${index}`, 2))) : setup();
        if (kind === 'capture') {
            fixture.state.initialized = false;
            fixture.onConfirm(async () => { fixture.settings.ledgerCaptureEnabled = false; return true; });
        } else {
            fixture.onReconcile(async () => { fixture.settings.ledgerCaptureEnabled = false; return { summary: { changed: false } }; });
        }
        const step = fixture[kind];
        const outcome = await step.run(true);
        assert.equal(fixture.settings.ledgerCaptureEnabled, false);
        assert.equal(fixture.requests.length, 0);
        assert.deepEqual(fixture.writes, []);
        assert.equal(outcome.reason, 'ledger-disabled');
        assert.deepEqual(fixture.toasts, ['请先开启刻度功能']);
        assert.equal(step.isBusy, false);
    });
}

test('ledger injection clears and restores when its feature switch changes', () => {
    const h = setup();
    h.settings.ledgerInject = true;
    const prompts = [];
    let reads = 0;
    h.ctx.setExtensionPrompt = (key, value) => prompts.push([key, value]);
    const injection = createLedgerInjectionController({
        context: () => h.ctx, enabled: () => true, settings: () => h.settings,
        entries: () => { reads++; return [h.entry]; }, select: entries => entries,
    });
    injection.refresh();
    assert.match(prompts.at(-1)[1], /左手伤口/);
    h.settings.ledgerCaptureEnabled = false;
    injection.refresh();
    assert.deepEqual(prompts.at(-1), ['sp_ledger_remind', '']);
    assert.equal(reads, 1);
    assert.deepEqual(injection.echo, []);
    h.settings.ledgerCaptureEnabled = true;
    injection.refresh();
    assert.match(prompts.at(-1)[1], /左手伤口/);
    h.settings.ledgerInject = false;
    injection.refresh();
    assert.deepEqual(prompts.at(-1), ['sp_ledger_remind', '']);
});

test('persistent capture bounds recent source tokens, request context and saved anchors to the previous eligible AI', async () => {
    const h = setup();
    const result = await h.capture.run(false);
    assert.equal(result.status, 'updated');
    assert.deepEqual(h.requests[0][7].ledgerSourceFloors.map(record => record.floor), [1, 5]);
    assert.equal(h.requests[0][0].chat.length, 6);
    assert.deepEqual(h.writes[0].additions[0].起始锚.历日期, date(2));
    assert.deepEqual(h.writes[0].additions[0].现状锚, { 楼层: 5, 历日期: date(2) });
    assert.deepEqual(ledgerHistoricalAiFloorRecords().map(record => record.floor), [1, 2, 5, 7], 'real historical sources remain available for integrity reconciliation');
});

test('judge uses the previous AI date and history, unaffected by reroll of only the latest AI', async () => {
    const h = setup();
    await h.judge.run(false);
    assert.equal(h.requests[0][0].chat.length, 6);
    assert.match(h.requests[0][1], /距登记 1 天/);
    assert.deepEqual(h.writes[0][0].patch.现状锚, { 楼层: 5, 历日期: date(2) });
    h.ctx.chat[7] = ai('REROLLED_LATEST_BODY', 20);
    await h.judge.run(false);
    assert.equal(h.requests[1][1], h.requests[0][1]);
    assert.deepEqual(h.writes[1][0].patch.现状锚, h.writes[0][0].patch.现状锚);
    h.ctx.chat.push(ai('NEXT_AI_BODY', 21));
    await h.judge.run(false);
    assert.deepEqual(h.writes[2][0].patch.现状锚, { 楼层: 7, 历日期: date(20) });
});

test('one eligible AI is normal waiting with zero capture or judge requests', async () => {
    const h = setup([ai('FIRST_AI_BODY', 8)]);
    for (const controller of [h.capture, h.judge]) {
        const result = await controller.run(true);
        assert.equal(result.status, 'skipped');
    }
    assert.equal(h.requests.length, 0);
    assert.equal(h.writes.length, 0);
});

test('刻度标注和更新采用前一楼的中文万位纪年，保留纪年并排除最新楼', async () => {
    const stamp = '重光三万一千二百年三月二十九日';
    const confirmed = { mes: '<!-- SDC-start | date=' + stamp + ' | weekday=周三 | time=11:35 -->'
        + '已登记<!-- SDC-end | date=' + stamp + ' | weekday=周三 | time=17:25 -->' };
    const h = setup([confirmed, { is_user: true, mes: '继续' }, ai('最新楼', 1, 31201)], 'F0E');
    const date = { month: 3, day: 29, year: 31200, eraLabel: '重光' };
    assert.deepEqual(ledgerFloorDateContext(), { floor: 0, date });
    h.entry.起始锚 = { 楼层: 0, 历日期: date };
    assert.equal((await h.capture.run(true)).status, 'updated');
    assert.deepEqual(h.writes[0].additions[0].起始锚.历日期, date);
    assert.equal((await h.judge.run(true)).status, 'updated');
    assert.deepEqual(h.writes[1][0].patch.现状锚, { 楼层: 0, 历日期: date });
    assert.deepEqual(h.requests.map(args => args[0].chat.length), [1, 1]);
});

test('year-zero source on floor zero supports capture and updates from the previous AI', async () => {
    const zeroDate = day => ({ month: 1, day, year: 0 });
    const h = setup([ai('ZERO_YEAR_CONFIRMED', 2, 0), { is_user: true, mes: 'NEXT_USER' }, ai('LATEST_EXCLUDED', 1, 1)], 'F0E');
    h.entry.起始锚 = { 楼层: 0, 历日期: zeroDate(1) };
    assert.deepEqual(ledgerFloorDateContext(), { floor: 0, date: zeroDate(2) });
    assert.equal((await h.capture.run(false)).status, 'updated');
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.requests[0][7].ledgerSourceFloors.map(record => record.floor), [0]);
    assert.equal(h.requests[0][0].chat.length, 1);
    assert.deepEqual(h.writes[0].additions[0].起始锚.历日期, zeroDate(2));
    assert.deepEqual(h.writes[0].additions[0].现状锚, { 楼层: 0, 历日期: zeroDate(2) });
    assert.equal((await h.judge.run(false)).status, 'updated');
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1][0].chat.length, 1);
    assert.deepEqual(h.writes[1][0].patch.现状锚, { 楼层: 0, 历日期: zeroDate(2) });
});

test('saved provenance progress beyond the current cutoff waits without rewriting its original anchors', async () => {
    const h = setup();
    h.state.checkpoint = { version: 1, stage: 'provenance', captureFloor: 7, captureDate: date(8), candidates: [{ _candidateId: 'C1', 事由: '旧已保存候选' }] };
    const before = structuredClone(h.state);
    const result = await h.capture.run(true);
    assert.equal(result.status, 'skipped');
    assert.equal(h.requests.length, 0);
    assert.deepEqual(h.state, before);
});

test('rerolling only the excluded latest AI does not invalidate the actual captured source calculation', async () => {
    for (const kind of ['capture', 'judge']) {
        const h = setup();
        h.onRequest(() => { h.ctx.chat[7] = ai('REROLLED_LATEST_BODY', 20); });
        assert.equal((await h[kind].run(false)).status, 'updated');
        assert.equal(h.writes.length, 1);
    }
});

test('undated cutoff uses only an earlier reliable clock and never the latest global date', async () => {
    const h = setup();
    h.ctx.chat[5] = ai('CONFIRMED_WITHOUT_CLOCK');
    await h.judge.run(false);
    assert.deepEqual(h.writes[0][0].patch.现状锚, { 楼层: 5, 历日期: date(1) });
    h.ctx.chat[1] = ai('EARLIER_WITHOUT_CLOCK');
    h.ctx.chat[2] = { ...ai('HIDDEN_WITHOUT_CLOCK'), is_system: true, is_hidden: true };
    h.requests.length = 0; h.writes.length = 0;
    const result = await h.judge.run(false);
    assert.equal(result.status, 'skipped');
    assert.equal(h.requests.length, 0);
});

test('explicit user travel date retains priority over the cutoff date', async () => {
    const h = setup();
    await h.judge.run(true, { targetDate: date(4) });
    assert.deepEqual(h.writes[0][0].patch.现状锚, { 楼层: 5, 历日期: date(4) });
});

test('a legitimate stored latest-floor entry stays intact until the cutoff reaches both of its anchors', async () => {
    const h = setup();
    const sources = buildLedgerSources(ledgerHistoricalAiFloorRecords());
    const latest = sources.find(source => source.token === 'F7E');
    h.entry.起始锚 = { 楼层: 7, 历日期: date(8), 来源指纹: latest.fingerprint };
    h.entry.现状锚 = { 楼层: 7, 历日期: date(8) };
    h.entry.标签 = ['CONFIRMED_BODY'];
    h.entry.到期锚 = { 历日期: date(9) };
    h.entries.push(h.entry);
    const before = structuredClone(h.entry);
    assert.deepEqual(reconcileLedgerEntries([h.entry], sources, h.ctx.chat.length).entries, [before]);
    assert.equal((await h.judge.run(true)).status, 'skipped');
    assert.equal(h.requests.length, 0);
    assert.equal(ledgerDaysSince(h.entry, date(2)), null);
    assert.equal(ledgerDueInfo(h.entry, date(2)), null);
    assert.doesNotMatch(fmtLedgerForJudge(h.entry, date(2)), /距登记|今天登记|还有 \d+ 天到期/);
    await h.capture.run(false);
    assert.equal(h.writes[0].additions.length, 0, 'excluded old entries remain in duplicate detection');
    assert.equal(h.writes[0].patches.length, 0, 'older capture does not overwrite a later stored state');
    const prompts = [];
    h.ctx.setExtensionPrompt = (_key, text) => prompts.push(text);
    const injection = createLedgerInjectionController({ context: () => h.ctx, floorContext: ledgerFloorDateContext, enabled: () => true, settings: () => ({ ledgerCaptureEnabled: true, ledgerInject: true }), entries: () => [h.entry], select: selectLedgerForInject, daysSince: ledgerDaysSince, dueInfo: ledgerDueInfo, narrative: message => !message.is_user && !message.is_system });
    injection.refresh();
    assert.equal(prompts.at(-1), '');
    assert.deepEqual(h.entry, before);
    h.ctx.chat.push(ai('NEXT_AI', 9));
    assert.equal((await h.judge.run(false)).status, 'updated');
    assert.equal(ledgerDaysSince(h.entry, date(8)), 0);
});

test('ledger injection and salience share the confirmed scene and explicit date', () => {
    const h = setup();
    const entry = { ...h.entry, 事由: '归还借书', 类型: '约定待办', 标签: ['LATEST_UNCONFIRMED_BODY'], 到期锚: { 历日期: date(10) } };
    const prompts = [];
    h.ctx.setExtensionPrompt = (_key, value) => prompts.push(value);
    const injection = createLedgerInjectionController({ context: () => h.ctx, floorContext: ledgerFloorDateContext, enabled: () => true, settings: () => ({ ledgerCaptureEnabled: true, ledgerInject: true }), entries: () => [entry], select: selectLedgerForInject, today: () => date(8), daysSince: ledgerDaysSince, dueInfo: ledgerDueInfo, narrative: message => !message.is_user && !message.is_system, stripTags: value => value });
    injection.refresh();
    assert.equal(prompts.at(-1), '', 'eight days before due is not injected via latest scene or axis date');
    entry.到期锚.历日期 = date(3);
    injection.refresh();
    assert.match(prompts.at(-1), /还有 1 天到期/);
});

test('a nine-field update naming an existing out-of-cutoff ID is not converted into a renamed new event', () => {
    const h = setup();
    h.entry.起始锚 = { 楼层: 7, 历日期: date(8) };
    h.entry.现状锚 = { 楼层: 7, 历日期: date(8) };
    const parsed = parseLedgerCaptureDetailed('L1｜左手包扎后的恢复状态｜持续状态｜Character｜伤口｜伤口仍然疼痛。｜｜｜F5E');
    assert.equal(parsed.records[0]._targetId, 'L1');
    const plan = planLedgerCapture({ entries: [h.entry], candidates: parsed.records, sourceMap: ledgerSourceMap(buildLedgerSources(ledgerHistoricalAiFloorRecords())), captureFloor: 5, captureDate: date(2) });
    assert.equal(plan.additions.length, 0);
    assert.equal(plan.patches.length, 0);
});

test('旧日期无法计算时，刻度周期保留锚点且不生成倒计时', () => {
    const old = { year:2024, month:2, day:29 };
    const now = { year:2024, month:3, day:1 };
    const entry = {id:'old',类型:'周期',事由:'旧事',起始锚:{历日期:old},到期锚:{历日期:old}};
    bindLedgerDate({daysUntil:()=>null, daysUntilFull: daysBetweenCalendarDates});
    assert.equal(ledgerDaysSince(entry,now),null);
    assert.equal(ledgerDueInfo(entry,now),null);
    assert.doesNotMatch(fmtLedgerForJudge(entry,now),/Infinity|今天到期|已过期|还有/u);
    assert.deepEqual(entry.到期锚.历日期,old);
});

test('同名独立事项可新增，只有真实目标 ID 更新已有事项', () => {
    const old = { id: 'L1', 事由: '伤口', 类型: '持续状态', 牵扯: ['甲'], 起始锚: { 楼层: 1, 历日期: date(1) } };
    const other = { ...old, id: undefined, 牵扯: ['乙'], _sourceToken: 'F1S' };
    const sourceMap = new Map([['F1S', { date: date(1), signature: '伤口', floor: 1 }]]);
    const capture = (item, status) => planLedgerCapture({ entries: [{ ...old, 状态: status }], candidates: [item], sourceMap, captureFloor: 2 });
    for (const status of ['活跃', '已了结']) {
        assert.equal(capture(other, status).additions.length, 1);
        assert.equal(capture(other, status).patches.length, 0);
    }
    assert.equal(capture({ ...other, _targetId: 'L1' }).patches[0].id, 'L1');
    assert.deepEqual(capture({ ...other, _targetId: 'L999' }), { additions: [], patches: [] });
});

test('跨年计算沿固定月表，倒叙不冒充已经过一年；同源日期更正同步纪年', () => {
    bindLedgerDate({ daysUntilFull: daysBetweenCalendarDates, floor: () => Infinity });
    const start = { year: 2024, month: 1, day: 1 };
    const entry = { id: 'L1', 类型: '周期', 起始锚: { 历日期: start, 楼层: 1, 来源指纹: 'same' }, 到期锚: { 历日期: start } };
    const next = { ...start, year: 2025 };
    assert.equal(ledgerDaysSince(entry, next), 365);
    assert.equal(ledgerDaysSince(entry, { year: 2023, month: 12, day: 31 }), null);
    assert.deepEqual(ledgerDueInfo(entry, next), { 天数: 365, 过期: true });
    const checked = reconcileLedgerEntries([entry], [{ fingerprint: 'same', floor: 1, date: next }], 3);
    assert.equal(checked.entries[0].起始锚.历日期.year, 2025);
    assert.equal(checked.summary.changed, true);
});

test('长历史先写入设定，未溯源完的事项保留进度且仅刷新一次', async () => {
    const h = setup(Array.from({ length: 9 }, (_, i) => ai('正文' + i, i + 1)));
    const state = { initialized: false, checkpoint: null, ledgerRevision: 'r' };
    let calls = 0, refresh = 0, inline = 0;
    const capture = createLedgerCaptureController({
        context: () => h.ctx, config: () => ({ url: 'fixture', key: 'fixture' }),
        charKey: () => 'fixture', target: () => null, captureState: () => state,
        settings: () => h.settings, confirm: async () => true, listEntries: () => [],
        parseCaptureDetailed: parseLedgerCaptureDetailed,
        callApi: async () => ++calls === 1 ? '旧伤｜持续状态｜甲｜旧伤｜仍在休养。｜｜｜SET\n约定｜约定待办｜甲｜约定｜周日还书。｜｜｜F1E' : '无',
        applyAtomic: async plan => {
            state.checkpoint = plan.metaPatch.checkpoint;
            return { added: plan.additions, patched: plan.patches, commitState: 'local-applied' };
        },
        refresh: () => { refresh++; }, refreshInline: () => { inline++; },
    });
    const result = await capture.run(true);
    assert.equal(result.status, 'needs-confirmation');
    assert.equal(result.added, 1);
    assert.equal(state.checkpoint.candidates.length, 1);
    assert.deepEqual([calls, refresh, inline], [3, 1, 1]);
});
