import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { validateLinesResponse, parseLineCard, parseLines, parseLineRow, serializeLines, normalizeLineStage, isTerminalLineStage } from './schema.js';
import { buildLinesPrompt, LINE_NEXT_RELEASE_CONTRACT } from './prompt.js';
import { createLinesGenerationController } from './controller.js';
import { createLinesFeature } from './feature.js';
import { createLinesRuntime } from './runtime.js';
import { createTaskOwnerManager } from '../../runtime/task-owner.js';
import { createLinesLifecycle } from './lifecycle.js';
import { createLinesInjectionController, LINES_INJECT_KEY } from './injection.js';
import { createSwipeLinesStore } from './swipe-store.js';
import { createLinesActions } from './actions.js';
import { mergePinned, editLineDescription, editLineFields } from './mutations.js';
import { activeLines, buildLinesInjection } from './strategy.js';
import { adultModeForCharacter, allocateAdultPools, adultPromptGuidance, drawAdultSelections } from './adult.js';
import { drawTickets } from './vectors/draw.js';
import { serializeVectorCue } from './vectors/codec.js';
import { commitLineWidget } from './widget.js';

test('line combined edit updates Desc and Next in one raw mutation', () => {
    const raw = '<storylines_widget>\nLine: A|推进|执行|1|今天|world|false|false\nDesc: 旧描述\nNext: 旧下一步\n</storylines_widget>';
    const result = editLineFields(raw, 0, { desc: ' 新描述 ', next: ' 新下一步 ' });
    assert.equal(result.ok, true); assert.match(result.raw, /Desc: 新描述\nNext: 新下一步/);
    assert.match(result.raw, /Line: A\|延展\|今天\|world\|false\|false/);
});

test('明确旧阶段“已了结”归一为收束', () => {
    assert.equal(normalizeLineStage('已了结'), '收束');
});
test('stage aliases require full matches and uncertain wording stays nonterminal across storage round trips', () => {
    for (const stage of ['起线', '延展', '成形', '收束', '淡出']) assert.equal(normalizeLineStage(stage), stage);
    for (const stage of ['completed', '已完成', '结束', '已结束', '解决', '已解决', '已了结']) {
        assert.equal(normalizeLineStage(stage), '收束', stage);
        assert.equal(isTerminalLineStage(stage), true, stage);
    }
    for (const stage of ['未完成', '尚未结束', '尚未解决', '完成中', '接近完成', '未收束', '即将淡出', '已爆发', '爆发', '发生', 'unknown', 'constructor', 'toString', '__proto__']) {
        assert.equal(normalizeLineStage(stage), '延展', stage);
        assert.equal(isTerminalLineStage(stage), false, stage);
        const source = `<storylines_widget>\nLine: 阶段测试|${stage}|今天|world|false|false\nDesc: 状态\nNext: 下一步\n</storylines_widget>`;
        const parsed = parseLines(source)[0];
        assert.equal(parsed.stage, '延展', stage);
        const roundTrip = parseLines(serializeLines([parsed]))[0];
        assert.equal(roundTrip.stage, '延展', stage);
        assert.equal(isTerminalLineStage(roundTrip.stage), false, stage);
    }
    assert.equal(normalizeLineStage('已完成的流程'), '延展');
    assert.equal(normalizeLineStage('IN PROGRESS'), '延展');
    assert.equal(normalizeLineStage(' COMPLETED '), '收束');
});
test('line edit keeps Next inside the selected Line block and handles empty fields', () => {
    const raw = '<storylines_widget>\nLine: A|推进|执行|1|今天|world|false|false\nDesc:\nNext:\nLine: B|推进|执行|1|今天|world|false|false\nDesc: B desc\nNext: B next\n</storylines_widget>';
    const filled = editLineFields(raw, 0, { desc: 'A desc', next: 'A next' });
    assert.equal(filled.ok, true);
    assert.match(filled.raw, /Desc: A desc\nNext: A next\nLine: B/);
    assert.match(filled.raw, /Desc: B desc\nNext: B next/);
    const cleared = editLineFields(filled.raw, 0, { desc: '', next: '' });
    assert.equal(cleared.ok, true);
    assert.doesNotMatch(cleared.raw, /Desc: A desc|Next: A next/);
    assert.match(cleared.raw, /Desc: B desc\nNext: B next/);
});
import { bindVectorTickets } from './vectors/bind.js';
import { AUTO_LINE_SEED_CAPACITY } from './capacity.js';
import { auditLineEvolution } from './evolution.js';
import { buildLineInjectText, inlineState } from './inline.js';
import { normalizeKnownFieldWrappers } from '../utils/record-wrappers.js';

const raw = '<storylines_widget>\nLine: 主线|推进|起线|今天|player|false|false\nDesc: 当前状态\nNext: 下一步信号\n</storylines_widget>';
function responseWithCount(count) { return `<storylines_widget>\n${Array.from({ length: count }, (_, index) => `Line: 线${index + 1}|推进|起线|今天|world|false|false\nTicket: TICKET-${index + 1}\nDesc: 状态${index + 1}\nNext: 下一步${index + 1}`).join('\n')}\n</storylines_widget>`; }
const freshRaw = '<storylines_widget>\nLine: 主线|推进|起线|今天|player|false|false\nTicket: TICKET-1\nDesc: 当前状态\nNext: 下一步信号\n</storylines_widget>';
test('line runtime contributes one balanced FAB busy claim across handoff, abort, and reset', () => {
    let fabClaims = 0;
    const changes = [];
    const runtime = createLinesRuntime({ onBusyChange: busy => { changes.push(busy); fabClaims = Math.max(0, fabClaims + (busy ? 1 : -1)); } });
    const externalApiClaim = () => { fabClaims++; };
    const externalApiRelease = () => { fabClaims = Math.max(0, fabClaims - 1); };
    const preflight = new AbortController(); const generation = new AbortController();
    externalApiClaim();
    runtime.start(preflight, 'preflight');
    runtime.start(generation, 'generation');
    runtime.start(generation, 'validation');
    assert.equal(fabClaims, 2, 'preflight-to-generation and phase changes keep one line claim beside an API claim');
    assert.equal(runtime.finish(preflight), false, 'stale preflight finish cannot release the current generation claim');
    assert.equal(fabClaims, 2);
    assert.equal(runtime.finish(generation), true);
    assert.equal(fabClaims, 1, 'line completion leaves the API owner claim intact');
    externalApiRelease();
    runtime.start(new AbortController(), 'abort');
    runtime.abort();
    assert.equal(fabClaims, 0);
    runtime.start(new AbortController(), 'reset');
    runtime.reset();
    assert.equal(fabClaims, 0, 'reset after a released task cannot underflow the shared count');
    assert.deepEqual(changes, [true, false, true, false, true, false], 'only busy state edges notify the shared FAB count');
});
test('line description edit only changes Desc and normalizes whitespace while preserving identity fields', () => {
    const source = serializeLines([{ name: '线', type: '冲突', stage: '延展', when: '今天', agency: 'player', stall: true, pin: true, adult: true, cue: 'bad', desc: '旧', next: '下一步' }]);
    const result = editLineDescription(source, 0, ' 新的\n  描述 '); assert.equal(result.ok, true); const line = parseLines(result.raw)[0];
    assert.equal(line.desc, '新的 描述'); assert.equal(line.name, '线'); assert.equal(Object.hasOwn(line, 'type'), false); assert.equal(line.stage, '延展'); assert.equal(line.stall, true); assert.equal(line.pin, true); assert.equal(line.adult, true); assert.equal(line.next, '下一步');
});
test('release schema accepts complete output and preserves uncapped narrative', () => {
    const result = validateLinesResponse(raw);
    assert.equal(result.ok, true);
    assert.equal(result.model[0].desc, '当前状态');
    const long = `<storylines_widget>\nLine: 长线|推进|起线|今天|world|false|false\nDesc: ${'甲'.repeat(300)}\nNext: ${'乙'.repeat(240)}\n</storylines_widget>`;
    const longResult = validateLinesResponse(long);
    assert.equal(longResult.ok, true);
    assert.equal(longResult.model[0].desc.length, 300);
    assert.equal(longResult.model[0].next.length, 240);
});
test('generation candidate limit selects original Line blocks before field validation and leaves history uncapped', () => {
    const block = (index, extra = '') => `Line: 候选${index}|起线|今天|world|false|false\n${extra || `Desc: 状态${index}\nNext: 下一步${index}`}`;
    const checked = validateLinesResponse(`<storylines_widget>\n${[...Array.from({ length: 7 }, (_, index) => block(index + 1)), 'Line: 坏字段|起线|今天|world|false|false\nDesc: 缺下一步', block(9, 'Ticket: TICKET-999\nDesc: 超额伪票\nNext: 不得补位')].join('\n')}\n</storylines_widget>`, { maxCandidates: 8 });
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.model.map(line => line.name), Array.from({ length: 7 }, (_, index) => `候选${index + 1}`));
    assert.deepEqual(checked.rejected, [{ index: 7, reason: 'missing-business-field' }]);
    const eight = validateLinesResponse(`<storylines_widget>\n${[...Array.from({ length: 8 }, (_, index) => block(index + 1)), 'Line: 第九条|起线|今天|world|false|false\nTicket: TICKET-999\nDesc: 超额伪票\nNext: 忽略'].join('\n')}\n</storylines_widget>`, { maxCandidates: 8 });
    assert.equal(eight.ok, true);
    assert.equal(eight.model.length, 8);
    assert.deepEqual(eight.rejected, [], 'the ninth block never reaches field or ticket validation');
    const historical = `<storylines_widget>\n${Array.from({ length: 9 }, (_, index) => block(index + 1)).join('\n')}\n</storylines_widget>`;
    assert.equal(parseLines(historical).length, 9, 'history parsing stays uncapped');
});
test('only a valid closed empty widget means zero lines; empty prose and malformed output still fail', () => {
    const empty = validateLinesResponse('<storylines_widget> \n </storylines_widget>');
    assert.deepEqual(empty, { ok: true, model: [], raw: '', rejected: [] });
    assert.equal(validateLinesResponse(' ').reason, 'empty');
    assert.equal(validateLinesResponse('<storylines_widget>解释</storylines_widget>').reason, 'no-lines');
    assert.equal(validateLinesResponse('额外解释<storylines_widget> </storylines_widget>').reason, 'incomplete-or-extraneous');
    assert.equal(validateLinesResponse('<storylines_widget> ').reason, 'incomplete-or-extraneous');
});
test('arbitrary record wrappers are removed across response, storage, cards, and manual injection', () => {
    const wrappedResponse = `<storylines_widget>
<record data-id="first">Line: 雾港来信|起线|今夜|world|false|false
Desc: 信使把蜡封信交到旧钟楼
Next: 守钟人准备核对落款 </record><item data-id="second">
Line: 星桥修缮|延展|明晨|player|false|false
Desc: 工匠已备齐替换用的铜索
Next: 等待巡桥人确认封路时段
</item >
</storylines_widget>`;
    const checked = validateLinesResponse(wrappedResponse);
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.model.map(line => [line.name, line.desc, line.next]), [
        ['雾港来信', '信使把蜡封信交到旧钟楼', '守钟人准备核对落款'],
        ['星桥修缮', '工匠已备齐替换用的铜索', '等待巡桥人确认封路时段'],
    ]);
    assert.doesNotMatch(checked.raw, /<\s*\/?\s*(?:record|item)\b/i);

    const oldStored = `<storylines_widget>
Line: 旧航标|延展|昨夜|world|false|false
Desc: 灯塔换上了备用灯芯 <aside>仍需观察风向</aside>
Next: 港务员将复查亮度 </legacy-shell>
</storylines_widget>`;
    const storedLine = parseLines(oldStored)[0];
    assert.equal(storedLine.desc, '灯塔换上了备用灯芯 <aside>仍需观察风向</aside>');
    assert.equal(storedLine.next, '港务员将复查亮度');
    assert.doesNotMatch(serializeLines([storedLine]), /legacy-shell/i);

    const card = parseLineCard('<draft-record class="candidate">\nLine: 月台钟声|起线|午后|world|false|false\nDesc: 站长发现时钟慢了两分\nNext: 钟表匠将检查摆轮 </draft-record>');
    assert.deepEqual([card.name, card.desc, card.next], ['月台钟声', '站长发现时钟慢了两分', '钟表匠将检查摆轮']);

    const singleInject = buildLineInjectText(storedLine);
    const multiInject = inlineState(checked.raw).injectText;
    assert.match(singleInject, /港务员将复查亮度/);
    assert.match(multiInject, /守钟人准备核对落款[\s\S]*等待巡桥人确认封路时段/);
    assert.doesNotMatch(`${singleInject}\n${multiInject}`, /<\s*\/?\s*(?:record|item|legacy-shell|draft-record)\b/i);
});
test('wrapper cleanup preserves paired narrative tags, multiline text, namespaces, and comparisons', () => {
    const result = validateLinesResponse('<storylines_widget>\n<记录>Line: 温室记录|起线|今日|world|false|false\nDesc: <storyline priority="low">叶片舒展\n温度 < 25 且湿度 > 60</storyline>，<storyline-note>保留近名标签</storyline-note>\n<强调>Next: 这里只是台词</强调>\nNext: 园丁继续记录晨间读数 <storyline:note>保留命名空间标签</storyline:note> </记录>\n</storylines_widget>');
    assert.equal(result.ok, true);
    assert.equal(result.model[0].desc, '<storyline priority="low">叶片舒展 温度 < 25 且湿度 > 60</storyline>，<storyline-note>保留近名标签</storyline-note> <强调>Next: 这里只是台词</强调>');
    assert.equal(result.model[0].next, '园丁继续记录晨间读数 <storyline:note>保留命名空间标签</storyline:note>');
});
test('known complete field wrappers normalize consistently without changing field values or candidate order', () => {
    const tuple = '包装线|起线|今天|world|false|false';
    const drawn = { ...drawTickets(1, { seed: 'known-field-wrapper' })[0], ticketId: 'TICKET-1' };
    const cue = serializeVectorCue(drawn);
    const inner = `<lInE：${tuple}</LINE>\n<TiCkEt：${drawn.ticketId}</tIcKeT>\n<dEsC>保留 <b>Line:</b>正文与 <storyline-note>未知标签</storyline-note></DESC>\n<nExT：后续：保持原文</nExT>\n<Cue：${cue}</Cue>\n<Adult>true</Adult>\n<Pin>true</Pin>`;
    const response = `<storylines_widget>\n${inner}\n</storylines_widget>`;
    const checked = validateLinesResponse(response);
    assert.equal(checked.ok, true);
    assert.deepEqual([checked.model[0].name, checked.model[0].stage, checked.model[0].desc, checked.model[0].next, checked.model[0].ticketId], [
        '包装线', '起线', '保留 <b>Line:</b>正文与 <storyline-note>未知标签</storyline-note>', '后续：保持原文', drawn.ticketId,
    ]);
    assert.deepEqual(
        parseLines(`<storylines_widget>\n${inner}\n</storylines_widget>`).map(line => [line.name, line.stage, line.desc, line.next, line.cue, line.adult]),
        [['包装线', '起线', '保留 <b>Line:</b>正文与 <storyline-note>未知标签</storyline-note>', '后续：保持原文', cue, true]],
    );
    const card = parseLineCard(inner);
    assert.deepEqual([card.name, card.desc, card.next], ['包装线', '保留 <b>Line:</b>正文与 <storyline-note>未知标签</storyline-note>', '后续：保持原文']);
    assert.equal(parseLineRow(`<LINE>${tuple}</lInE>`).fieldCount, 6, 'the ordinary same-name <Line> wrapper reaches the existing tuple validator');
    const evolved = auditLineEvolution({ generatedLines: checked.model, freshTickets: [drawn], intent: 'initial' });
    assert.equal(evolved.ok, true);
    assert.equal(bindVectorTickets({ generatedLines: checked.model, freshTickets: [drawn] })[0].name, '包装线');

    const colonForm = '<Line: 第二条|延展|明天|player|false|false</Line>\n<Ticket> TICKET-2</Ticket>\n<Desc: 第二条状态</Desc>\n<Next: 第二条下一步</Next>';
    const second = validateLinesResponse(`<storylines_widget>\n${colonForm}\n</storylines_widget>`);
    assert.equal(second.ok, true);
    assert.deepEqual([second.model[0].name, second.model[0].desc, second.model[0].next], ['第二条', '第二条状态', '第二条下一步']);

    const duplicate = validateLinesResponse(`<storylines_widget>\n<Line: 重复票|起线|今天|world|false|false</Line>\n<Ticket: TICKET-1</Ticket>\n<Ticket> TICKET-1</Ticket>\n<Desc>状态</Desc>\n<Next>下一步</Next>\n</storylines_widget>`);
    assert.equal(duplicate.reason, 'invalid-ticket');
    const missing = validateLinesResponse(`<storylines_widget>\n<Line: 缺票|起线|今天|world|false|false</Line>\n<Desc>状态</Desc>\n<Next>下一步</Next>\n</storylines_widget>`);
    assert.equal(missing.ok, true);
    assert.equal(Object.hasOwn(missing.model[0], 'ticketId'), false, 'normalization never manufactures a Ticket');
    assert.equal(auditLineEvolution({ generatedLines: missing.model, freshTickets: [], intent: 'initial' }).reason, 'evolution-newborn-missing-ticket');
});
test('known-field wrapper normalization leaves malformed, non-line, and unknown wrappers untouched', () => {
    const options = { colonFields: ['Line', 'Desc'], bareFields: ['Line', 'Desc'] };
    for (const value of [
        '<Line: tuple</Desc>',
        'prefix <Line: tuple</Line>',
        '<Unknown: tuple</Unknown>',
        '<Desc>not closed',
        '<Desc: 甲</Desc><Desc: 乙</Desc>',
        '<Desc>甲<Desc>乙</Desc>丙</Desc>',
        '<Desc: 甲</Desc> <Desc>乙</Desc>',
    ]) assert.equal(normalizeKnownFieldWrappers(value, options), value);
    const normal = '<storylines_widget>\nLine: 普通|起线|今天|world|false|false\nDesc: 保留 <b>强调</b>\nNext: 继续\n</storylines_widget>';
    assert.equal(validateLinesResponse(normal).model[0].desc, '保留 <b>强调</b>');
});
test('JSON line arrays use the shared parser and preserve candidate slots and narrative text', () => {
    const labelledNine = parseLineRow('Line：九槽线｜延展｜今晚｜AGENCY｜world｜Stall｜true｜pin｜false');
    assert.deepEqual([labelledNine.fieldCount, labelledNine.name, labelledNine.agency, labelledNine.stall, labelledNine.pin, labelledNine.format], [6, '九槽线', 'world', 'true', 'false', 'canonical-v3']);
    const keyValueSix = parseLineRow('六槽线|延展|明天|Agency = player|Stall = true|Pin = false');
    assert.deepEqual([keyValueSix.fieldCount, keyValueSix.name, keyValueSix.agency, keyValueSix.stall, keyValueSix.pin, keyValueSix.format], [6, '六槽线', 'player', 'true', 'false', 'canonical-v3']);
    const unknownKeys = parseLineRow('未知键线|延展|明天|role=world|stall=false|pin=false');
    assert.equal(unknownKeys.agency, 'role=world', 'unrecognized labels do not get stripped or shifted');

    const record = {
        Line: 'JSON线|延展|今晚|agency|world|stall|false|pin|false',
        Ticket: 'TICKET-1',
        Desc: '维修员今天收到通知\nLine: 这行是正文，不是新候选\nTicket: 这行也只是正文',
        Next: '明早复检\nLine: 继续保留在Next正文',
        Extra: 'ignored',
    };
    const raw = `<storylines_widget>\n${JSON.stringify([record])}\n</storylines_widget>`;
    const checked = validateLinesResponse(raw);
    assert.equal(checked.ok, true);
    assert.equal(checked.model.length, 1);
    const flattenedDesc = record.Desc.replace(/\r\n?/g, '\n').replace(/\n/g, ' ');
    const flattenedNext = record.Next.replace(/\r\n?/g, '\n').replace(/\n/g, ' ');
    assert.deepEqual([checked.model[0].name, checked.model[0].agency, checked.model[0].desc, checked.model[0].next, checked.model[0].ticketId], [
        'JSON线', 'world', record.Desc, record.Next, 'TICKET-1',
    ]);
    assert.equal(parseLines(raw)[0].desc, record.Desc, 'history parsing retains embedded line anchors as narrative');
    assert.equal(parseLineCard(raw).desc, record.Desc, 'card parsing shares the JSON adapter');
    assert.equal(parseLineCard(JSON.stringify([record])).next, record.Next);
    assert.match(checked.raw, new RegExp(flattenedDesc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const storedRoundTrip = parseLines(checked.raw);
    assert.equal(storedRoundTrip.length, 1, 'canonical serialization does not turn narrative anchors into extra rows');
    assert.deepEqual([storedRoundTrip[0].desc, storedRoundTrip[0].next], [flattenedDesc, flattenedNext]);
    const pinnedRaw = `<storylines_widget>${JSON.stringify([{ Line: '历史锁线|延展|今日|agency|world|stall|false|pin|true', Desc: '保留锁定', Next: '继续观察' }])}</storylines_widget>`;
    assert.equal(parseLines(pinnedRaw)[0].pin, true, 'history reads the pin encoded in its Line tuple when no top-level Pin is present');
    assert.equal(validateLinesResponse(pinnedRaw).model[0].pin, false, 'generated JSON cannot create a local lock');
    const explicitUnpin = `<storylines_widget>${JSON.stringify([{ Line: '历史锁线|延展|今日|agency|world|stall|false|pin|true', Pin: false, Desc: '状态', Next: '后续' }])}</storylines_widget>`;
    assert.equal(parseLines(explicitUnpin)[0].pin, false, 'an explicit legacy Pin field retains its existing precedence');

    const valid = index => ({ Line: `候选${index}|起线|今天|agency|world|stall|false|pin|false`, Desc: `状态${index}`, Next: `下一步${index}` });
    const candidates = [...Array.from({ length: 7 }, (_, index) => valid(index + 1)), { Desc: '第八项缺Line', Next: '占住第八槽' }, valid(9)];
    const firstEight = validateLinesResponse(`<storylines_widget>${JSON.stringify(candidates)}</storylines_widget>`, { maxCandidates: 8 });
    assert.equal(firstEight.ok, true);
    assert.deepEqual(firstEight.model.map(line => line.name), Array.from({ length: 7 }, (_, index) => `候选${index + 1}`));
    assert.deepEqual(firstEight.rejected, [{ index: 7, reason: 'missing-business-field' }]);
    assert.equal(parseLines(`<storylines_widget>${JSON.stringify([...Array.from({ length: 9 }, (_, index) => valid(index + 1))])}</storylines_widget>`).length, 9, 'history remains uncapped');
    assert.deepEqual(validateLinesResponse('<storylines_widget>[]</storylines_widget>'), { ok: true, model: [], raw: '', rejected: [] }, 'complete JSON empty arrays retain the valid-zero contract');
    assert.equal(validateLinesResponse('前言<storylines_widget>[]</storylines_widget>').reason, 'incomplete-or-extraneous');
    assert.equal(validateLinesResponse('<storylines_widget>{}</storylines_widget>').reason, 'no-lines');
    assert.equal(validateLinesResponse('<storylines_widget>[{"Line":"truncated"}</storylines_widget>').reason, 'no-lines', 'truncated JSON does not become an empty valid response');

    const saved = [{ name: '旧名', stage: '延展' }];
    const renamed = validateLinesResponse(`<storylines_widget>${JSON.stringify([{ Line: '新名|延展|今天|agency|world|stall|false|pin|false', Desc: '状态', Next: '后续' }])}</storylines_widget>`);
    assert.equal(auditLineEvolution({ previousLines: saved, generatedLines: renamed.model, freshTickets: [], intent: 'advance' }).reason, 'evolution-newborn-missing-ticket');
    const oldWithTicket = validateLinesResponse(`<storylines_widget>${JSON.stringify([{ Line: '旧名|延展|今天|agency|world|stall|false|pin|false', Ticket: 'TICKET-1', Desc: '状态', Next: '后续' }])}</storylines_widget>`);
    assert.equal(auditLineEvolution({ previousLines: saved, generatedLines: oldWithTicket.model, freshTickets: [{ ticketId: 'TICKET-1' }], intent: 'advance' }).reason, 'evolution-old-line-ticket');
});
test('stage and when key labels normalize through every shared line parser', () => {
    const tagged = '标签线|stage=成形|when=2027-03-19 09:30|agency=world|stall=false|pin=false';
    const parsedRow = parseLineRow(tagged);
    assert.deepEqual([parsedRow.stage, parsedRow.when, parsedRow.agency], ['成形', '2027-03-19 09:30', 'world']);

    const legacyNine = parseLineRow('九槽标签线|stage=收束|when=2027-03-19 09:30|agency|world|stall|false|pin|false');
    assert.deepEqual([legacyNine.fieldCount, legacyNine.stage, legacyNine.when, legacyNine.agency], [6, '收束', '2027-03-19 09:30', 'world']);

    const response = `<storylines_widget>\nLine: ${tagged}\nDesc: 状态\nNext: 下一步\n</storylines_widget>`;
    const checked = validateLinesResponse(response);
    assert.equal(checked.ok, true);
    assert.deepEqual([checked.model[0].stage, checked.model[0].when], ['成形', '2027-03-19 09:30']);
    assert.deepEqual([parseLines(checked.raw)[0].stage, parseLines(checked.raw)[0].when], ['成形', '2027-03-19 09:30']);
    assert.deepEqual([parseLineCard(response).stage, parseLineCard(response).when], ['成形', '2027-03-19 09:30']);

    const unknown = parseLineRow('未知标签线|延展|明天|role=world|stall=false|pin=false');
    assert.equal(unknown.agency, 'role=world', '未知标签仍留在原字段，不被猜测或移位');
});
test('wrapped malformed first-eight candidate still occupies its original slot before validation', () => {
    const valid = index => `<Line: 包装${index}|起线|今天|world|false|false</Line>\n<Ticket: TICKET-${index}</Ticket>\n<Desc>状态${index}</Desc>\n<Next>下一步${index}</Next>`;
    const malformed = '<Line: 无效候选</Line>\n<Desc>缺 tuple 字段</Desc>\n<Next>不得补位</Next>';
    const response = `<storylines_widget>\n${[...Array.from({ length: 7 }, (_, index) => valid(index + 1)), malformed, valid(9)].join('\n')}\n</storylines_widget>`;
    const result = validateLinesResponse(response, { maxCandidates: 8 });
    assert.equal(result.ok, true);
    assert.deepEqual(result.model.map(line => line.name), Array.from({ length: 7 }, (_, index) => `包装${index + 1}`));
    assert.deepEqual(result.rejected, [{ index: 7, reason: 'missing-business-field' }]);
});
test('release schema extracts and normalizes complete records from outer response noise', () => {
    for (const response of [
        `正文状态栏\n${raw}`,
        `${raw}\n以上是生成结果。`,
        `正文状态栏\n${raw}\n以上是生成结果。`,
        `正文状态栏\n\`\`\`xml\n${raw}\n\`\`\`\n以上是生成结果。`,
        `正文状态栏\n${raw.replace('<storylines_widget>', '<storylines_widget version="1">')}`,
    ]) {
        const result = validateLinesResponse(response);
        assert.equal(result.ok, true);
        assert.equal(result.raw, '<storylines_widget>\nLine: 主线|起线|今天|player|false|false\nDesc: 当前状态\nNext: 下一步信号\n</storylines_widget>');
        assert.doesNotMatch(result.raw, /正文状态栏|以上是生成结果|```/);
    }

    assert.equal(validateLinesResponse(`${raw}\n${raw}`).ok, true, '多余第二张包装不应拖死首张完整结果');
    assert.equal(validateLinesResponse(`<storylines_widget>\n正文状态栏\nLine: 主线|推进|起线|今天|player|false|false\nNext: 下一步信号\nDesc: 当前状态\n</storylines_widget>`).ok, true);
    assert.equal(validateLinesResponse(`<storylines_widget>\n${raw}\n</storylines_widget>`).ok, false, '嵌套同名结构仍不能猜编辑目标');
});
test('incomplete model output is rejected without placeholder text', () => {
    const result = validateLinesResponse('<storylines_widget>\nLine: 缺失|推进|萌芽|1|今天|world|false|false\nDesc: 只有当前\n</storylines_widget>');
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /当前状态待补充|后续方向待补充/);
});

test('advance output accepts a confirmed terminal stage without Next while active lines still require it', () => {
    const row = (name, stage) => `${name}|${stage}|今日|world|false|false`;
    const widget = content => `<storylines_widget>\n${content}\n</storylines_widget>`;
    const result = validateLinesResponse(widget([
        `<record>Line: ${row('旧私信', '已结案')}\nDesc: 玩家交还原件，对方已经签收</record>`,
        `Line: ${row('车票窗口', '已淡出')}\nDesc: 车已发出，售票口关闭\nNext: `,
        `Line: ${row('暂不处理', '暂未结案')}\nDesc: 仍等信号`,
    ].join('\n')));
    assert.equal(result.ok, true);
    assert.deepEqual(result.model.map(({ name, stage, next, desc }) => [name, stage, next, desc]), [
        ['旧私信', '收束', '', '玩家交还原件，对方已经签收'],
        ['车票窗口', '淡出', '', '车已发出，售票口关闭'],
    ]);
    assert.equal(result.rejected.length, 1);
    assert.deepEqual(parseLines(result.raw), result.model);
    const json = validateLinesResponse(widget(JSON.stringify([
        { Line: row('旧案', '结案'), Desc: '材料已经交齐' },
        { Line: row('活线', '延展'), Desc: '等待确认', Next: '   ' },
        { Line: row('无证据', '收束'), Desc: '   ' },
    ])));
    assert.deepEqual(json.model.map(({ name, stage, next }) => [name, stage, next]), [['旧案', '收束', '']]);
    assert.equal(json.rejected.length, 2);
    assert.equal(isTerminalLineStage('暂未结案'), false);
    assert.equal(parseLineCard(`Line: ${row('间的卡片', '收束')}\nDesc: 已完成`), null);
});
test('space line card reuses tolerant business-field validation', () => {
    const parsed = parseLineCard('| **Line：** 候选线｜矛盾｜准备｜下周｜用户｜否｜false |\n**Next：** 下一变化\n**Desc：** 当前状态\n备注：忽略');
    assert.deepEqual([parsed.name, parsed.stage, parsed.when, parsed.agency, parsed.pin], ['候选线', '起线', '下周', 'player', false]);
    assert.equal(Object.hasOwn(parsed, 'type'), false);
    assert.equal(Object.hasOwn(parsed, 'level'), false);
    const oldSpace = parseLineCard('Line: 旧间卡|推进|执行|4|明天|world|true\nDesc: 旧描述\nNext: 旧下一步');
    assert.deepEqual([oldSpace.name, oldSpace.when, oldSpace.agency, oldSpace.stall, oldSpace.pin], ['旧间卡', '明天', 'world', true, false]);
    assert.equal(Object.hasOwn(oldSpace, 'level'), false);
    const oldSpaceAliases = parseLineCard('Line: old7|推进|筹备|4|下周|世界|否\nDesc: 旧描述\nNext: 旧下一步');
    assert.deepEqual([oldSpaceAliases.when, oldSpaceAliases.agency, oldSpaceAliases.stall, oldSpaceAliases.pin], ['下周', 'world', false, false]);
    const canonicalNumericWhen = parseLineCard('Line: canonical|推进|筹备|1|world|停滞|false\nDesc: 新描述\nNext: 新下一步');
    assert.deepEqual([canonicalNumericWhen.when, canonicalNumericWhen.agency, canonicalNumericWhen.stall, canonicalNumericWhen.pin], ['1', 'world', true, false]);
    assert.equal(parseLineCard('Line: 缺下一步|推进|萌芽|近日|world|false|false\nDesc: 当前状态'), null);
});

test('space line edit follows its captured original after preceding deletions and preserves pin', () => {
    const original = [
        { name: '前项', stage: '起线', when: '今天', agency: 'world', desc: '前项描述', next: '前项下一步' },
        { name: '目标', stage: '延展', when: '明天', agency: 'player', desc: '目标旧描述', next: '目标旧下一步', pin: true },
        { name: '后项', stage: '成形', when: '后天', agency: 'world', desc: '后项描述', next: '后项下一步' },
    ];
    const locator = { name: '目标', stage: '延展', when: '明天', agency: 'player', stall: false, desc: '目标旧描述', next: '目标旧下一步', occurrence: 0 };
    const current = serializeLines([{ ...original[1] }, { ...original[2], desc: '后项同期修改' }]);
    const body = 'Line: 目标|成形|下周|player|false|false\nDesc: 目标新描述\nNext: 目标新下一步';
    const result = commitLineWidget(current, body, { editIndex: 1, locator });
    assert.equal(result.ok, true);
    assert.deepEqual(parseLines(result.raw).map(line => [line.name, line.desc, line.pin]), [['目标', '目标新描述', true], ['后项', '后项同期修改', false]]);
    const missing = commitLineWidget(serializeLines([original[0], original[2]]), body, { editIndex: 1, locator });
    assert.equal(missing.reason, 'line-target-not-found');
    const legacySafe = commitLineWidget(serializeLines([original[0], original[1]]), body, { editIndex: 1 });
    assert.equal(legacySafe.ok, true);
});
test('space line card reports a failed write without refreshing cache or marking the card applied', () => {
    const initial = { raw: '', ts: 1 };
    const failures = []; let writes = 0; let buttons = 0; let refreshes = 0;
    const feature = createLinesFeature({
        readRaw: () => initial.raw,
        widgetEnv: {
            key: () => 'lines-user', read: () => initial,
            write: () => { writes++; return false; },
            fail: message => { failures.push(message); return false; },
            button: () => { buttons++; }, refresh: () => { refreshes++; },
        },
    });
    const result = feature.widget.apply('Line: 新线|起线|近日|world|false|false\nDesc: 当前状态\nNext: 下一变化');
    assert.equal(result, false);
    assert.equal(writes, 1);
    assert.match(failures[0], /保存失败/);
    assert.equal(buttons, 0);
    assert.equal(refreshes, 0);
});
test('space line locator uses Cue identity, allows ordinary content changes, and keeps identity-less duplicates ambiguous', () => {
    const cues = drawTickets(2, { seed: 'line-card-locators' }).map(serializeVectorCue);
    const original = [
        { name: '同名', stage: '起线', when: '今天', agency: 'world', desc: '相同', next: '相同', cue: cues[0] },
        { name: '同名', stage: '起线', when: '今天', agency: 'world', desc: '相同', next: '相同', cue: cues[1] },
    ];
    const edit = 'Line: 同名|成形|下周|player|false|false\nDesc: 已修改\nNext: 新下一步';
    const aLocator = { ...original[0], stall: false, occurrence: 0 };
    const bLocator = { ...original[1], stall: false, occurrence: 1 };
    const afterDeleteA = serializeLines([original[1]]);
    assert.equal(commitLineWidget(afterDeleteA, edit, { editIndex: 1, locator: aLocator }).reason, 'line-target-not-found');
    assert.equal(parseLines(commitLineWidget(afterDeleteA, edit, { editIndex: 2, locator: bLocator }).raw)[0].cue, cues[1]);

    const changed = serializeLines([{ ...original[0], stage: '延展', when: '后天', desc: '同期改动' }]);
    assert.equal(commitLineWidget(changed, edit, { editIndex: 1, locator: aLocator }).reason, 'line-target-changed');
    const unrelatedChanged = serializeLines([{ ...original[0] }, { ...original[1], desc: '另一条线被人工修改' }]);
    assert.equal(commitLineWidget(unrelatedChanged, edit, { editIndex: 1, locator: aLocator }).ok, true);
    const collision = serializeLines([original[0], { ...original[1], name: '另一件事', cue: cues[0] }]);
    assert.equal(commitLineWidget(collision, edit, { editIndex: 1, locator: aLocator }).ok, true);
    const noIdentity = original.map(item => ({ ...item, cue: null }));
    assert.equal(commitLineWidget(serializeLines(noIdentity), edit, { editIndex: 1, locator: { ...noIdentity[0], occurrence: 0 } }).reason, 'line-target-ambiguous');
});
test('legacy seven/eight-field storage stays readable and rewrites as six fields', () => {
    const legacy = '<storylines_widget>\nLine: 旧线|冲突|逼近|4|今晚|player|true|true\nDesc: 旧状态\nNext: 旧下一步\n</storylines_widget>';
    const parsed = parseLines(legacy)[0];
    assert.deepEqual([parsed.name, parsed.stage, parsed.when, parsed.agency, parsed.stall, parsed.pin], ['旧线', '成形', '今晚', 'player', true, true]);
    assert.equal(Object.hasOwn(parsed, 'level'), false);
    const rewritten = serializeLines([parsed]);
    assert.match(rewritten, /Line: 旧线\|成形\|今晚\|player\|true\|true/);
    assert.equal(Object.hasOwn(parsed, 'type'), false);
    const legacyStages = ['萌芽', '筹备', '发酵', '执行', '逼近', '关键', '已爆发', '已完成', '已消散', '已失败'];
    const canonicalStages = legacyStages.map(stage => parseLines(`<storylines_widget>\nLine: ${stage}|推进|${stage}|今天|world|false|false\nDesc: d\nNext: n\n</storylines_widget>`)[0].stage);
    assert.deepEqual(canonicalStages, ['起线', '起线', '延展', '延展', '成形', '成形', '延展', '收束', '淡出', '淡出']);
    assert.equal(rewritten.split('\n').find(line => line.startsWith('Line:')).split('|').length, 6);
    const aliases = parseLines('<storylines_widget>\nLine: old8|推进|筹备|4|下周|world|停滞|false\nDesc: d\nNext: n\n</storylines_widget>')[0];
    assert.deepEqual([aliases.when, aliases.agency, aliases.stall, aliases.pin], ['下周', 'world', true, false]);
    for (const when of ['world', 'player', 'user', '用户', '玩家', '主角', '世界', '环境', '自行', '自演化']) {
        const oldSeven = parseLines(`<storylines_widget>\nLine: old7|推进|延展|${when}|player|false|true\nDesc: d\nNext: n\n</storylines_widget>`)[0];
        assert.deepEqual([oldSeven.stage, oldSeven.when, oldSeven.agency, oldSeven.stall, oldSeven.pin], ['延展', when, 'player', false, true]);
    }
    const agencyLikeWhen8 = parseLines('<storylines_widget>\nLine: old8-agency-when|推进|延展|4|world|player|false|true\nDesc: d\nNext: n\n</storylines_widget>')[0];
    assert.deepEqual([agencyLikeWhen8.stage, agencyLikeWhen8.when, agencyLikeWhen8.agency, agencyLikeWhen8.stall, agencyLikeWhen8.pin], ['延展', 'world', 'player', false, true]);
});
test('adult provenance is local-only and survives storage round trip', () => {
    const adult = { name: '成人线', type: '推进', stage: '起线', when: '今天', agency: 'world', desc: 'd', next: 'n', adult: true };
    const ordinary = { ...adult, name: '普通线', adult: false };
    const rawStored = serializeLines([adult, ordinary]);
    assert.match(rawStored, /Adult: true/);
    assert.equal(parseLines(rawStored)[0].adult, true);
    assert.equal(parseLines(rawStored)[1].adult, false);
    assert.equal(parseLines(rawStored.replace(/\nAdult: true/g, ''))[0].adult, false);
    const checked = validateLinesResponse(rawStored);
    assert.equal(checked.ok, true, '完整业务记录不因额外 Adult 字段丢失');
    assert.ok(checked.model.every(line => line.adult === false), 'AI 自报 Adult 必须被忽略');
    const bound = bindVectorTickets({ generatedLines: [{ ...ordinary, ticketId: 'TICKET-1' }, { ...ordinary, ticketId: 'TICKET-2' }], freshTickets: [{ ticketId: 'TICKET-1', adultSelection: {} }, { ticketId: 'TICKET-2' }] });
    assert.deepEqual(bound.map(line => line.adult), [true, false]);
});
test('adult Next guidance enforces one adjacent step in every context', () => {
    const prompt = buildLinesPrompt('用户', '角色', 'user', '', 'auto', {}, 'dominant');
    for (const phrase of ['零接触', '互动中', '临近或结束后', '不得跨两个以上区间', '不必兑现整张票']) assert.match(prompt, new RegExp(phrase));
    for (const guidance of [adultPromptGuidance('mixed'), adultPromptGuidance('dominant')]) {
        assert.match(guidance, /参与者均非玩家时照写实际回应/);
        assert.match(guidance, /已明确自愿时可据此推进/);
        assert.match(guidance, /可写有据未来动作或待发生回应，不能冒充事实/);
    }
});
test('adult pool allocator follows 0/30/70 targets by slot and current active ratio', () => {
    assert.equal(allocateAdultPools('off', 10).filter(pool => pool === 'nsfw').length, 0);
    assert.equal(allocateAdultPools('mixed', 10).filter(pool => pool === 'nsfw').length, 3);
    assert.equal(allocateAdultPools('dominant', 7).filter(pool => pool === 'nsfw').length, 5);
    assert.deepEqual(allocateAdultPools('dominant', 2, { activeCount: 6, activeAdultCount: 0 }), ['nsfw', 'nsfw']);
});
test('controller commits dominant 70 percent adult provenance in ticket order', async () => {
    const owners = createTaskOwnerManager(); let saved = { raw: '', ts: 1 };
    const result = await createLinesGenerationController({ owners, chatId: () => 'adult-chat', cacheKey: () => 'adult-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => saved, drawTickets: () => drawTickets(8, { seed: 'adult-controller' }), vectorCapacity: 8, adultMode: () => 'dominant', buildPrompt: (...args) => buildLinesPrompt('用户', '角色', 'user', ...args), callApi: async () => responseWithCount(8), commit: raw => { saved = { raw, ts: 2 }; }, cleanup: owner => { owner.status = 'finished'; }, runtime: { start() {}, finish() {} } }).run();
    assert.equal(result.status, 'updated');
    assert.equal(parseLines(saved.raw).filter(line => line.adult).length, 6);
});
test('dominant reroll with seven existing adult lines still allocates from an empty pool', async () => {
    const owners = createTaskOwnerManager(); let captured = null;
    const old = `<storylines_widget>\n${Array.from({ length: 7 }, (_, index) => `Line: 旧成人${index + 1}|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\nAdult: true`).join('\n')}\n</storylines_widget>`;
    const controller = createLinesGenerationController({ owners, adultMode: () => 'dominant', chatId: () => 'adult-reroll-chat', cacheKey: () => 'adult-reroll-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: old, ts: 1 }), drawTickets: async count => drawTickets(count, { seed: 'adult-reroll' }), vectorCapacity: 8, buildPrompt: (_previous, _travel, context) => { captured = context; return 'p'; }, callApi: async () => responseWithCount(4), commit: () => {}, runtime: { start() {}, finish() {} } });
    assert.equal((await controller.run(false, { reroll: true })).status, 'updated');
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'sfw').length, 2);
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'nsfw').length, 6);
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultSelection).length, 6);
});
test('mixed reroll ignores an overfull adult old pool when allocating new tickets', async () => {
    const owners = createTaskOwnerManager(); let captured = null;
    const old = `<storylines_widget>\n${Array.from({ length: 8 }, (_, index) => `Line: 旧成人${index + 1}|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\nAdult: true`).join('\n')}\n</storylines_widget>`;
    const response = '<storylines_widget>\nLine: 新线|推进|筹备|1|今天|world|false|false\nTicket: TICKET-1\nDesc: d\nNext: n\n</storylines_widget>';
    const controller = createLinesGenerationController({ owners, adultMode: () => 'mixed', chatId: () => 'mixed-reroll-chat', cacheKey: () => 'mixed-reroll-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: old, ts: 1 }), drawTickets: async count => drawTickets(count, { seed: 'mixed-reroll' }), vectorCapacity: 8, buildPrompt: (_previous, _travel, context) => { captured = context; return 'p'; }, callApi: async () => response, commit: () => {}, runtime: { start() {}, finish() {} } });
    assert.equal((await controller.run(false, { reroll: true })).status, 'updated');
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'nsfw').length, 2);
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'sfw').length, 6);
});
test('dominant pool accepts free output order but enforces ticket set and strips transient id', () => {
    const tickets = drawTickets(7, { seed: 'pool-binding' }).map((ticket, index) => ({ ...ticket, ticketId: `TICKET-${index + 1}`, adultPool: index < 2 ? 'sfw' : 'nsfw', ...(index >= 2 ? { adultSelection: { behavior: `b${index}` } } : {}) }));
    const generated = [5, 0, 2, 1, 4, 3, 6].map((index, lineIndex) => ({ name: `new-${lineIndex}`, type: '推进', stage: '筹备', level: '1', when: '今天', agency: 'world', stall: false, pin: false, desc: 'd', next: 'n', ticketId: tickets[index].ticketId }));
    const bound = bindVectorTickets({ generatedLines: generated, freshTickets: tickets });
    assert.deepEqual(bound.map(line => line.adult), [true, false, true, false, true, true, true]);
    assert.ok(bound.every(line => !Object.hasOwn(line, 'ticketId')));
    for (const selected of [[1], [0, 3], [3, 1]]) {
        const subset = selected.map((index, lineIndex) => ({ ...generated[lineIndex], ticketId: tickets[index].ticketId }));
        const subsetBound = bindVectorTickets({ generatedLines: subset, freshTickets: tickets });
        assert.deepEqual(subsetBound.map(line => line.cue), selected.map(index => serializeVectorCue(tickets[index])));
    }
});
test('ticket protocol rejects missing duplicate unknown and old-line IDs without committing', async () => {
    const ticket = { ...drawTickets(1, { seed: 'protocol' })[0], ticketId: 'TICKET-1' };
    const fresh = { name: 'new', type: '推进', stage: '筹备', level: '1', when: '今天', agency: 'world', stall: false, pin: false, desc: 'd', next: 'n' };
    for (const generated of [
        [{ ...fresh }],
        [{ ...fresh, ticketId: 'TICKET-1' }, { ...fresh, name: 'new-2', ticketId: 'TICKET-1' }],
        [{ ...fresh, ticketId: 'TICKET-X' }],
    ]) assert.throws(() => bindVectorTickets({ generatedLines: generated, freshTickets: [ticket] }));
    assert.throws(() => bindVectorTickets({ previousLines: [{ ...fresh, name: 'old', adult: true }], generatedLines: [{ ...fresh, name: 'old', ticketId: 'TICKET-1' }], freshTickets: [ticket] }));
    let commits = 0;
    const c = createLinesGenerationController({ owners: createTaskOwnerManager(), chatId: () => 'protocol-chat', cacheKey: () => 'protocol-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }), drawTickets: () => [ticket], buildPrompt: () => 'p', callApi: async () => '<storylines_widget>\nLine: new|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\n</storylines_widget>', commit: () => { commits++; }, cleanup: owner => { owner.status = 'finished'; } });
    assert.equal((await c.run()).status, 'failed'); assert.equal(commits, 0);
});
test('ticket category suffixes normalize only complete IDs and never override local ticket binding', () => {
    const suffixes = ['', ' (SFW)', '(NSFW)', '（SFW）', '（NSFW）', ' (sFw) ', '(nSfW)'];
    const baseTicket = drawTickets(1, { seed: 'ticket-category-suffixes' })[0];
    const freshTickets = Array.from({ length: 7 }, (_, index) => ({
        ...baseTicket,
        ticketId: `TICKET-${index + 1}`,
        adultSelection: index === 0 ? { behavior: 'local adult selection' } : null,
    }));
    const response = `<storylines_widget>\n${suffixes.map((suffix, index) => `Line: 新线${index + 1}|起线|今天|world|false|false\nTicket: TICKET-${index + 1}${suffix}\nDesc: 状态${index + 1}\nNext: 下一步${index + 1}`).join('\n')}\n</storylines_widget>`;
    const checked = validateLinesResponse(response);
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.model.map(line => line.ticketId), freshTickets.map(ticket => ticket.ticketId));
    assert.equal(auditLineEvolution({ generatedLines: checked.model, freshTickets, intent: 'initial' }).ok, true);
    const bound = bindVectorTickets({ generatedLines: checked.model, freshTickets });
    assert.deepEqual(bound.map(line => line.adult), [true, false, false, false, false, false, false]);
    assert.ok(bound.every(line => !Object.hasOwn(line, 'ticketId')));

    const malformed = [
        'TICKET-1 (adult)',
        'TICKET-1(SFW）',
        'TICKET-1（NSFW)',
        'TICKET-1 (SFW) extra',
        'TICKET-1 TICKET-2',
    ];
    for (const value of malformed) {
        const result = validateLinesResponse(`<storylines_widget>\nLine: 新线|起线|今天|world|false|false\nTicket: ${value}\nDesc: 状态\nNext: 下一步\n</storylines_widget>`);
        assert.equal(result.ok, false, value);
        assert.equal(result.reason, 'invalid-ticket', value);
    }
    const duplicate = validateLinesResponse('<storylines_widget>\nLine: 新线|起线|今天|world|false|false\nTicket: TICKET-1\nTicket: TICKET-1 (SFW)\nDesc: 状态\nNext: 下一步\n</storylines_widget>');
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.reason, 'invalid-ticket');

    const unknown = validateLinesResponse('<storylines_widget>\nLine: 新线|起线|今天|world|false|false\nTicket: TICKET-99（NSFW）\nDesc: 状态\nNext: 下一步\n</storylines_widget>');
    assert.equal(unknown.ok, true, 'suffix normalization does not replace current-ticket membership validation');
    assert.equal(auditLineEvolution({ generatedLines: unknown.model, freshTickets, intent: 'initial' }).reason, 'evolution-unknown-ticket');
});
test('release prompt caps only first generation while preserving global agency and local 6x3 cues', () => {
    const prompt = buildLinesPrompt('用户', '角色', 'user', '', 'auto', { intent: 'initial', firstRun: true, freshTickets: [{ selections: [{ label: '时机', prompt: '近日' }] }] });
    assert.match(prompt, /至少输出\s*3\s*条独立事件线/);
    assert.match(prompt, /独立目标与后续/);
    assert.match(prompt, /同一事件不要拆分凑数/);
    assert.doesNotMatch(prompt, /可为 0 至 8 条/);
    for (const phrase of ['全局平行事件线', '不是固定叙事中心', '既有配角、群体、势力、机构', 'agency=player 仅表示下一步必须等待', 'agency=world 表示', '不要因为事件将来可能影响 用户 就标 player', '首次最多输出 8 条', '自由判断下一变化应当激化、维持、缓和、转向、解决或淡出', '分歧、关系张力、彼此试探或立场摩擦不等于必须扩大伤害', '无充分依据时不扩大伤害或制造不可逆后果', '阶段只描述生命周期位置', '成形＝影响明确', '收束＝解决、和解、新平衡或事务落定', '淡出＝不再值得追踪', '理想机器结构']) assert.match(prompt, new RegExp(phrase));
    assert.match(prompt, /stage 只使用起线、延展、成形、收束、淡出/);
    for (const obsolete of ['叙事主体为用户', '默认最多出生 1 条', '单轮新生最多 4 条', '每有 1 条旧未锁活线']) assert.doesNotMatch(prompt, new RegExp(obsolete));
    assert.match(prompt, /Line: 名称\|阶段\|时间锚点\|player或world\|true或false\|false/);
    assert.doesNotMatch(prompt, /type 使用冲突或推进|名称\|类型\|阶段/);
    assert.doesNotMatch(prompt, /\blevel\b|等级|四珠|珠子/);
    assert.match(prompt, new RegExp(LINE_NEXT_RELEASE_CONTRACT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(prompt, /本轮真实唯一 Ticket 与 6×3 Cue/);
    assert.match(prompt, /团队补齐资料后由实际签署方决定是否签字/);
});
test('manual reroll requests at least three independent lines and expands further with the story', () => {
    const prompt = buildLinesPrompt('用户', '角色', 'user', raw, 'auto', { intent: 'reroll' });
    assert.match(prompt, /刷新至少输出\s*3\s*条独立事件线/);
    assert.match(prompt, /有更多独立事件时继续展开/);
    assert.match(prompt, /独立目标与后续/);
    assert.match(prompt, /同一事件不要拆分凑数/);
    assert.match(prompt, /刷新不要求延续旧自动线/);
    assert.doesNotMatch(prompt, /首次最多输出 8 条|可为 0 或多条/);
});
test('relationship agency guidance stays in line generation intents', () => {
    const expected = '不自动把日常安排、照顾、亲近或一次让步扩写为持续控制';
    for (const intent of ['initial', 'advance', 'reroll']) {
        for (const adultMode of ['off', 'mixed', 'dominant']) {
            const prompt = buildLinesPrompt('用户', '角色', 'user', '', 'auto', { intent }, adultMode);
            assert.match(prompt, /【人物自主与相互回应】/);
            assert.ok(prompt.includes(expected), `${intent}/${adultMode}`);
            assert.equal((prompt.match(/【人物自主与相互回应】/g) || []).length, 1, `${intent}/${adultMode}`);
            assert.match(prompt, /【输出前复核】/);
            assert.match(prompt, /计划是否被写成事实/);
            assert.match(prompt, /是否替玩家决定未作出的选择/);
            assert.match(prompt, /是否把普通互动夸成.*控制/);
            assert.match(prompt, /只输出约定结构，不展示复核过程/);
            assert.equal((prompt.match(/【输出前复核】/g) || []).length, 1, `${intent}/${adultMode}`);
        }
    }
    const injected = buildLinesInjection(activeLines(raw));
    assert.doesNotMatch(injected, /【人物自主与相互回应】/);
    assert.ok(!injected.includes(expected));
});
test('advance prompt leaves line count to the story and does not require every old line', () => {
    const baseline = serializeLines([
        ...Array.from({ length: 7 }, (_, index) => ({ name: `活线${index + 1}`, stage: '延展', when: '今天', agency: 'world', desc: '状态', next: '下一步' })),
        { name: '锁线', stage: '延展', pin: true, when: '今天', agency: 'world', desc: '状态', next: '下一步' },
        { name: '已结束', stage: '收束', when: '今天', agency: 'world', desc: '状态', next: '下一步' },
    ]);
    const prompt = buildLinesPrompt('用户', '角色', 'user', baseline, 'auto', { intent: 'advance' });
    assert.match(prompt, /本轮有 7 条未锁且未终态线/);
    assert.match(prompt, /数量按当前剧情证据决定（可为 0 或多条/);
    assert.match(prompt, /以更新旧线为主/);
    assert.doesNotMatch(prompt, /凡本轮新增，须同轮实际省略至少一条/);
    assert.doesNotMatch(prompt, /只标收束\/淡出却仍输出不算减少/);
    assert.match(prompt, /暂未提及本身不作退出理由/);
    assert.match(prompt, /且旧线没有独立后续时，可据实淡出或省略/);
    assert.match(prompt, /逐条核对近期玩家已经执行的行动与 AI 正文已经落实的结果/);
    assert.match(prompt, /确已错过的时间窗/);
    assert.match(prompt, /收束或淡出时，Next 可留空或省略/);
    assert.doesNotMatch(prompt, /最多输出 8 条|旧活线超过 8 条|第 9 条起不校验/);
    const full = serializeLines(Array.from({ length: 8 }, (_, index) => ({ name: `满槽${index + 1}`, stage: '延展', when: '今天', agency: 'world', desc: '状态', next: '下一步' })));
    const fullPrompt = buildLinesPrompt('用户', '角色', 'user', full, 'auto', { intent: 'advance', freshTickets: [{ ticketId: 'TICKET-1', selections: [] }] });
    assert.match(fullPrompt, /数量按当前剧情证据决定（可为 0 或多条/);
    assert.doesNotMatch(fullPrompt, /最多输出 8 条|第 9 条起不校验/);
});
test('update-first guidance applies only to advance with active unlocked old lines', () => {
    const old = serializeLines([{ name: '旧线', stage: '延展', when: '今天', agency: 'world', desc: '状态', next: '下一步' }]);
    const contexts = [
        ['initial', old, { intent: 'initial' }, false],
        ['reroll', old, { intent: 'reroll' }, false],
        ['advance-empty', '', { intent: 'advance' }, false],
        ['advance-locked-only', '', { intent: 'advance', pinnedBackground: [{ name: '锁线' }] }, false],
        ['advance-with-old', old, { intent: 'advance' }, true],
    ];
    for (const [name, raw, context, applies] of contexts) {
        const prompt = buildLinesPrompt('用户', '角色', 'user', raw, 'macro', context, 'off', 'positive', 'fast');
        assert.equal(prompt.includes('以更新旧线为主'), applies, name);
        assert.equal(prompt.includes('同轮实际省略至少一条'), false, name);
        assert.match(prompt, /温暖向好/);
        assert.match(prompt, /剧情推进幅度/);
    }
    assert.match(buildLinesPrompt('用户', '角色', 'user', '', 'auto', { intent: 'initial' }), /首次最多输出 8 条/);
    assert.match(buildLinesPrompt('用户', '角色', 'user', old, 'auto', { intent: 'reroll' }), /刷新不要求延续旧自动线/);
});
test('release prompt allows evidence-based offscreen progress across intents and scales while preserving protocol boundaries', () => {
    const old = serializeLines([{ name: '旧活线', stage: '延展', when: '昨夜', agency: 'world', desc: '旧状态', next: '旧下一步' }]);
    const ticket = { ticketId: 'TICKET-1', selections: [{ label: '时机', prompt: '近日' }] };
    const locked = [{ name: '锁线', desc: '锁定状态', next: '锁定下一步' }];
    const prompts = [
        buildLinesPrompt('用户', '角色', 'user', '', 'auto', { intent: 'initial', pinnedBackground: locked, freshTickets: [ticket] }),
        buildLinesPrompt('用户', '角色', 'user', old, 'macro', { intent: 'advance', pinnedBackground: locked, retained: [{ name: '旧活线' }], freshTickets: [ticket] }),
        buildLinesPrompt('用户', '角色', 'user', '', 'micro', { intent: 'reroll', pinnedBackground: locked, rerollNames: ['上一版线'], freshTickets: [ticket] }),
    ];
    for (const prompt of prompts) {
        for (const phrase of ['已有正文、记忆与世界设定确立的事实', '既有主体的动机、资源、行动条件和实际经过的故事时间', '无新依据的未展开线维持当前状态和入口', '旧线中的推演（含 Desc/Next）本身不能证明已发生', 'NPC 可按实际故事时间自主做准备、尝试联系等小步', '不跳过关键互动或自行结算结果', '不得倒填角色早已知情、已通知、承诺、接受或拒绝、迟到或失约等过去事实', '不代替玩家回应']) assert.match(prompt, new RegExp(phrase));
        assert.doesNotMatch(prompt, /每轮都依据连续正文证据与人物动机/);
        assert.match(prompt, /agency=world 表示其他人物、势力、机构或环境即使 用户 暂不参与也能自行推进/);
        assert.match(prompt, /Line: 名称\|阶段\|时间锚点\|player或world\|true或false\|false/);
        assert.match(prompt, /AI 一律输出 pin=false/);
        assert.match(prompt, /Ticket 不得缺失、重复、改写或伪造/);
        assert.match(prompt, /旧线不填 Ticket/);
        assert.match(prompt, /锁线已由本地完整保留，不输出、不改写、不终结、不分票/);
    }
    assert.match(prompts[0], /首次最多输出 8 条/);
    assert.match(prompts[1], /数量按当前剧情证据决定（可为 0 或多条/);
    assert.match(prompts[1], /且旧线没有独立后续时，可据实淡出或省略/);
    assert.match(prompts[1], /旧活线/);
    assert.match(prompts[2], /刷新不要求延续旧自动线/);
    assert.match(prompts[2], /上一版自动线主题·仅名称避重/);
});

test('generation fact rules stay internal while injection explains pending data', () => {
    const old = serializeLines([{ name: '待签署', stage: '延展', when: '近日', agency: 'world', desc: '双方准备核对文本', next: '资料齐备后由签署方决定是否签署' }]);
    const prompts = [
        buildLinesPrompt('用户', '角色', 'user', '', 'auto', { intent: 'initial' }),
        buildLinesPrompt('用户', '角色', 'user', old, 'auto', { intent: 'advance' }),
        buildLinesPrompt('用户', '角色', 'user', old, 'auto', { intent: 'reroll' }),
    ];
    for (const prompt of prompts) {
        assert.match(prompt, /Next 是待发生方向/);
        assert.match(prompt, /无新依据的未展开线维持当前状态和入口/);
        assert.match(prompt, /不得倒填角色早已知情、已通知、承诺、接受或拒绝、迟到或失约/);
        assert.equal((prompt.match(/【线索事实与待展开进展】/g) || []).length, 1);
    }
    const injected = buildLinesInjection(activeLines(old));
    assert.match(injected, /待发生方向/);
    assert.doesNotMatch(injected, /【线索事实与待展开进展】/);
    assert.match(injected, /资料齐备后由签署方决定是否签署/);
});
test('Ticket is transient and absent from serialized storage/model', () => {
    const checked = validateLinesResponse('<storylines_widget>\nLine: 新线|推进|筹备|1|今天|world|false|false\nTicket: TICKET-1\nDesc: d\nNext: n\n</storylines_widget>');
    assert.equal(checked.ok, true); assert.equal(checked.model[0].ticketId, 'TICKET-1');
    assert.doesNotMatch(serializeLines(checked.model), /Ticket:|ticketId/);
    const bound = bindVectorTickets({ generatedLines: checked.model, freshTickets: [{ ...drawTickets(1, { seed: 'transient' })[0], ticketId: 'TICKET-1' }] });
    assert.doesNotMatch(JSON.stringify(bound), /ticketId/);
});
test('adult line modes keep off unchanged and reserve explicit adult candidates', () => {
    const off = buildLinesPrompt('用户', '角色', 'user', '', 'auto', {}, 'off');
    const mixed = buildLinesPrompt('用户', '角色', 'user', '', 'auto', {}, 'mixed');
    const dominant = buildLinesPrompt('用户', '角色', 'user', '', 'auto', {}, 'dominant');
    assert.doesNotMatch(off, /成人剧情素材|实际性行为/);
    assert.match(mixed, /目标约 30% 成人线/);
    assert.match(dominant, /目标约 70% 成人线/);
    assert.match(dominant, /证据不足允许低于目标/);
    assert.match(dominant, /先按独立事件选材：同次成人互动中的玩法、感受、回应与正常事后照料属于同一生命周期/);
    assert.match(dominant, /成人场景中的普通职责\/事务按其核心目标归类，不因此占用成人新票/);
    assert.match(dominant, /新成人线仍须由成人欲望、场景或互动本身驱动/);
    assert.match(dominant, /成人 Next 写具体玩法\/行为、主动方和有据的回应/);
    assert.match(dominant, /只能作为后果/);
    assert.match(off, /Next: 一句前瞻信号或 stall=true 的恢复条件/);
    assert.match(dominant, /仍有具体目标时不得以含糊或暧昧措辞回避推进/);
    assert.equal(adultModeForCharacter({ adultMode: { c: 'mixed' } }, 'c'), 'mixed');
    assert.equal(adultModeForCharacter({ adultMode: { c: 'invalid' } }, 'c'), 'off');
});
test('adult line guidance leaves unmade player responses open and keeps selection structure stable', () => {
    for (const guidance of [adultPromptGuidance('mixed'), adultPromptGuidance('dominant')]) {
        assert.match(guidance, /玩家尚未回应时.*不代写.*同意、拒绝或配合/);
    }
    const selected = drawAdultSelections('dominant', 3, { random: () => 0 });
    assert.deepEqual(selected.map(item => item.id), ['desire-escalation', 'role-reversal', 'lingering-touch']);
    assert.equal(selected.length, 3);
    const available = drawAdultSelections('mixed', 4, { random: () => 0 });
    assert.deepEqual(available.map(item => item.id), ['desire-escalation', 'role-reversal', 'lingering-touch', 'aftercare-bond']);
    const roleReversal = available.find(item => item.id === 'role-reversal');
    const aftercareBond = available.find(item => item.id === 'aftercare-bond');
    const risk = drawAdultSelections('mixed', 5, { random: () => 0 }).find(item => item.id === 'risk-and-reward');
    assert.match(roleReversal.drive, /主动与回应的方式/);
    assert.match(roleReversal.consequence, /主动与回应方式/);
    assert.match(aftercareBond.drive, /照料方式/);
    assert.match(aftercareBond.consequence, /身体恢复状况/);
    assert.match(risk.drive, /共同权衡是否以及如何推进/);
    assert.match(risk.consequence, /即时感受与现实风险/);
    for (const ticket of [...available, risk]) assert.doesNotMatch(JSON.stringify(ticket), /掌控感|依赖|关系筹码|迫使参与者|关系计算/);
    const prompt = buildLinesPrompt('用户', '角色', 'user', '', 'auto', { intent: 'initial', freshTickets: [...available, risk].map((adultSelection, index) => ({ ticketId: `TICKET-${index + 1}`, adultPool: 'nsfw', selections: [], adultSelection })) }, 'dominant');
    assert.match(prompt, /互动中主动与回应的方式暂时互换/);
    assert.match(prompt, /成人互动后的照料需求与双方对照料方式的期待/);
    assert.match(prompt, /参与者共同权衡是否以及如何推进/);
    const ticketPrompt = prompt.slice(prompt.indexOf('【机器数据：'));
    assert.doesNotMatch(ticketPrompt, /关系中的权力与主动权暂时反转|掌控感|彼此的信任或依赖|关系计算|关系承诺|关系筹码|迫使参与者/);
    assert.equal((ticketPrompt.match(/分类：NSFW 新线/g) || []).length, 5);
});
test('legacy storage keeps Cue and pinned local state', () => {
    const stored = serializeLines([{ name: '锁线', type: '推进', stage: '萌芽', when: '今天', agency: 'world', pin: true, desc: 'd', next: 'n', cue: 'lines-vector-v1:subject:survival-stability|relation:mutual-probing|setting:public-place' }]);
    const parsed = parseLines(stored);
    assert.equal(parsed[0].pin, true);
    assert.match(parsed[0].cue, /^lines-vector-v1:/);
});
test('controller uses one API call for manual reroll and commits valid output', async () => {
    let calls = 0; let committed = null;
    const controller = createLinesGenerationController({
        owners: { currentChatRevision: () => 1, isCurrent: () => true, create: () => ({ id: 'o1', controller: new AbortController() }) },
        chatId: () => 'chat', cacheKey: () => 'key', loadConfig: () => ({ url: 'mock', key: 'mock' }), readSaved: () => ({}),
        drawTickets: async () => drawTickets(1, { seed: 'manual' }), vectorCapacity: 8, buildPrompt: () => 'release prompt', callApi: async () => { calls++; return freshRaw; },
        commit: value => { committed = value; }, runtime: { start() {}, finish() {} },
    });
    const result = await controller.run(false, { reroll: true });
    assert.equal(result.status, 'updated'); assert.equal(calls, 1); assert.match(committed, /storylines_widget/);
});

test('reroll prompt receives all unlocked names including terminal lines while tracked lines stay empty', async () => {
    const old = '<storylines_widget>\nLine: 旧主题|推进|起线|今天|world|false|false\nDesc: 绝不能泄漏的旧描述\nNext: 绝不能泄漏的旧下一步\nLine: 终态旧主题|推进|收束|今晚|world|false|false\nDesc: 绝不能泄漏的终态描述\nNext: 绝不能泄漏的终态下一步\nLine: 锁线|推进|起线|明天|world|false|true\nDesc: 锁定背景\nNext: 锁定后续\n</storylines_widget>';
    let prompt = '';
    const controller = createLinesGenerationController({
        owners: createTaskOwnerManager(), chatId: () => 'reroll-names', cacheKey: () => 'reroll-names',
        loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: old, ts: 1 }),
        drawTickets: count => drawTickets(count, { seed: 'reroll-names' }), vectorCapacity: 8,
        buildPrompt: (previousRaw, _travel, vectorContext) => { prompt = buildLinesPrompt('用户', '角色', 'user', previousRaw, 'auto', vectorContext); return prompt; },
        callApi: async () => freshRaw, commit: () => {}, runtime: { start() {}, finish() {} },
    });
    assert.equal((await controller.run(false, { reroll: true })).status, 'updated');
    assert.match(prompt, /【当前已追踪】\n（无）/);
    assert.match(prompt, /【上一版自动线主题·仅名称避重】\n- 旧主题\n- 终态旧主题/);
    assert.doesNotMatch(prompt, /绝不能泄漏的旧描述|绝不能泄漏的旧下一步|绝不能泄漏的终态描述|绝不能泄漏的终态下一步/);
    assert.match(prompt, /锁线：当前 锁定背景；后续 锁定后续（本地已保留）/);
    const avoidance = prompt.match(/【上一版自动线主题·仅名称避重】([\s\S]*?)【本地锁线只读背景】/)?.[1] || '';
    assert.doesNotMatch(avoidance, /锁线|锁定背景|锁定后续/);
});

test('controller attaches temporary adult selections to fresh tickets by mode without touching Cue storage', async () => {
    for (const [mode, expected] of [['off', 0], ['mixed', 2], ['dominant', 6]]) {
        const owners = createTaskOwnerManager(); let captured = null; let calls = 0;
        const controller = createLinesGenerationController({
            owners, adultMode: () => mode, chatId: () => 'adult-chat', cacheKey: () => 'adult-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }),
            drawTickets: async count => drawTickets(count, { seed: mode }), vectorCapacity: 8, buildPrompt: (_previous, _travel, vectorContext) => { captured = vectorContext; return 'p'; },
            callApi: async () => { calls++; return mode === 'dominant' ? responseWithCount(8) : freshRaw; }, commit: () => {}, runtime: { start() {}, finish() {} },
        });
        const result = await controller.run();
        assert.equal(result.status, 'updated'); assert.equal(calls, 1);
        assert.equal(captured.adultSelections.length, expected);
        assert.equal(captured.freshTickets.filter(ticket => ticket.adultSelection).length, expected);
        assert.equal(captured.freshTickets.every(ticket => ticket.cue == null), true);
        if (mode !== 'off') assert.ok(captured.freshTickets.filter(ticket => ticket.adultSelection).every(ticket => ticket.adultSelection.behavior && ticket.adultSelection.consequence));
    }
});

test('dominant true initial generation signs eight tickets with a temporary 2 SFW plus 6 NSFW pool', async () => {
    const owners = createTaskOwnerManager(); let captured = null; let drawn = 0; let calls = 0;
    const eight = drawTickets(8, { seed: 17 });
    const controller = createLinesGenerationController({
        owners, adultMode: () => 'dominant', chatId: () => 'pool-chat', cacheKey: () => 'pool-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => null,
        drawTickets: async count => { drawn = count; return eight; }, vectorCapacity: 8,
        buildPrompt: (_previous, _travel, context) => { captured = context; return buildLinesPrompt('用户', '角色', 'user', '', 'auto', context, 'dominant'); },
        callApi: async () => { calls++; return responseWithCount(8); }, commit: () => {}, runtime: { start() {}, finish() {} },
    });
    const result = await controller.run();
    assert.equal(result.status, 'updated'); assert.equal(drawn, 8); assert.equal(calls, 1);
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'sfw').length, 2);
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'nsfw').length, 6);
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultSelection).length, 6);
    const prompt = buildLinesPrompt('用户', '角色', 'user', '', 'auto', captured, 'dominant');
    assert.doesNotMatch(prompt, /以更新旧线为主|同轮实际省略至少一条/);
    assert.match(prompt, /Desc 写草稿已到，Next 写团队补齐资料后由实际签署方决定是否签字/);
    assert.match(prompt, /1v1、1vN 或 NvN/);
    assert.match(prompt, /首次最多输出 8 条/);
    assert.doesNotMatch(prompt, /超过票数仍可输出/);
});

test('dominant automatic advance signs full capacity without forcing all tickets to be used', async () => {
    const owners = createTaskOwnerManager(); let drawn = 0; let captured = null;
    const old = '<storylines_widget>\nLine: 旧线|推进|萌芽|1|今天|world|false|false\nDesc: 状态\nNext: 下一步\n</storylines_widget>';
    const advanceResponse = '<storylines_widget>\nLine: 旧线|推进|萌芽|1|今天|world|false|false\nDesc: 新状态\nNext: 新下一步\nLine: 新线|推进|萌芽|1|今天|world|false|false\nTicket: TICKET-1\nDesc: 新建状态\nNext: 新建下一步\n</storylines_widget>';
    const controller = createLinesGenerationController({
        owners, adultMode: () => 'dominant', chatId: () => 'advance-chat', cacheKey: () => 'advance-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: old, ts: 1 }),
        drawTickets: async count => { drawn = count; return drawTickets(count, { seed: 18 }); }, vectorCapacity: 8,
        buildPrompt: (_previous, _travel, context) => { captured = context; return buildLinesPrompt('用户', '角色', 'user', old, 'auto', context, 'dominant'); }, callApi: async () => advanceResponse, commit: () => {}, runtime: { start() {}, finish() {} },
    });
    const result = await controller.run();
    assert.equal(result.status, 'updated'); assert.equal(drawn, 8); assert.equal(captured.intent, 'advance');
    assert.equal(captured.freshTickets.some(ticket => ticket.adultPool), true);
    assert.doesNotMatch(buildLinesPrompt('用户', '角色', 'user', old, 'auto', captured, 'dominant'), /2 条 SFW \+ 5 条 NSFW|2\+5/);
});

test('mixed production prompt keeps every fresh ticket with local ratio allocation', async () => {
    const owners = createTaskOwnerManager(); let prompt = '';
    const tickets = drawTickets(8, { seed: 'mixed-all' });
    const controller = createLinesGenerationController({ owners, adultMode: () => 'mixed', chatId: () => 'mixed-chat', cacheKey: () => 'mixed-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }), drawTickets: async () => tickets, vectorCapacity: 8, buildPrompt: (_previous, _travel, context) => { prompt = buildLinesPrompt('用户', '角色', 'user', '', 'auto', context, 'mixed'); return prompt; }, callApi: async () => freshRaw, commit: () => {}, runtime: { start() {}, finish() {} } });
    assert.equal((await controller.run()).status, 'updated');
    for (const ticket of tickets) for (const item of ticket.selections) assert.match(prompt, new RegExp(item.label));
    assert.match(prompt, /SFW 新线|NSFW 新线/);
    assert.match(prompt, /ID=TICKET-1；分类：SFW 新线/);
    assert.match(prompt, /ID=TICKET-2；分类：NSFW 新线/);
    assert.match(prompt, /Ticket: <本轮列出的临时票据 ID>\nDesc:/);
    assert.match(prompt, /字段中只写纯编号（例如 TICKET-1），不要附分类括号或解释/);
    assert.doesNotMatch(prompt, /Ticket: <本轮列出的临时票据 ID>（/);
});

test('dominant pinned reroll retains pinned identity then applies the ratio pool', async () => {
    const owners = createTaskOwnerManager(); let captured = null;
    const pinned = '<storylines_widget>\nLine: 锁线|推进|萌芽|1|今天|world|false|true\nDesc: 已锁定\nNext: 继续\n</storylines_widget>';
    const controller = createLinesGenerationController({ owners, adultMode: () => 'dominant', chatId: () => 'pin-chat', cacheKey: () => 'pin-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: pinned, ts: 1 }), drawTickets: async count => drawTickets(count, { seed: 'pin-pool' }), vectorCapacity: 8, buildPrompt: (_previous, _travel, context) => { captured = context; return buildLinesPrompt('用户', '角色', 'user', pinned, 'auto', context, 'dominant'); }, callApi: async () => responseWithCount(4), commit: () => {}, runtime: { start() {}, finish() {} } });
    assert.equal((await controller.run(false, { reroll: true })).status, 'updated');
    assert.equal(captured.retained.length, 0);
    assert.deepEqual(captured.legacyWithoutCue, []);
    assert.equal(captured.pinnedBackground[0].name, '锁线');
    assert.equal(captured.freshTickets.filter(ticket => ticket.adultPool === 'nsfw').length, 6);
});

test('dominant pool allows only trailing NSFW reduction and real binding commits all returned cues', async () => {
    const owners = createTaskOwnerManager(); let committed = ''; const tickets = drawTickets(8, { seed: 'bind-pool' });
    const controller = createLinesGenerationController({ owners, adultMode: () => 'dominant', chatId: () => 'bind-chat', cacheKey: () => 'bind-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }), drawTickets: async count => { assert.equal(count, 8); return tickets; }, vectorCapacity: 8, buildPrompt: () => 'p', callApi: async () => responseWithCount(8), commit: value => { committed = value; }, runtime: { start() {}, finish() {} } });
    assert.equal((await controller.run(false, { reroll: true })).status, 'updated');
    const parsed = parseLines(committed);
    assert.equal(parsed.length, 8);
    assert.equal(parsed.every(line => line.cue), true);
    for (let index = 0; index < 8; index++) assert.equal(parsed[index].cue, serializeVectorCue(tickets[index]));
});

test('long-lived lifecycle keeps swipe/reroll ownership and stopped cleanup semantics', () => {
    const life = createLinesLifecycle();
    assert.deepEqual(life.advanceCounter({ mode: 'turns', interval: 2 }), { shouldAdvance: false, counter: 1 });
    assert.deepEqual(life.advanceCounter({ mode: 'turns', interval: 2 }), { shouldAdvance: true, counter: 0 });
    life.markPendingSwipe(8);
    assert.equal(life.consumePendingSwipe(7), false);
    assert.equal(life.consumePendingSwipe(8), true);
    life.markGenerationStarted({ reroll: true, excludedAssistant: { mesId: 8 }, now: 100 });
    life.endGeneration();
    assert.equal(life.consumePendingReroll(), true, '自然结束不应吞掉待处理 reroll');
    life.markGenerationStarted({ reroll: true, excludedAssistant: { mesId: 9 }, now: 200 });
    life.endGeneration({ stopped: true });
    assert.equal(life.consumePendingReroll(), false, '明确停止必须清理待处理 reroll');
});

test('pinned merge retains user locks while AI cannot create a new lock', () => {
    const oldRaw = '<storylines_widget>\nLine: 旧线|推进|萌芽|1|今天|player|false|true\nDesc: d\nNext: n\n</storylines_widget>';
    const freshRaw = '<storylines_widget>\nLine: 旧线|推进|发酵|2|明天|world|true|false\nDesc: fresh\nNext: next\nLine: 新线|关系|萌芽|1|今天|world|true|false\nDesc: new\nNext: next\n</storylines_widget>';
    const merged = mergePinned(oldRaw, freshRaw);
    assert.equal(merged.ok, true);
    assert.equal(merged.model.filter(line => line.name === '旧线' && line.pin).length, 1);
    assert.equal(merged.model.find(line => line.name === '新线')?.pin, false);
});

test('formal validation strips AI-created pin before persistence', () => {
    const result = validateLinesResponse('<storylines_widget>\nLine: AI锁|推进|萌芽|1|今天|world|false|true\nDesc: d\nNext: n\n</storylines_widget>');
    assert.equal(result.ok, true);
    assert.equal(result.model[0].pin, false);
    assert.equal(parseLines(result.raw)[0].pin, false);
});

test('actions runExclusive invokes precheck and generation only once under concurrency', async () => {
    let prechecks = 0; let generations = 0; let release;
    const pending = new Promise(resolve => { release = resolve; });
    const actions = createLinesActions({ isBusy: () => false, precheck: async () => { prechecks++; return true; }, runGenerate: async () => { generations++; await pending; return 'ok'; } });
    const first = actions.reroll(); const second = actions.reroll();
    await new Promise(resolve => setImmediate(resolve));
    release();
    assert.equal(await first, 'ok'); assert.equal(await second, undefined);
    assert.equal(prechecks, 1); assert.equal(generations, 1);
});

function manualLinesSwitchFixture({ linesEnabled, precheck = () => ({ proceed: true }), draw = () => drawTickets(1, { seed: 'manual-lines-switch' }) }) {
    const settings = { linesEnabled };
    const effects = [];
    const toasts = [];
    const chatId = 'manual-lines-switch';
    let saved = { raw: '', ts: 1 };
    const feature = createLinesFeature({
        getSettings: () => settings,
        chatId: () => chatId, cacheKey: () => chatId,
        onBusyChange: busy => effects.push(busy ? 'busy' : 'idle'),
        readSaved: () => saved, readRaw: () => saved.raw,
        writeStore: (_key, value) => { effects.push('write'); saved = value; return true; },
        actionsEnv: {
            toast: message => toasts.push(message),
            precheck: () => { effects.push('precheck'); return precheck(); },
        },
        generationEnv: {
            chatId: () => chatId, cacheKey: () => chatId,
            loadConfig: () => ({ url: 'fixture', key: 'fixture' }), readSaved: () => saved,
            drawTickets: draw, vectorCapacity: 8,
            buildPrompt: (_raw, _travel, { intent }) => intent,
            callApi: async intent => { effects.push(`model:${intent}`); return freshRaw; },
        },
    });
    return { feature, settings, effects, toasts, readSaved: () => saved };
}

test('manual line generation and advance stay idle until the feature is enabled', async () => {
    const { feature, settings, effects, toasts, readSaved } = manualLinesSwitchFixture({ linesEnabled: false });

    await feature.generate();
    await feature.actions.advance();
    assert.deepEqual(effects, [], 'disabled clicks leave busy state, memory, the model, and storage untouched');
    assert.deepEqual(toasts, ['请先开启线功能', '请先开启线功能']);

    settings.linesEnabled = true;
    assert.equal((await feature.generate()).status, 'updated');
    assert.deepEqual(effects, ['busy', 'precheck', 'model:reroll', 'write', 'idle']);
    assert.equal(parseLines(readSaved().raw)[0].name, '主线');
});

test('closing the line switch while memory precheck waits prevents manual generation from starting', async () => {
    let releasePrecheck;
    const pending = new Promise(resolve => { releasePrecheck = resolve; });
    const { feature, settings, effects, toasts } = manualLinesSwitchFixture({ linesEnabled: true, precheck: () => pending });

    const task = feature.actions.advance();
    assert.deepEqual(effects, ['busy', 'precheck']);
    settings.linesEnabled = false;
    releasePrecheck({ proceed: true });
    await task;

    assert.deepEqual(effects, ['busy', 'precheck', 'idle']);
    assert.deepEqual(toasts, ['请先开启线功能']);
});

for (const silent of [false, true]) {
    test(`closing the line switch while ${silent ? 'automatic' : 'manual'} generation draws tickets prevents model dispatch`, async () => {
        let releaseTickets, startTickets;
        const drawn = new Promise(resolve => { releaseTickets = resolve; });
        const drawing = new Promise(resolve => { startTickets = resolve; });
        const { feature, settings, effects, toasts } = manualLinesSwitchFixture({
            linesEnabled: true,
            draw: () => { startTickets(); return drawn; },
        });
        const task = silent ? feature.generation.run(true) : feature.actions.advance();
        await drawing;
        settings.linesEnabled = false;
        releaseTickets(drawTickets(1, { seed: 'lines-switch-during-draw' }));
        await task;

        assert.deepEqual(effects, silent ? ['busy', 'idle'] : ['busy', 'precheck', 'idle']);
        assert.deepEqual(toasts, silent ? [] : ['请先开启线功能']);
    });
}

test('line preflight is stopped on chat change before sending a request', async () => {
    const owners = createTaskOwnerManager(); let chatId = 'A'; let release; let generations = 0;
    const pending = new Promise(resolve => { release = resolve; });
    const feature = createLinesFeature({
        owners, chatId: () => chatId, dayAnchor: () => null,
        generation: { run: async () => { generations++; return { status: 'updated' }; } },
        actionsEnv: { precheck: () => pending, isBusy: () => false },
    });
    const task = feature.reroll();
    await new Promise(resolve => setImmediate(resolve));
    chatId = 'B'; feature.actions.invalidatePreflight('chat-changed'); owners.nextChatRevision(); feature.onChatChanged({ lastSeen: -1 });
    release(true);
    assert.equal((await task).status, 'cancelled');
    assert.equal(generations, 0);
    assert.equal(feature.actions.isPreparing(), false);
});

test('line preflight owns visible loading, cancel, inline failure, and one-operation memory snapshot', async () => {
    const owners = createTaskOwnerManager();
    let release; let request; let generations = 0; const bodies = [];
    const waiting = createLinesFeature({
        owners, chatId: () => 'A', dayAnchor: () => null, isPanelActive: () => true,
        readRaw: () => '', empty: () => 'empty', loading: label => `loading:${label}`, renderPanelDom: ({ body }) => bodies.push(body),
        generation: { run: async () => { generations++; } },
        actionsEnv: { precheck: value => { request = value; return new Promise(resolve => { release = resolve; }); } },
    });
    const task = waiting.reroll();
    assert.equal(waiting.runtime.busy, true);
    assert.match(bodies.at(-1), /正在读取记忆/);
    waiting.abortGeneration({ reason: 'manual-abort' });
    assert.equal(request.signal.aborted, true);
    release(false); await task;
    assert.equal(generations, 0); assert.equal(waiting.runtime.busy, false);

    const snapshot = Object.freeze({ source: 'qianqianjie', text: 'LINES-MEMORY' });
    let args;
    const ready = createLinesFeature({
        chatId: () => 'A', dayAnchor: () => null, isPanelActive: () => true,
        readRaw: () => '', empty: () => 'empty', loading: label => `loading:${label}`, renderPanelDom() {},
        generation: { run: async (...value) => { args = value; return { status: 'updated' }; } },
        actionsEnv: { precheck: async () => ({ proceed: true, memorySnapshot: snapshot }) },
    });
    assert.equal((await ready.reroll()).status, 'updated');
    assert.equal(args[4].memorySnapshot, snapshot);

    const failedBodies = [];
    const failed = createLinesFeature({
        chatId: () => 'A', dayAnchor: () => null, isPanelActive: () => true,
        readRaw: () => '', empty: () => 'empty', loading: label => `loading:${label}`, preflightError: message => `memory-error:${message}`, renderPanelDom: ({ body }) => failedBodies.push(body),
        generation: { run: async () => { throw new Error('不应调用'); } },
        actionsEnv: { precheck: async () => ({ proceed: false, memoryError: '读取失败' }) },
    });
    assert.equal((await failed.reroll()).reason, 'memory-precheck');
    assert.equal(failedBodies.at(-1), 'memory-error:读取失败');
});

test('manual generation refreshes history after its controller already finished, while a newer owner stays busy', async () => {
    const runCase = async ({ rejectApi = false, startNewOwner = false } = {}) => {
        const owners = createTaskOwnerManager(); const runtime = createLinesRuntime(); const rendered = [];
        const saved = { raw: 'current', history: [{ raw: 'previous', generatedAt: 1 }] };
        let feature; let newerOwner = null;
        const generation = createLinesGenerationController({
            owners, runtime, chatId: () => 'history-finish', cacheKey: () => 'history-finish',
            loadConfig: () => ({ url: 'fixture', key: 'fixture' }), readSaved: () => saved,
            drawTickets: () => [{ tuple: 'seed', token: 'seed' }], vectorCapacity: 1,
            buildPrompt: () => 'fixture',
            callApi: async () => {
                if (rejectApi) throw new Error('synthetic API rejection');
                return '<storylines_widget>\nLine: 新线|起线|今天|world|false|false\nTicket: TICKET-1\nDesc: 当前状态\nNext: 下一步\n</storylines_widget>';
            },
            commit: async () => ({ ok: true, commitState: 'local-applied', uiApplied: true }),
            cleanup: (owner, options) => {
                feature.cleanupOwner(owner, options);
                if (startNewOwner) {
                    newerOwner = owners.create('lines-generation', { chatId: 'history-finish' });
                    runtime.start(newerOwner.controller, 'new generation');
                    feature.refreshPanel();
                }
            },
        });
        feature = createLinesFeature({
            owners, runtime, generation, chatId: () => 'history-finish', dayAnchor: () => null, isPanelActive: () => true,
            readSaved: () => saved, readRaw: () => 'current', empty: () => 'empty', loading: label => `loading:${label}`,
            dashed: { toolbarHtml: ({ historyDisabled, historyTitle }) => `${historyDisabled}|${historyTitle}` },
            renderPanelDom: ({ toolbar }) => rendered.push(toolbar),
            actionsEnv: { precheck: async () => ({ proceed: true }) },
        });
        await feature.reroll();
        return { feature, rendered, newerOwner };
    };

    for (const rejectApi of [false, true]) {
        const { feature, rendered } = await runCase({ rejectApi });
        assert.ok(rendered.some(value => value.startsWith('true|')), 'controller cleanup first renders while preflight still owns preparing');
        assert.equal(feature.runtime.busy, false);
        assert.equal(feature.actions.isPreparing(), false);
        assert.equal(rendered.at(-1), 'false|查看 1 个历史版本', 'actions finally refreshes after preparing is cleared');
    }

    const newer = await runCase({ startNewOwner: true });
    assert.equal(newer.feature.runtime.busy, true);
    assert.equal(newer.feature.actions.isPreparing(), false);
    assert.equal(newer.rendered.at(-1), 'true|线正在处理中，暂不能查看历史');
    newer.feature.runtime.finish(newer.newerOwner.controller);
});

test('a stalled line preflight expires on the preparation budget and cannot dispatch late generation', async () => {
    const owners = createTaskOwnerManager(); let release; let generations = 0; const bodies = []; const toolbars = [];
    const feature = createLinesFeature({
        owners, timeLimits: { totalMs: 500, preparationMs: 8 }, chatId: () => 'prep-timeout', dayAnchor: () => null, isPanelActive: () => true,
        readSaved: () => ({ raw: 'current', history: [{ raw: 'previous', generatedAt: 1 }] }),
        readRaw: () => '', empty: () => 'empty', loading: label => `loading:${label}`, preflightError: message => `failure:${message}`,
        dashed: { toolbarHtml: ({ historyDisabled }) => String(historyDisabled) },
        renderPanelDom: ({ body, toolbar }) => { bodies.push(body); toolbars.push(toolbar); },
        generation: { run: async () => { generations++; return { status: 'updated' }; } },
        actionsEnv: { precheck: () => new Promise(resolve => { release = resolve; }) },
    });
    const result = await feature.reroll();
    assert.equal(result.status, 'failed'); assert.equal(result.reason, 'preparation-timeout');
    assert.equal(feature.runtime.busy, false); assert.equal(feature.actions.isPreparing(), false); assert.equal(generations, 0);
    assert.equal(toolbars.at(-1), 'false', 'timeout completion re-renders the now-available history action');
    release({ proceed: true }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(generations, 0, 'a late preflight result cannot enter generation');
    assert.match(bodies.at(-1), /准备线素材超时/);
});

test('a world-info preparation hang expires before model dispatch and remains visible on the line panel', async () => {
    const bodies = []; const phases = [];
    const feature = createLinesFeature({
        timeLimits: { totalMs: 100, preparationMs: 12 }, chatId: () => 'world-info-timeout', dayAnchor: () => null, isPanelActive: () => true,
        readRaw: () => '', empty: () => 'empty', loading: label => `loading:${label}`, renderPanelDom: ({ body }) => bodies.push(body),
        preflightError: message => `preflight:${message}`,
        actionsEnv: { precheck: async () => ({ proceed: true }) },
        generationEnv: {
            chatId: () => 'world-info-timeout', cacheKey: () => 'world-info-timeout', loadConfig: () => ({ url: 'fixture', key: 'fixture' }),
            readSaved: () => ({ raw: '', ts: 1 }), drawTickets: () => drawTickets(1, { seed: 'world-info-timeout' }), vectorCapacity: 8, buildPrompt: () => 'fixture',
            callApi: async (_prompt, _signal, options) => { phases.push('world-info'); options.onGenerationPhase('world-info'); await new Promise(() => {}); },
        },
    });
    const result = await feature.reroll();
    assert.equal(result.status, 'failed'); assert.equal(result.error?.code, 'operation-timeout');
    assert.deepEqual(phases, ['world-info'], 'no model phase is reported while material preparation is hung');
    assert.equal(feature.runtime.busy, false);
    assert.match(bodies.at(-1), /上次生成失败/);
});

test('the preparation timer is removed when the API client reaches the model phase', async () => {
    let resolveApi;
    const controller = createLinesGenerationController({
        timeLimits: { totalMs: 120, preparationMs: 8 }, owners: createTaskOwnerManager(), chatId: () => 'model-phase', cacheKey: () => 'model-phase',
        loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }), drawTickets: () => drawTickets(1, { seed: 'model-phase' }),
        vectorCapacity: 8, buildPrompt: () => 'fixture', callApi: async (_prompt, _signal, options) => {
            options.onGenerationPhase('model');
            return new Promise(resolve => { resolveApi = resolve; });
        }, commit: () => {}, runtime: { start() {}, finish() {} },
    });
    const task = controller.run(true);
    while (!resolveApi) await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 20));
    resolveApi(freshRaw);
    assert.equal((await task).status, 'updated', 'the model request may outlast preparationMs but remains under totalMs');
});

test('chat change stop cancels the old owner without writing the next chat', async () => {
    const owners = createTaskOwnerManager(); let chatId = 'A'; let releaseApi; let apiStarted = false; let committedChat = null; let saved = { raw: '', ts: 1 };
    const controller = createLinesGenerationController({
        owners, chatId: () => chatId, cacheKey: () => 'current-lines', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => saved,
        drawTickets: () => drawTickets(8, { seed: 'late-boundary' }), vectorCapacity: 8, buildPrompt: () => 'p',
        callApi: async () => { apiStarted = true; return new Promise(resolve => { releaseApi = () => resolve(freshRaw); }); },
        commit: raw => { committedChat = chatId; saved = { raw, ts: 2 }; }, runtime: { start() {}, finish() {} },
    });
    const task = controller.run();
    while (!apiStarted) await new Promise(resolve => setImmediate(resolve));
    chatId = 'B'; owners.invalidateAll('chat-changed'); owners.nextChatRevision();
    releaseApi();
    assert.equal((await task).status, 'cancelled');
    assert.equal(committedChat, null);
    assert.equal(saved.ts, 1);
});

test('inline append effects follow the production generation status matrix', async () => {
    const cases = [
        { shouldAdvance: false, status: 'updated', expected: ['refresh', 'freeze'], calls: 0 },
        { shouldAdvance: true, status: 'updated', expected: ['refresh', 'freeze'], calls: 1 },
        { shouldAdvance: true, status: 'cancelled', expected: [], calls: 1 },
        { shouldAdvance: true, status: 'stale', expected: [], calls: 1 },
        { shouldAdvance: true, status: 'failed', expected: [], calls: 1 },
        { shouldAdvance: true, status: 'skipped', expected: [], calls: 1 },
    ];
    for (const entry of cases) {
        const effects = []; let calls = 0;
        const feature = createLinesFeature({
            runtime: { busy: false }, chatId: () => 'matrix-chat', boundaryEpoch: () => 0,
            loadConfig: () => ({ url: 'u', key: 'k' }), swipeId: () => 0,
            generation: { run: async () => { calls++; return { status: entry.status }; } },
            refreshInlineWindow: () => effects.push('refresh'), freezeSnapshot: () => effects.push('freeze'),
        });
        await feature.appendInlineBlock(0, entry.shouldAdvance);
        assert.equal(calls, entry.calls, `${entry.shouldAdvance}/${entry.status} generation calls`);
        assert.deepEqual(effects, entry.expected, `${entry.shouldAdvance}/${entry.status} effects`);
    }
});

test('清理旧版 swipe 缓存时保留同名前缀的其他聊天', () => {
    const values = new Map([['sp-lines-swipe-chat-a-2', 'A'], ['sp-lines-swipe-chat-a-branch-2', 'B']]);
    const storage = { get length() { return values.size; }, key: index => [...values.keys()][index], removeItem: key => values.delete(key) };
    const store = createSwipeLinesStore({ storage });
    assert.equal(store.clearAll('chat-a'), 1);
    assert.deepEqual([...values.values()], ['B']);
});

test('injection excludes terminal lines and preserves the hidden-line contract', () => {
    const raw = '<storylines_widget>\nLine: 活线|推进|起线|今天|world|false|false\nDesc: 状态\nNext: 下一步\nLine: 终线|推进|收束|今天|world|false|false\nDesc: 不应注入\nNext: 结束\n</storylines_widget>';
    assert.equal(activeLines(raw).length, 1);
    assert.match(buildLinesInjection(activeLines(raw)), /活线/);
    assert.match(buildLinesInjection(activeLines(raw)), /活线（起线·今天）/);
    assert.doesNotMatch(buildLinesInjection(activeLines(raw)), /推进·起线/);
    assert.doesNotMatch(buildLinesInjection(activeLines(raw)), /终线/);
    assert.match(buildLinesInjection([{ name: '待恢复', stage: '延展', stall: true, next: '恢复条件：资料补齐' }]), /恢复条件：资料补齐/);
    const calls = [];
    const controller = createLinesInjectionController({ context: { setExtensionPrompt: (...args) => calls.push(args) }, enabled: () => true, settings: () => ({ linesEnabled: true, linesInject: true }), readRaw: () => raw });
    controller.refresh();
    assert.match(calls.at(-1)[1], /活线/);
    assert.match(calls.at(-1)[1], /下一步或恢复条件是待发生方向/);
    assert.doesNotMatch(calls.at(-1)[1], /【线索事实与待展开进展】|【人物自主与相互回应】/);
    assert.doesNotMatch(calls.at(-1)[1], /终线/);
    controller.refresh();
    assert.doesNotMatch(calls.at(-1)[1], /成人模式/);
    const disabled = createLinesInjectionController({ context: { setExtensionPrompt: (...args) => calls.push(args) }, enabled: () => true, settings: () => ({ linesEnabled: true, linesInject: false }), readRaw: () => raw });
    disabled.refresh();
    assert.equal(calls.at(-1)[1], '', 'the existing injection switch still clears the prompt');
});

test('host generation restores the current line injection after the prompt registry is cleared', () => {
    const prompts = new Map();
    const settings = { linesEnabled: true, linesInject: true };
    let raw = '<storylines_widget>\nLine: 初次回信|推进|起线|今晚|world|false|false\nDesc: 港口来信\nNext: 看回信\n</storylines_widget>';
    const feature = createLinesFeature({
        pluginEnabled: () => true,
        injectionEnv: {
            context: { setExtensionPrompt: (key, text) => prompts.set(key, text) },
            enabled: () => true,
            settings: () => settings,
            readRaw: () => raw,
        },
    });
    feature.injection.refresh();
    assert.match(prompts.get(LINES_INJECT_KEY), /初次回信/);

    raw = raw.replace('初次回信', '灯塔回信');
    for (const dryRun of [false, true]) {
        prompts.clear();
        feature.onGenerationStarted({ genType: 'normal', dryRun });
        assert.match(prompts.get(LINES_INJECT_KEY) || '', /灯塔回信/);
    }

    settings.linesInject = false;
    feature.onGenerationStarted({ genType: 'normal' });
    assert.equal(prompts.get(LINES_INJECT_KEY), '');
});

test('panel and inline production render contain no level beads', () => {
    const feature = createLinesFeature({
        getSettings: () => ({ linesInlineEnabled: true }), stageColors: { 起线: '#123456' },
        escapeHtml: value => String(value), escapeAttr: value => String(value), cleanText: value => String(value),
    });
    const legacy = '<storylines_widget>\nLine: 旧线|推进|萌芽|4|今天|world|false|false\nDesc: 状态\nNext: 下一步\n</storylines_widget>';
    for (const html of [feature.renderLines(legacy), feature.inlineHtml(legacy, true)]) {
        assert.match(html, /旧线/);
        assert.doesNotMatch(html, /sp-bead|sp-inline-dots/);
    }
});

test('panel and inline render the normalized local stage meter without percentage semantics', () => {
    const colors = { 起线: '#111111', 延展: '#222222', 成形: '#333333', 收束: '#444444', 淡出: '#555555' };
    const feature = createLinesFeature({
        getSettings: () => ({ linesInlineEnabled: true }), stageColors: colors,
        escapeHtml: value => String(value), escapeAttr: value => String(value), cleanText: value => String(value),
    });
    const renderBoth = raw => [feature.renderLines(raw), feature.inlineHtml(raw, true)];
    const rawFor = (stage, stall = false) => serializeLines([{ name: `${stage}线`, stage, when: '今天', agency: 'world', stall, desc: '状态', next: '下一步' }]);

    for (const [stage, expectedFilled] of [['起线', 1], ['延展', 2], ['成形', 3], ['收束', 4]]) {
        for (const html of renderBoth(rawFor(stage))) {
            assert.equal((html.match(/sp-line-stage-meter/g) || []).length, 1, stage);
            assert.equal((html.match(/sp-line-stage-segment-filled/g) || []).length, expectedFilled, stage);
            assert.match(html, new RegExp(`style="color:${colors[stage]}" aria-hidden="true"`));
            assert.doesNotMatch(html, /role="progressbar"|aria-value(?:now|min|max)/);
        }
    }

    for (const html of renderBoth(rawFor('淡出'))) {
        assert.match(html, /sp-line-stage-meter-faded/);
        assert.equal((html.match(/sp-line-stage-segment/g) || []).length, 4);
        assert.doesNotMatch(html, /sp-line-stage-segment-filled/);
    }
});

test('legacy stages use the normalized meter and stalled lines keep their current step', () => {
    const feature = createLinesFeature({
        getSettings: () => ({ linesInlineEnabled: true }),
        escapeHtml: value => String(value), escapeAttr: value => String(value), cleanText: value => String(value),
    });
    const legacyRaw = (stage, stall = false) => `<storylines_widget>\nLine: 旧线|推进|${stage}|4|今天|world|${stall}|false\nDesc: 状态\nNext: 下一步\n</storylines_widget>`;
    for (const [legacyStage, canonicalStage, expectedFilled] of [['萌芽', '起线', 1], ['执行', '延展', 2], ['逼近', '成形', 3], ['已完成', '收束', 4]]) {
        for (const html of [feature.renderLines(legacyRaw(legacyStage)), feature.inlineHtml(legacyRaw(legacyStage), true)]) {
            assert.match(html, new RegExp(`>${canonicalStage}<\\/span><span class="sp-line-stage-meter"`));
            assert.equal((html.match(/sp-line-stage-segment-filled/g) || []).length, expectedFilled, legacyStage);
        }
    }
    for (const html of [feature.renderLines(legacyRaw('已失败')), feature.inlineHtml(legacyRaw('已失败'), true)]) {
        assert.match(html, />淡出<\/span><span class="sp-line-stage-meter sp-line-stage-meter-faded"/);
        assert.doesNotMatch(html, /sp-line-stage-segment-filled/);
    }
    const stalled = legacyRaw('逼近', true);
    for (const html of [feature.renderLines(stalled), feature.inlineHtml(stalled, true)]) {
        assert.equal((html.match(/sp-line-stage-segment-filled/g) || []).length, 3);
        assert.match(html, /sp-line-stall/);
        assert.match(html, />停滞<\/span>/);
    }
});

test('panel and inline line cards keep Cue glyph, show only public cue labels, and put date in head', () => {
    const feature = createLinesFeature({
        getSettings: () => ({ linesInlineEnabled: true }), stageColors: { 起线: '#123456' },
        escapeHtml: value => String(value), escapeAttr: value => String(value), cleanText: value => String(value),
    });
    const cue = 'lines-vector-v1:relation:mutual-probing|subject:survival-stability|setting:public-place';
    const withCue = serializeLines([{ name: '有印记', stage: '起线', when: '很长的古典日期锚点', agency: 'world', desc: '状态', next: '下一步', cue }]);
    for (const html of [feature.renderLines(withCue), feature.inlineHtml(withCue, true)]) {
        assert.match(html, /sp-line-vector-glyph/);
        assert.match(html, /sp-line-cues/);
        for (const label of ['互相试探', '生存安稳', '公共场合']) assert.match(html, new RegExp(label));
        for (const slot of ['rose', 'amber', 'mint']) assert.match(html, new RegExp(`sp-line-cue-tone-${slot}`));
        assert.doesNotMatch(html, /mutual-probing|survival-stability|public-place|双方观察彼此的边界与反应/);
        assert.doesNotMatch(html, /取材角度|sp-line-cues-label/);
        assert.match(html, /(?:sp-beat-head|sp-inline-head)[^]*sp-(?:line|inline)-when/);
        assert.doesNotMatch(html, /sp-inline-type|sp-beat-line/);
    }
    const withoutCue = serializeLines([{ name: '旧线', stage: '起线', when: '今天', agency: 'world', desc: '状态', next: '下一步' }]);
    for (const html of [feature.renderLines(withoutCue), feature.inlineHtml(withoutCue, true)]) assert.doesNotMatch(html, /sp-line-cues|取材角度|sp-line-vector-glyph/);
});

test('evolution audit accepts only the selected identities while retaining ticket and lock rules', () => {
    const old = [{ name: '活线', stage: '起线', pin: false }, { name: '锁线', stage: '起线', pin: true }];
    const ticket = id => ({ ticketId: `TICKET-${id}` });
    const continued = { name: '活线', stage: '延展' };
    const newborn = id => ({ name: `新${id}`, stage: '起线', ticketId: `TICKET-${id}` });
    assert.equal(auditLineEvolution({ previousLines: old, generatedLines: [continued, newborn(1)], freshTickets: [ticket(1)], intent: 'advance' }).ok, true);
    assert.equal(auditLineEvolution({ previousLines: old, generatedLines: [newborn(1)], freshTickets: [ticket(1)], intent: 'advance' }).ok, true, 'unselected old lines are neither backfilled nor treated as missing');
    assert.equal(auditLineEvolution({ previousLines: old, generatedLines: [{ name: '活线', stage: '收束' }, newborn(1), newborn(2)], freshTickets: [ticket(1), ticket(2)], intent: 'advance' }).ok, true);
    assert.equal(auditLineEvolution({ previousLines: old, generatedLines: [continued, { name: '锁线', stage: '淡出' }], freshTickets: [], intent: 'advance' }).ok, true, 'a returned pinned identity remains tolerated and locally overridden');
    assert.equal(auditLineEvolution({ previousLines: old, generatedLines: [continued, { name: '锁线', stage: '淡出', ticketId: 'TICKET-1' }], freshTickets: [ticket(1)], intent: 'advance' }).reason, 'evolution-pinned-ticket');
    assert.equal(auditLineEvolution({ previousLines: [], generatedLines: [newborn(1)], freshTickets: [], intent: 'initial' }).reason, 'evolution-unknown-ticket');
    assert.equal(auditLineEvolution({ previousLines: [{ name: '旧', stage: '延展' }], generatedLines: [{ name: '旧', stage: '延展' }, { name: '旧', stage: '延展' }], intent: 'advance' }).reason, 'evolution-duplicate-old-line');
});

test('controller caps only a true first run, then allows count changes and zero while preserving locks', async () => {
    const widget = blocks => `<storylines_widget>\n${blocks.join('\n')}\n</storylines_widget>`;
    const run = async ({ name, savedValue, response, reroll = false }) => {
        let saved = savedValue; let committed = null; let drawn = 0; let context = null;
        const controller = createLinesGenerationController({
            owners: createTaskOwnerManager(), chatId: () => name, cacheKey: () => name,
            loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => saved,
            drawTickets: count => { drawn = count; return drawTickets(count, { seed: name }); }, vectorCapacity: 32,
            buildPrompt: (_raw, _travel, value) => { context = value; return 'test prompt'; },
            callApi: async () => response,
            commit: raw => { committed = raw; saved = { raw, ts: 2 }; }, runtime: { start() {}, finish() {} },
        });
        const result = await controller.run(false, reroll ? { reroll: true } : null);
        return { result, saved, committed, drawn, context };
    };
    const newBlocks = count => Array.from({ length: count }, (_, index) => `Line: 新线${index + 1}|起线|今天|world|false|false\nTicket: TICKET-${index + 1}\nDesc: 状态\nNext: 下一步`);

    const invalidNinth = 'Line: 坏第九条|起线|今天|world|false|false\nTicket: TICKET-999\nDesc: 超过八条\nNext: 此项不参与校验';
    const first = await run({ name: 'true-first-run', savedValue: null, response: widget([...newBlocks(8), invalidNinth]) });
    assert.equal(first.result.status, 'updated');
    assert.equal(first.drawn, 8);
    assert.equal(first.context.firstRun, true);
    assert.equal(parseLines(first.committed).length, 8, 'the ninth original block is ignored before validation and does not backfill');

    const savedEmpty = await run({ name: 'saved-empty', savedValue: { raw: '', ts: 1 }, response: widget(newBlocks(9)) });
    assert.equal(savedEmpty.result.status, 'updated');
    assert.equal(savedEmpty.drawn, 10, 'an existing empty record is subsequent and gets the normal seed plus two tickets');
    assert.equal(savedEmpty.context.firstRun, false);
    assert.equal(parseLines(savedEmpty.committed).length, 9, 'subsequent output has no total eight-line cap');
    assert.equal(parseLines(savedEmpty.committed)[8].cue, serializeVectorCue(savedEmpty.context.freshTickets[8]), 'the ninth saved line consumes the real ninth ticket');

    const existing = serializeLines(Array.from({ length: 8 }, (_, index) => ({ name: `旧线${index + 1}`, stage: '延展', when: '今天', agency: 'world', desc: '旧', next: '后续' })));
    const reroll = await run({ name: 'saved-reroll', savedValue: { raw: existing, ts: 1 }, response: widget(newBlocks(9)), reroll: true });
    assert.equal(reroll.result.status, 'updated');
    assert.equal(reroll.drawn, 10, 'manual reroll of a saved record follows subsequent sizing');
    assert.equal(reroll.context.firstRun, false);
    assert.equal(parseLines(reroll.committed).length, 9);
    assert.equal(parseLines(reroll.committed)[8].cue, serializeVectorCue(reroll.context.freshTickets[8]), 'manual reroll also binds the ninth real ticket');

    const zero = await run({ name: 'zero-lines', savedValue: { raw: existing, ts: 1 }, response: '<storylines_widget>\n  \n</storylines_widget>' });
    assert.equal(zero.result.status, 'updated');
    assert.equal(zero.committed, '', 'a valid closed empty widget commits the canonical empty raw string');

    const pinned = serializeLines([{ name: '人工锁线', stage: '延展', when: '今天', agency: 'world', pin: true, desc: '保留', next: '仍在' }, ...parseLines(existing)]);
    const zeroWithPin = await run({ name: 'zero-preserves-pin', savedValue: { raw: pinned, ts: 1 }, response: '<storylines_widget>\n\n</storylines_widget>' });
    assert.equal(zeroWithPin.result.status, 'updated');
    assert.deepEqual(parseLines(zeroWithPin.committed).map(line => line.name), ['人工锁线']);
    assert.equal(parseLines(zeroWithPin.committed)[0].pin, true);

    const badEmpty = await run({ name: 'bad-empty', savedValue: { raw: existing, ts: 1 }, response: '<storylines_widget>说明文字</storylines_widget>' });
    assert.equal(badEmpty.result.status, 'failed');
    assert.equal(badEmpty.committed, null, 'nonempty prose is not accepted as an empty result');
});

test('controller sizes terminal-only history as subsequent and preserves same-name pin queues', async () => {
    const terminal = serializeLines([{ name: '旧终态', type: '推进', stage: '收束', when: '今天', agency: 'world', desc: 'd', next: 'n' }]);
    let saved = { raw: terminal, ts: 1 }; let captured = null; let drawn = 0;
    const instance = createLinesGenerationController({ owners: createTaskOwnerManager(), chatId: () => 'terminal-only', cacheKey: () => 'terminal-only', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => saved, drawTickets: count => { drawn = count; return drawTickets(count, { seed: 'terminal-only' }); }, buildPrompt: (_raw, _travel, context) => { captured = context; return 'p'; }, callApi: async () => responseWithCount(1), commit: raw => { saved = { raw, ts: 2 }; }, runtime: { start() {}, finish() {} } });
    assert.equal((await instance.run()).status, 'updated'); assert.equal(captured.intent, 'advance'); assert.equal(drawn, AUTO_LINE_SEED_CAPACITY + 2); assert.equal(parseLines(saved.raw).length, 1);

    const sameResponse = '<storylines_widget>\nLine: 同名|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\nLine: 同名|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\n</storylines_widget>';
    for (const source of [
        [{ name: '同名', cue: 'lines-vector-v1:relation:mutual-probing|subject:survival-stability|timing:daily-gap', pin: false, adult: false }, { name: '同名', cue: null, pin: true, adult: true }],
        [{ name: '同名', cue: null, pin: true, adult: true }, { name: '同名', cue: 'lines-vector-v1:relation:mutual-probing|subject:survival-stability|timing:daily-gap', pin: false, adult: false }],
    ]) {
        const old = serializeLines(source.map(item => ({ ...item, type: '推进', stage: '筹备', level: '1', when: '今天', agency: 'world', desc: 'd', next: 'n' })));
        let current = { raw: old, ts: 1 };
        const c = createLinesGenerationController({ owners: createTaskOwnerManager(), chatId: () => 'same-name', cacheKey: () => 'same-name', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => current, drawTickets: count => drawTickets(count, { seed: 'same-name' }), buildPrompt: () => 'p', callApi: async () => sameResponse, commit: raw => { current = { raw, ts: 2 }; }, runtime: { start() {}, finish() {} } });
        const resultStatus = await c.run(); assert.equal(resultStatus.status, 'updated', resultStatus.error?.stack || JSON.stringify(resultStatus));
        const result = parseLines(current.raw); assert.equal(result.length, 2); const expected = [...source].sort((a, b) => Number(a.pin) - Number(b.pin)); assert.deepEqual(result.map(item => [item.pin, item.adult, item.cue]), expected.map(item => [item.pin, item.adult, item.cue]));
    }
});

test('controller preserves omitted same-name pinned lines after active identity matching', async () => {
    const cue = 'lines-vector-v1:relation:mutual-probing|subject:survival-stability|timing:daily-gap';
    const response = '<storylines_widget>\nLine: 同名|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\n</storylines_widget>';
    for (const source of [
        [{ name: '同名', cue, pin: false, adult: false }, { name: '同名', cue: null, pin: true, adult: true }],
        [{ name: '同名', cue: null, pin: true, adult: true }, { name: '同名', cue, pin: false, adult: false }],
    ]) {
        const old = serializeLines(source.map(item => ({ ...item, type: '推进', stage: '筹备', level: '1', when: '今天', agency: 'world', desc: 'd', next: 'n' })));
        let current = { raw: old, ts: 1 };
        const controller = createLinesGenerationController({ owners: createTaskOwnerManager(), chatId: () => 'omitted-pin', cacheKey: () => 'omitted-pin', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => current, drawTickets: count => drawTickets(count, { seed: 'omitted-pin' }), buildPrompt: () => 'p', callApi: async () => response, commit: raw => { current = { raw, ts: 2 }; }, runtime: { start() {}, finish() {} } });
        assert.equal((await controller.run()).status, 'updated');
        const result = parseLines(current.raw);
        assert.equal(result.length, 2);
        assert.deepEqual(result.map(item => [item.name, item.pin, item.adult, item.cue]), [['同名', false, false, cue], ['同名', true, true, null]]);
    }
});

test('controller restores distinct active and pinned identities when model omits pinned lines', async () => {
    const [cueActiveA, cuePinnedA, cueActiveB, cuePinnedB] = drawTickets(4, { seed: 'distinct-identities' }).map(serializeVectorCue);
    const source = [
        { name: '重复线', cue: cueActiveA, pin: false, adult: false },
        { name: '重复线', cue: cuePinnedA, pin: true, adult: true },
        { name: '重复线', cue: cueActiveB, pin: false, adult: true },
        { name: '重复线', cue: cuePinnedB, pin: true, adult: false },
    ];
    const old = serializeLines(source.map(item => ({ ...item, type: '推进', stage: '筹备', level: '1', when: '今天', agency: 'world', desc: 'd', next: 'n' })));
    const response = '<storylines_widget>\nLine: 重复线|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\nLine: 重复线|推进|筹备|1|今天|world|false|false\nDesc: d\nNext: n\n</storylines_widget>';
    let current = { raw: old, ts: 1 };
    const controller = createLinesGenerationController({ owners: createTaskOwnerManager(), chatId: () => 'duplicate-pin', cacheKey: () => 'duplicate-pin', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => current, drawTickets: count => drawTickets(count, { seed: 'duplicate-pin' }), buildPrompt: () => 'p', callApi: async () => response, commit: raw => { current = { raw, ts: 2 }; }, runtime: { start() {}, finish() {} } });
    assert.equal((await controller.run()).status, 'updated');
    const result = parseLines(current.raw);
    assert.equal(result.length, 4);
    assert.equal(result.filter(item => !item.pin).length, 2);
    assert.equal(result.filter(item => item.pin).length, 2);
    assert.deepEqual(result.filter(item => !item.pin).map(item => [item.cue, item.adult]), [
        [source[0].cue, false], [source[2].cue, true],
    ]);
    assert.deepEqual(result.filter(item => item.pin).map(item => [item.cue, item.adult]), [
        [source[1].cue, true], [source[3].cue, false],
    ]);
});

test('inline state separates active and settled lines while retaining settled cards', () => {
    const source = serializeLines([
        ...Array.from({ length: 7 }, (_, i) => ({ name: `活${i}`, type: '推进', stage: '起线', when: '今天', agency: 'world', desc: '状态', next: '下一步' })),
        ...Array.from({ length: 3 }, (_, i) => ({ name: `收${i}`, type: '推进', stage: '收束', when: '今天', agency: 'world', desc: '状态', next: '结束' })),
    ]);
    const state = inlineState(source);
    assert.equal(state.activeCount, 7); assert.equal(state.settledCount, 3); assert.equal(state.count, 10);
    assert.equal(state.lines.length, 10); assert.match(state.injectText, /活0/); assert.doesNotMatch(state.injectText, /收0/);
});
test('adult generation guidance remains internal and line host injection carries only materials', () => {
    assert.equal(adultPromptGuidance('off'), '');
    assert.match(adultPromptGuidance('mixed'), /成人追加合同/);
    assert.match(adultPromptGuidance('dominant'), /成人追加合同/);
    const injected = buildLinesInjection(activeLines(raw));
    assert.doesNotMatch(injected, /成人模式|成人主导模式|每条 Next|整张票|叙事尺度|剧情倾向/);
    assert.match(injected, /既成事实|待发生方向/);
});

test('concurrent generation entry is owned once and stale owner cannot commit', async () => {
    const owners = createTaskOwnerManager(); let calls = 0; let committed = 0; let release;
    const pending = new Promise(resolve => { release = resolve; });
    const env = { owners, chatId: () => 'chat', cacheKey: () => 'key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }), drawTickets: async () => drawTickets(1, { seed: 'concurrent' }), vectorCapacity: 8, buildPrompt: () => 'p', callApi: async () => { calls++; await pending; return freshRaw; }, commit: () => { committed++; }, runtime: { start() {}, finish() {} } };
    const first = createLinesGenerationController(env).run();
    const second = createLinesGenerationController(env).run();
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    const results = await Promise.all([first, second]);
    assert.equal(calls, 1, '并发入口最终只能让当前 owner 调用一次 API');
    assert.deepEqual(results.map(result => result.status), ['updated', 'skipped']);
    assert.equal(committed, 1, '第一轮必须保留 owner 并完成唯一提交');
});

test('cross-instance generation lease skips the second run for the same chat without aborting the first', async () => {
    let calls = 0; let release; let firstSignal = null;
    const pending = new Promise(resolve => { release = resolve; });
    const makeController = () => createLinesGenerationController({
        owners: createTaskOwnerManager(), chatId: () => 'shared-chat', cacheKey: () => 'shared-key',
        loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }),
        drawTickets: async () => drawTickets(1, { seed: 'cross-instance' }), vectorCapacity: 8, buildPrompt: () => 'p',
        callApi: async (_prompt, signal) => { calls++; firstSignal ||= signal; await pending; return freshRaw; },
        commit: () => {}, runtime: { start() {}, finish() {} },
    });
    const first = makeController().run();
    while (calls === 0) await new Promise(resolve => setImmediate(resolve));
    const second = await makeController().run();
    assert.deepEqual(second, { status: 'skipped', reason: 'busy' });
    assert.equal(calls, 1);
    assert.equal(firstSignal.aborted, false, '第二个实例不得中止第一轮请求');
    release();
    assert.equal((await first).status, 'updated');
});

test('cross-instance generation leases are isolated by chat id', async () => {
    let calls = 0; const releases = [];
    const makeController = chatId => createLinesGenerationController({
        owners: createTaskOwnerManager(), chatId: () => chatId, cacheKey: () => `${chatId}-key`,
        loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }),
        drawTickets: async () => drawTickets(1, { seed: chatId }), vectorCapacity: 8, buildPrompt: () => 'p',
        callApi: async () => { calls++; await new Promise(resolve => releases.push(resolve)); return freshRaw; },
        commit: () => {}, runtime: { start() {}, finish() {} },
    });
    const first = makeController('lease-chat-a').run();
    const second = makeController('lease-chat-b').run();
    while (calls < 2) await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2, '不同 chat 必须能各自进入 API');
    releases.splice(0).forEach(resolve => resolve());
    assert.deepEqual((await Promise.all([first, second])).map(result => result.status), ['updated', 'updated']);
});

test('feature abort releases a hanging generation lease and stale completion cannot clear the next run', async () => {
    const owners = createTaskOwnerManager(); let saved = { raw: '', ts: 1 }; let calls = 0; let resolveOld; let resolveNew;
    const effects = [];
    const feature = createLinesFeature({
        owners, chatId: () => 'abort-lease-chat', cacheKey: () => 'abort-lease-key', dayAnchor: () => null,
        isPanelActive: () => true, loading: label => `loading:${label}`, renderPanelDom: ({ body }) => effects.push(body),
        readSaved: () => saved, readRaw: () => saved.raw,
        writeStoreConfirmed: async (_key, value, { ownerGuard }) => { if (!ownerGuard()) return { ok: true, stale: true }; saved = value; return { ok: true, value }; },
        actionsEnv: { precheck: async () => ({ proceed: true }), silent: () => false, toast: message => effects.push(message) },
        generationEnv: {
            chatId: () => 'abort-lease-chat', cacheKey: () => 'abort-lease-key', loadConfig: () => ({ url: 'u', key: 'k' }),
            readSaved: () => saved, drawTickets: () => drawTickets(1, { seed: `abort-lease-${calls}` }), vectorCapacity: 8,
            buildPrompt: () => 'p',
            callApi: async () => { calls++; if (calls === 1) return new Promise(resolve => { resolveOld = resolve; }); return new Promise(resolve => { resolveNew = resolve; }); },
        },
    });
    const oldRun = feature.advance();
    while (!resolveOld) await new Promise(resolve => setImmediate(resolve));
    assert.equal(feature.runtime.busy, true);
    assert.equal(feature.runtime.label, '正在组织请求材料…');
    feature.abortGeneration({ restore: false, reason: 'manual-abort' });
    assert.equal(feature.runtime.busy, false);
    const nextRun = feature.advance();
    while (!resolveNew) await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2, 'abort 后同聊天应立即取得新 lease 并进入第二次 API');
    resolveOld(freshRaw);
    assert.equal((await oldRun).status, 'cancelled');
    assert.equal(feature.runtime.busy, true, '旧任务 finally 不得结束新 owner 的可见忙态');
    assert.deepEqual(await feature.generation.run(), { status: 'skipped', reason: 'busy' }, '旧 finally 不得删除新任务持有的 lease');
    resolveNew(freshRaw);
    assert.equal((await nextRun).status, 'updated');
    const committed = saved.raw;
    assert.equal(calls, 2);
    assert.equal(saved.raw, committed, '旧任务迟到成功不能覆盖新提交');
    assert.equal(feature.runtime.busy, false, '旧 finally 不得改变新任务运行态');
    assert.ok(effects.some(body => String(body).includes('正在组织请求材料') || String(body).includes('正在准备线素材')));
});

test('missing newborn ticket remains as escaped top-of-panel feedback without changing the saved lines', async () => {
    const owners = createTaskOwnerManager();
    let chatId = 'failure-feedback-chat';
    let panelOpen = true;
    let saved = { raw: '', ts: 1 };
    let apiCalls = 0;
    let rejectLateApi;
    let writes = 0;
    const rendered = [];
    const toasts = [];
    const missingTicket = freshRaw.replace('Ticket: TICKET-1\n', '');
    const feature = createLinesFeature({
        owners, chatId: () => chatId, cacheKey: () => 'failure-feedback-key', dayAnchor: () => null,
        isPanelActive: () => panelOpen, loading: label => `<div>loading ${label}</div>`, empty: () => '<div>empty-state</div>',
        escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
        renderPanelDom: ({ body }) => rendered.push(body),
        readSaved: () => saved, readRaw: () => saved.raw,
        writeStoreConfirmed: async (_key, value, { ownerGuard }) => {
            writes++;
            if (!ownerGuard()) return { ok: true, stale: true };
            saved = value;
            return { ok: true, commitState: 'confirmed', value };
        },
        actionsEnv: { precheck: async () => ({ proceed: true }), silent: () => false, toast: message => toasts.push(message) },
        generationEnv: {
            chatId: () => chatId, cacheKey: () => 'failure-feedback-key', loadConfig: () => ({ url: 'u', key: 'k' }),
            readSaved: () => saved, drawTickets: () => drawTickets(1, { seed: `failure-feedback-${apiCalls}` }), vectorCapacity: 8,
            buildPrompt: () => 'synthetic prompt', callApi: async () => {
                apiCalls++;
                if (apiCalls === 3) return new Promise((_resolve, reject) => { rejectLateApi = reject; });
                return apiCalls === 4 ? freshRaw : missingTicket;
            },
            fail: (_error, options) => { if (!options.silent) toasts.push('existing failure notification'); },
        },
    });

    assert.deepEqual(await feature.advance(), { status: 'failed', reason: 'evolution-newborn-missing-ticket' });
    assert.equal(writes, 0);
    assert.equal(saved.raw, '', 'rejected output leaves the previous empty state untouched');
    assert.equal(feature.runtime.busy, false, 'the normal cleanup ends the spinner');
    assert.match(rendered.at(-1), /^<div class="sp-cfg-hint sp-lines-generation-failure" role="status">上次生成失败：模型漏写了新线的来源编号。/);
    assert.match(rendered.at(-1), /<div>empty-state<\/div>/, 'failure feedback is prepended without replacing the existing empty state');
    assert.equal(toasts.at(-1), 'existing failure notification', 'the pre-existing failure callback still runs');

    panelOpen = false; feature.refreshPanel();
    panelOpen = true; feature.refreshPanel();
    assert.match(rendered.at(-1), /模型漏写了新线的来源编号/, 'closing and reopening the panel preserves this chat-run feedback');

    const silentFailure = await feature.generation.run(true);
    assert.deepEqual(silentFailure, { status: 'failed', reason: 'evolution-newborn-missing-ticket' });
    assert.match(rendered.at(-1), /模型漏写了新线的来源编号/, 'silent automatic failures retain the same panel hint');
    assert.equal(toasts.length, 1, 'silent failure does not add a toast');

    const staleRun = feature.generation.run(true);
    while (!rejectLateApi) await new Promise(resolve => setImmediate(resolve));
    feature.abortGeneration({ restore: false, reason: 'manual-abort' });
    assert.doesNotMatch(rendered.at(-1), /上次生成失败/, 'abort clears the previous session hint');
    assert.equal((await feature.generation.run(false)).status, 'updated', 'the aborted lease is available to the next attempt');
    rejectLateApi(new Error('synthetic late failure'));
    assert.equal((await staleRun).status, 'cancelled');
    assert.equal(writes, 1);
    assert.doesNotMatch(rendered.at(-1), /上次生成失败/, 'a successful new run clears stale failure feedback');
    chatId = 'next-chat'; owners.nextChatRevision(); feature.onChatChanged({ lastSeen: -1 }); feature.refreshPanel();
    assert.doesNotMatch(rendered.at(-1), /上次生成失败/, 'chat change clears session-only feedback');
});

test('panel-closed manual advance still gives a light busy hint while preflight waits', async () => {
    let releasePreflight; const toasts = [];
    const feature = createLinesFeature({
        chatId: () => 'closed-panel-busy-chat', dayAnchor: () => null, isPanelActive: () => false,
        actionsEnv: {
            silent: () => true,
            toast: message => toasts.push(message),
            precheck: () => new Promise(resolve => { releasePreflight = resolve; }),
        },
    });
    const first = feature.advance();
    while (!releasePreflight) await new Promise(resolve => setImmediate(resolve));
    assert.equal(feature.runtime.busy, true);
    await feature.advance();
    assert.deepEqual(toasts, ['线仍在准备或生成中，请稍后再试']);
    releasePreflight({ proceed: false });
    await first;
});

test('line request survives participant drift while explicit task replacement still wins', async () => {
    let participant = { boundaryEpoch: 0, chatId: 'identity-chat', userName: 'A', charName: 'A' };
    let releaseDraw; let apiCalls = 0;
    const identityOwners = createTaskOwnerManager();
    const identityController = createLinesGenerationController({
        owners: identityOwners, chatId: () => 'identity-chat', participantIdentity: () => participant,
        sameParticipantIdentity: (a, b) => JSON.stringify(a) === JSON.stringify(b), contextSnapshot: () => ({ chat: [], name1: 'A', name2: 'A' }),
        cacheKey: () => 'identity-key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }),
        drawTickets: () => new Promise(resolve => { releaseDraw = () => resolve(drawTickets(1, { seed: 'identity' })); }), vectorCapacity: 8,
        buildPrompt: () => 'p', callApi: async () => { apiCalls++; return freshRaw; }, commit: () => {}, runtime: { start() {}, finish() {} },
    });
    const identityRun = identityController.run();
    await new Promise(resolve => setImmediate(resolve)); participant = { ...participant, userName: 'B' }; releaseDraw();
    assert.equal((await identityRun).status, 'updated'); assert.equal(apiCalls, 1);

    const oldOwners = createTaskOwnerManager(); const newOwners = createTaskOwnerManager(); newOwners.nextChatRevision();
    let releaseOld; let leaseCalls = 0; let oldCommits = 0; let newCommits = 0;
    const base = owners => ({ owners, chatId: () => 'same-chat-revision', cacheKey: () => 'key', loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => ({ raw: '', ts: 1 }), drawTickets: () => drawTickets(1, { seed: 'revision' }), vectorCapacity: 8, buildPrompt: () => 'p', runtime: { start() {}, finish() {} } });
    const oldRun = createLinesGenerationController({ ...base(oldOwners), callApi: async () => { leaseCalls++; await new Promise(resolve => { releaseOld = resolve; }); return freshRaw; }, commit: () => { oldCommits++; } }).run();
    while (!releaseOld) await new Promise(resolve => setImmediate(resolve));
    oldOwners.nextChatRevision(); oldOwners.invalidateAll();
    const freshRun = await createLinesGenerationController({ ...base(newOwners), callApi: async () => { leaseCalls++; return freshRaw; }, commit: () => { newCommits++; } }).run();
    assert.equal(freshRun.status, 'updated'); assert.equal(newCommits, 1); assert.equal(leaseCalls, 2);
    releaseOld(); assert.equal((await oldRun).status, 'cancelled'); assert.equal(oldCommits, 0);
});

function automaticLinesFeature(status, { mode = 'turns' } = {}) {
    const toasts = []; let calls = 0;
    const feature = createLinesFeature({
        runtime: { busy: false },
        generation: { run: async () => { calls++; return { status }; } },
        pluginEnabled: () => true,
        getSettings: () => ({ linesEnabled: true, notifyMode: 'full' }),
        getMode: () => mode,
        getInterval: () => 1,
        loadConfig: () => ({ url: 'u', key: 'k' }),
        chatId: () => 'feature-chat',
        chat: () => [{ is_user: false, is_system: false, mes: '正文' }],
        floorSignature: () => 'sig',
        swipeId: () => 0,
        toast: value => toasts.push(value),
        dayAnchor: () => '1-1',
        dayAdvance: ({ dayAnchor, previousDay }) => ({ shouldAdvance: dayAnchor !== previousDay }),
    });
    return { feature, toasts, calls: () => calls };
}

const retirementRaw = lines => serializeLines(lines.map(line => ({
    when: '今天', agency: 'world', stall: false, desc: `${line.name}状态`, next: `${line.name}下一步`, ...line,
})));

function terminalRetirementFeature({ raw, mode = 'manual', interval = 9, status = 'failed', save = async value => ({ ok: true, value }) } = {}) {
    let saved = { raw, ts: 10 }; let chatId = 'retire-chat'; let epoch = 1; let chat = [{ is_user: false, is_system: false, mes: '正文' }];
    const writes = []; const cached = []; const effects = []; let calls = 0;
    const feature = createLinesFeature({
        runtime: { busy: false, cache: value => cached.push(value) }, pluginEnabled: () => true,
        getSettings: () => ({ linesEnabled: true, notifyMode: 'off' }), getMode: () => mode, getInterval: () => interval,
        chatId: () => chatId, boundaryEpoch: () => epoch, cacheKey: () => 'retire-key', chat: () => chat,
        dayAnchor: () => '1-1', dayAdvance: ({ dayAnchor, previousDay }) => ({ shouldAdvance: dayAnchor !== previousDay }),
        readSaved: () => saved, readRaw: () => saved.raw, floorSignature: () => 'sig', loadConfig: () => ({ url: 'u', key: 'k' }), swipeId: () => 0,
        writeStoreConfirmed: async (key, value, options) => {
            writes.push({ key, value });
            const before = { raw: saved.raw, ts: saved.ts };
            const result = await save(value, options);
            if (result?.ok === true && !result.stale) {
                if (!options.ownerGuard() || saved.raw !== before.raw || saved.ts !== before.ts) return { ...result, stale: true };
                saved = value;
                if (!options.ownerGuard()) { saved = before; return { ...result, stale: true }; }
            }
            return result;
        },
        generation: { run: async () => { calls++; return { status }; } },
        refreshInlineWindow: () => effects.push('inline'), freezeSnapshot: () => effects.push('freeze'),
    });
    return {
        feature, writes, cached, effects, calls: () => calls, saved: () => saved,
        addFloor: mes => { chat = [...chat, { is_user: false, is_system: false, mes }]; return chat.length - 1; },
        switchChat: () => { chatId = 'other-chat'; epoch++; },
    };
}

test('a new normal AI floor retires only prior unlocked terminal lines before any optional advance', async () => {
    const source = retirementRaw([
        { name: '活线', stage: '延展' }, { name: '完成线', stage: '收束' },
        { name: '淡出线', stage: '淡出' }, { name: '锁定终线', stage: '收束', pin: true },
    ]);
    for (const mode of ['manual', 'turns', 'days']) {
        const harness = terminalRetirementFeature({ raw: source, mode, interval: 99 });
        assert.equal(harness.feature.onMessageReceived({ messageId: 0, type: 'normal' }), true);
        await harness.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
        await harness.feature.awaitAutoAdvances();
        assert.deepEqual(parseLines(harness.saved().raw).map(line => line.name), ['活线', '锁定终线'], mode);
        assert.equal(harness.writes.length, 1, mode);
        assert.equal(harness.cached.at(-1), harness.saved().raw, mode);
        assert.equal(harness.calls(), 0, `${mode} 未触发推进时不应额外调用 AI`);
    }
});

test('terminal retirement stays removed on API failure, keeps new terminal until the following floor, and writes empty raw', async () => {
    const oldTerminal = retirementRaw([{ name: '旧终线', stage: '收束' }]);
    const harness = terminalRetirementFeature({ raw: oldTerminal, mode: 'turns', interval: 1, status: 'failed' });
    harness.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await harness.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await harness.feature.awaitAutoAdvances();
    assert.equal(harness.saved().raw, '');
    assert.equal(harness.calls(), 1);
    assert.equal(harness.feature.onMessageReceived({ messageId: 0, type: 'normal' }), false);
    await harness.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    assert.equal(harness.writes.length, 1, '同楼重复渲染不得重复清理');

    harness.saved().raw = retirementRaw([{ name: '本轮新终线', stage: '淡出' }]);
    const next = harness.addFloor('下一楼');
    assert.equal(harness.feature.onMessageReceived({ messageId: next, type: 'normal' }), true);
    assert.match(harness.saved().raw, /本轮新终线/, '本轮刚结束者在下一楼确认前仍保留');
    await harness.feature.onCharacterRendered({ messageId: next, type: 'normal' });
    assert.equal(harness.saved().raw, '');
});

test('suppressed, failed-save, and switched-chat floors never fake terminal retirement', async () => {
    const source = retirementRaw([{ name: '应保留终线', stage: '收束' }]);
    const suppressed = terminalRetirementFeature({ raw: source });
    suppressed.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await suppressed.feature.onCharacterRendered({ messageId: 0, type: 'normal', autoSuppressed: true });
    assert.equal(suppressed.writes.length, 0);
    assert.equal(suppressed.saved().raw, source);

    const failed = terminalRetirementFeature({ raw: source, save: async () => ({ ok: false }) });
    failed.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await failed.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    assert.equal(failed.saved().raw, source);
    assert.deepEqual(failed.cached, []);

    let release;
    const switched = terminalRetirementFeature({ raw: source, save: () => new Promise(resolve => { release = () => resolve({ ok: true }); }) });
    switched.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    const rendering = switched.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await new Promise(resolve => setImmediate(resolve));
    switched.switchChat(); release(); await rendering;
    assert.equal(switched.saved().raw, source);
    assert.deepEqual(switched.cached, []);
    assert.equal(switched.calls(), 0);

    const reroll = terminalRetirementFeature({ raw: source });
    reroll.feature.onGenerationStarted({ genType: 'regenerate' });
    assert.equal(reroll.feature.onMessageReceived({ messageId: 0, type: 'normal' }), false);
    await reroll.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await reroll.feature.onSwiped({ mesId: 0, info: { pendingGeneration: false, nextSwipeId: 1 } });
    assert.equal(reroll.writes.length, 0, '同楼 regenerate/swipe 不得被当成新楼清理');
});

test('a same-chat edit while confirmed retirement waits makes the old cleanup stale', async () => {
    const source = retirementRaw([{ name: '旧终线', stage: '收束' }]);
    let release;
    const harness = terminalRetirementFeature({ raw: source, save: () => new Promise(resolve => { release = () => resolve({ ok: true }); }) });
    harness.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    const rendering = harness.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await new Promise(resolve => setImmediate(resolve));
    harness.saved().raw = retirementRaw([{ name: '用户编辑后的活线', stage: '延展' }]);
    harness.saved().ts = 11;
    release(); await rendering;
    assert.deepEqual(parseLines(harness.saved().raw).map(line => line.name), ['用户编辑后的活线']);
    assert.deepEqual(harness.cached, []);
});

test('automatic line success toast is emitted only for an updated generation result', async () => {
    for (const status of ['failed', 'cancelled', 'skipped', 'updated']) {
        const harness = automaticLinesFeature(status);
        assert.equal(harness.feature.onMessageReceived({ messageId: 0, type: 'normal' }), true);
        await harness.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
        await harness.feature.awaitAutoAdvances();
        assert.equal(harness.calls(), 1);
        assert.equal(harness.toasts.filter(value => /线已随剧情自动推进/.test(value)).length, status === 'updated' ? 1 : 0, status);
    }
});

test('automatic generation can add a new line after eight existing lines', async () => {
    const oldLines = Array.from({ length: 8 }, (_, index) => ({
        name: `旧线${index + 1}`, stage: '延展', when: '今天', agency: 'world', stall: false, pin: false,
        desc: '已有状态', next: '既有下一步',
    }));
    const saved = { raw: serializeLines(oldLines), ts: 7 };
    const originalRaw = saved.raw;
    const chat = [{ is_user: false, is_system: false, mes: '新剧情楼' }];
    const panelBodies = []; const toasts = []; let calls = 0; let writes = 0;
    const feature = createLinesFeature({
        pluginEnabled: () => true,
        getSettings: () => ({ linesEnabled: true, notifyMode: 'off' }),
        getMode: () => 'turns', getInterval: () => 1, isPanelActive: () => true,
        chatId: () => 'capacity-feedback-chat', boundaryEpoch: () => 1, cacheKey: () => 'capacity-feedback-key',
        chat: () => chat, contextSnapshot: () => ({ chat: chat.map(message => ({ ...message })) }),
        floorSignature: id => `${id}:${chat[id]?.mes || ''}`, swipeId: () => 0,
        loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => saved, readRaw: () => saved.raw,
        writeStoreConfirmed: async (_key, value) => { writes++; saved.raw = value.raw; saved.ts = value.ts; return { ok: true, commitState: 'confirmed' }; },
        renderPanelDom: ({ body }) => panelBodies.push(body), toast: message => toasts.push(message),
        generationEnv: {
            chatId: () => 'capacity-feedback-chat', boundaryEpoch: () => 1,
            floorSignature: id => `${id}:${chat[id]?.mes || ''}`, cacheKey: () => 'capacity-feedback-key',
            contextSnapshot: () => ({ chat: chat.map(message => ({ ...message })) }),
            loadConfig: () => ({ url: 'u', key: 'k' }), readSaved: () => saved,
            drawTickets: count => drawTickets(count, { seed: 'capacity-feedback' }), vectorCapacity: 8,
            buildPrompt: () => 'synthetic prompt',
            callApi: async () => {
                calls++;
                const oldBlocks = oldLines.map(line => `Line: ${line.name}|延展|今天|world|false|false\nDesc: 新状态\nNext: 下一步`);
                return `<storylines_widget>\n${[...oldBlocks, 'Line: 新增第九线|起线|今天|world|false|false\nTicket: TICKET-1\nDesc: 候选状态\nNext: 候选下一步'].join('\n')}\n</storylines_widget>`;
            },
        },
    });
    feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await feature.awaitAutoAdvances();

    assert.equal(calls, 1);
    assert.equal(writes, 1, 'the old-line-first converged result is persisted once');
    const committed = parseLines(saved.raw);
    assert.equal(committed.length, 9);
    assert.deepEqual(committed.map(line => line.name), [...oldLines.map(line => line.name), '新增第九线']);
    assert.equal(committed.filter(line => line.desc === '新状态').length, 8);
    assert.notEqual(saved.raw, originalRaw);
    assert.equal(panelBodies.some(body => /活线容量/.test(body)), false);
    assert.equal(toasts.length, 0, 'silent notification mode suppresses toast, not the panel failure hint');
});

test('automatic lines accept only new normal floors and reject continuation or other generation types', async () => {
    for (const type of ['normal']) {
        const harness = automaticLinesFeature('updated');
        assert.equal(harness.feature.onMessageReceived({ messageId: 0, type }), true, type);
        await harness.feature.onCharacterRendered({ messageId: 0, type });
        await harness.feature.awaitAutoAdvances();
        assert.equal(harness.calls(), 1, type);
    }

    for (const type of ['continue', 'appendFinal', 'swipe', 'regenerate', 'quiet', 'impersonate', 'command', 'extension']) {
        const harness = automaticLinesFeature('updated');
        assert.equal(harness.feature.onMessageReceived({ messageId: 0, type }), false, type);
        await harness.feature.onCharacterRendered({ messageId: 0, type });
        await harness.feature.awaitAutoAdvances();
        assert.equal(harness.calls(), 0, type);
    }
});

test('manual and automatic advance use player context and commit terminal output in one request', async () => {
    for (const automatic of [false, true]) {
        const chat = [{ is_user: true, mes: '我把信交给了警卫。' }, { mes: '警卫签收，委托完成。' }];
        let mode = 'turns';
        let saved = { raw: retirementRaw([{ name: '交信委托', stage: '延展' }, { name: '人工锁线', stage: '延展', pin: true }]), ts: 1 };
        const calls = [];
        const feature = createLinesFeature({
            pluginEnabled: () => true, getSettings: () => ({ linesEnabled: true, notifyMode: 'off' }),
            getMode: () => mode, getInterval: () => 1,
            chatId: () => 'terminal-evidence', cacheKey: () => 'line-key', chat: () => chat,
            floorSignature: id => chat[id]?.mes, contextSnapshot: () => ({ chat: structuredClone(chat) }),
            loadConfig: () => ({ url: 'fixture', key: 'fixture' }), readSaved: () => saved, readRaw: () => saved.raw,
            writeStoreConfirmed: async (_key, value) => { saved = value; return { ok: true, commitState: 'local-applied' }; },
            actionsEnv: { precheck: () => ({ proceed: true }) },
            generationEnv: {
                chatId: () => 'terminal-evidence', loadConfig: () => ({ url: 'fixture', key: 'fixture' }),
                readSaved: () => saved, drawTickets: () => [], vectorCapacity: 8, buildPrompt: () => 'fixture',
                callApi: async (_prompt, _signal, options, _identity, snapshot) => {
                    calls.push([options.includeLinePlayerContext, snapshot.chat[0].mes]);
                    return '<storylines_widget>\nLine: 交信委托|已结案|今日|world|false|false\nDesc: 玩家递交信件，警卫已签收\n</storylines_widget>';
                },
            },
        });
        if (automatic) {
            assert.equal(feature.onMessageReceived({ messageId: 1, type: 'normal' }), true);
            await feature.onCharacterRendered({ messageId: 1 });
            await feature.awaitAutoAdvances();
        } else {
            assert.equal((await feature.advance()).status, 'updated');
        }
        assert.deepEqual(calls, [[true, '我把信交给了警卫。']]);
        assert.deepEqual(parseLines(saved.raw).map(line => [line.name, line.stage, line.pin]), [
            ['交信委托', '收束', false], ['人工锁线', '延展', true],
        ]);
        mode = 'manual';
        chat.push({ mes: '下一个正常回复' });
        assert.equal(feature.onMessageReceived({ messageId: 2, type: 'normal' }), true);
        await feature.onCharacterRendered({ messageId: 2 });
        assert.deepEqual(parseLines(saved.raw).map(line => line.name), ['人工锁线']);
        assert.equal(calls.length, 1);
    }
});

test('date aftermath uses the generation result and repeated same-floor CMR does not call the API twice', async () => {
    const failed = automaticLinesFeature('failed', { mode: 'days' });
    failed.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await failed.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await failed.feature.onDateAftermath({ chatId: 'feature-chat', messageId: 0, day: '1-2' });
    await failed.feature.awaitAutoAdvances();
    assert.equal(failed.calls(), 1);
    assert.equal(failed.toasts.some(value => /线已随剧情自动推进/.test(value)), false);

    const replay = automaticLinesFeature('updated');
    replay.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await replay.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    await replay.feature.awaitAutoAdvances();
    await replay.feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    assert.equal(replay.calls(), 1, '同楼 CMR 重放不得再次生成');
    assert.equal(replay.toasts.filter(value => /线已随剧情自动推进/.test(value)).length, 1);
});

function productionCharacterListener(source, linesFeature) {
    const listener = source.match(/_stListeners\.char\s*=\s*(async\s*)?\(messageId, type\)\s*=>\s*\{([\s\S]*?)\n\s*\};/);
    assert.ok(listener, 'production CMR listener is present');
    const body = listener[2];
    return new Function('pluginEnabled', 'coordinateRuntime', 'scheduleForChatBoundary', 'syncLatestAlmanacBlock', 'syncLatestScheduleBlock', 'getSettings', 'isAutomationSuppressed', 'AUTOMATION_MODULES', 'linesFeature',
        `return ${listener[1] ? 'async ' : ''}function(messageId, type) {${body}\n}`)(
        () => true,
        { feature: { onCharacterRendered() {}, scanButtons() {} } },
        (callback, delay) => setTimeout(callback, delay),
        () => {}, () => {}, () => ({ linesEnabled: true }), () => false, { LINES: 'lines' }, linesFeature,
    );
}

test('production CMR listener serializes date aftermath after asynchronous terminal retirement', async () => {
    const index = await fs.readFile(fileURLToPath(new URL('../../index.js', import.meta.url)), 'utf8');
    const source = retirementRaw([{ name: '旧终线', stage: '收束' }]);
    let release; const harness = terminalRetirementFeature({
        raw: source, mode: 'days', save: () => new Promise(resolve => { release = () => resolve({ ok: true }); }),
    });
    harness.feature.onMessageReceived({ messageId: 0, type: 'normal' });
    const charListener = productionCharacterListener(index, harness.feature);
    let dateResult;
    const dispatch = (async () => {
        // The host EventEmitter awaits each listener in registration order.
        await charListener(0, 'normal');
        dateResult = await harness.feature.onDateAftermath({ chatId: 'retire-chat', messageId: 0, day: '1-2' });
    })();
    for (let turn = 0; !release && turn < 20; turn++) await new Promise(resolve => setTimeout(resolve, 1));
    if (release) release();
    await dispatch;
    assert.equal(harness.writes.length, 1, 'the preceding terminal retirement write must complete');
    assert.equal(dateResult, true, 'the real production listener must finish floor registration before date aftermath');
    assert.equal(harness.calls(), 1, 'the date change advances exactly once');
    assert.equal(await harness.feature.onDateAftermath({ chatId: 'retire-chat', messageId: 0, day: '1-2' }), false);
    assert.equal(harness.calls(), 1);
});

test('production CMR releases later listeners and commits local lines without waiting for host save', async () => {
    const index = await fs.readFile(fileURLToPath(new URL('../../index.js', import.meta.url)), 'utf8');
    let releaseModel; let calls = 0, writes = 0, hostSaveCalls = 0;
    let saved = { raw: '', ts: 1 }; const toasts = []; let panelBody = '';
    const hostSaveNeverSettles = new Promise(() => {});
    const feature = createLinesFeature({
        pluginEnabled: () => true,
        getSettings: () => ({ linesEnabled: true, notifyMode: 'full' }), getMode: () => 'turns', getInterval: () => 1,
        loadConfig: () => ({ url: 'u', key: 'k' }), chatId: () => 'serial-chat', cacheKey: () => 'serial-key',
        chat: () => [{ is_user: false, mes: '正文' }], readSaved: () => saved, readRaw: () => saved.raw,
        floorSignature: () => 'sig', swipeId: () => 0, toast: value => toasts.push(value),
        isPanelActive: () => true, renderPanelDom: ({ body }) => { panelBody = body; },
        writeStoreConfirmed: (_key, value, { ownerGuard, onPersistenceError }) => {
            writes++;
            assert.equal(ownerGuard(), true);
            saved = value;
            hostSaveCalls++;
            void hostSaveNeverSettles;
            queueMicrotask(() => onPersistenceError?.());
            return { ok: true, commitState: 'local-applied', value };
        },
        generationEnv: {
            chatId: () => 'serial-chat', boundaryEpoch: () => 0, floorSignature: () => 'sig', cacheKey: () => 'serial-key', loadConfig: () => ({ url: 'u', key: 'k' }),
            readSaved: () => saved, drawTickets: () => drawTickets(1, { seed: 'serial-cmr' }), vectorCapacity: 8,
            buildPrompt: () => 'synthetic prompt', callApi: () => {
                calls++; return new Promise(resolve => { releaseModel = () => resolve(freshRaw); });
            },
        },
    });
    feature.onMessageReceived({ messageId: 0, type: 'normal' });
    const charListener = productionCharacterListener(index, feature);
    let laterListenerRan = false;
    const dispatch = (async () => {
        await charListener(0, 'normal');
        laterListenerRan = true;
    })();
    for (let turn = 0; !releaseModel && turn < 20; turn++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof releaseModel, 'function', 'the real turns generation controller must start');
    assert.equal(calls, 1); assert.equal(writes, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(laterListenerRan, true, 'the host may continue while the model request is pending');
    releaseModel();
    await dispatch;
    await feature.awaitAutoAdvances();
    assert.equal(writes, 1); assert.equal(hostSaveCalls, 1);
    assert.match(saved.raw, /主线/);
    feature.renderBody('当前线');
    assert.match(panelBody, /上次生成后未确认云端保存/);
    assert.equal(feature.runtime.busy, false);
    feature.onMessageReceived({ messageId: 0, type: 'normal' });
    await feature.onCharacterRendered({ messageId: 0, type: 'normal' });
    assert.equal(calls, 1);
});

test('lines local apply keeps a visible refresh failure and does not retry generation', async () => {
    const owners = createTaskOwnerManager();
    const runtime = createLinesRuntime();
    const toasts = [];
    let saved = { raw: '', ts: 1 }, writes = 0, renders = 0, panelBody = '';
    const feature = createLinesFeature({
        owners, runtime, pluginEnabled: () => true, getSettings: () => ({ linesEnabled: true, notifyMode: 'full' }),
        chatId: () => 'ui-lines-chat', cacheKey: () => 'ui-lines-key', readSaved: () => saved, readRaw: () => saved.raw,
        toast: message => toasts.push(message), isPanelActive: () => true,
        renderPanelDom: ({ body }) => { renders++; if (writes && renders === 1) throw new Error('synthetic line renderer failure'); panelBody = body; },
        writeStoreConfirmed: (_key, value, { ownerGuard }) => { assert.equal(ownerGuard(), true); writes++; saved = value; return { ok: true, commitState: 'local-applied', value }; },
    });
    const owner = owners.create('lines-generation', { chatId: 'ui-lines-chat' });
    runtime.start(owner.controller);
    const result = await feature.commitGenerationResult(freshRaw, {
        silent: false, owner, commitBaseline: { raw: '', ts: 1, store: { raw: '', ts: 1 } },
    });
    assert.equal(result.ok, true);
    assert.equal(result.uiApplied, false);
    assert.match(result.uiError.message, /synthetic line renderer failure/);
    assert.equal(writes, 1);
    assert.match(saved.raw, /主线/);
    assert.ok(toasts.includes('内容已更新，界面刷新失败'));
    assert.match(panelBody, /内容已更新，界面刷新失败/);
});

function queuedLineFixture() {
    const chat = [], runs = [];
    const settings = { linesEnabled: true, notifyMode: 'off' };
    const runtime = createLinesRuntime();
    const firstController = new AbortController();
    let releaseFirst;
    const first = new Promise(resolve => { releaseFirst = resolve; });
    const feature = createLinesFeature({
        runtime, pluginEnabled: () => true, getSettings: () => settings,
        getMode: () => 'turns', getInterval: () => 1, loadConfig: () => ({ url: 'u', key: 'k' }),
        chatId: () => 'queue-chat', boundaryEpoch: () => 1, chat: () => chat,
        contextSnapshot: () => ({ chat: chat.map(item => ({ ...item })) }),
        floorSignature: id => `${id}:${chat[id]?.mes || ''}`, swipeId: () => 0,
        timeLimits: { totalMs: 10_000 },
        generation: { run: async (_silent, swipe, _travel, _preflight, _memory, trigger) => {
            runs.push({ swipe, trigger });
            if (runs.length === 1) {
                runtime.start(firstController);
                await first;
                runtime.finish(firstController);
            }
            return { status: 'updated' };
        } },
    });
    return { feature, settings, runs, releaseFirst, addFloor: async mes => {
        const messageId = chat.push({ is_user: false, mes }) - 1;
        feature.onMessageReceived({ messageId, type: 'normal' });
        await feature.onCharacterRendered({ messageId });
    } };
}

test('automatic CMR coalesces to the newest captured floor with its original deadline', async () => {
    const { feature, runs, releaseFirst, addFloor } = queuedLineFixture();
    await addFloor('楼一');
    await addFloor('楼二');
    await addFloor('楼三');
    assert.equal(runs.length, 1, 'the second task does not run concurrently');
    releaseFirst(); await feature.awaitAutoAdvances();
    assert.equal(runs.length, 2, 'only the latest pending floor is retained');
    assert.equal(runs[1].swipe.mesId, 2);
    assert.equal(runs[1].trigger.contextSnapshot.chat.length, 3, 'the queued task uses the receipt-time chat');
    assert.ok(runs[1].trigger.deadlineAt <= Date.now() + 10_000, 'deadline was captured before dequeue');
});

for (const mode of ['abort', 'disable']) test(`automatic CMR skips a pending floor after ${mode}`, async () => {
    const { feature, settings, runs, releaseFirst, addFloor } = queuedLineFixture();
    await addFloor('楼一');
    await addFloor('楼二');
    assert.equal(runs.length, 1);
    if (mode === 'abort') feature.abortGeneration({ restore: false, reason: 'manual-abort' });
    else settings.linesEnabled = false;
    releaseFirst(); await feature.awaitAutoAdvances();
    assert.equal(runs.length, 1, 'the pending floor must not start');
});

test('line deletion does not overwrite progression during confirmation', async () => {
    const raw = '<storylines_widget>\nLine: 甲|起线|早晨|world|false|false\nDesc: 原文\nNext: 等待\n</storylines_widget>';
    let saved = { raw, ts: 1 };
    const actions = createLinesActions({
        readSaved: () => saved,
        confirm: async () => { saved = { raw: raw.replace('原文', '新进展'), ts: 2 }; return true; },
        write: next => { saved = next; },
    });
    await actions.delete(0);
    assert.match(saved.raw, /新进展/);
});

test('旧线损坏记录不占可编辑编号，保留美元字面量', () => {
    const raw = '<storylines_widget>\nLine: 坏记录\nLine: 甲|起线|上午|world|false|false\nDesc: 保留\nLine: 乙|起线|上午|world|false|true\nDesc: 旧\n</storylines_widget>';
    const result = parseLines(editLineDescription(raw, 1, '$1 $&').raw);
    assert.equal(result[0].desc, '保留');
    assert.equal(result[1].desc, '$1 $&');
    assert.equal(result[1].pin, true);
});
