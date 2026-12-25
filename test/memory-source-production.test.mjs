import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { icon } from '../utils/icons.js';
import { fileURLToPath } from 'node:url';
import { selectVisibleChatHistory } from '../business/lines/history.js';
import { getSharedBodyWrappers } from '../utils/shared-body-wrappers.js';
import { captureQianQianJieHostIdentity, createQianQianJieMemoryAccess, QIANQIANJIE_BRIDGE_KEY } from '../business/memory/qianqianjie.js';
import { createSpaceFeature } from '../business/space/feature.js';
import { pointRawToken } from '../business/space/schema.js';
import { makeDiagnosticError } from '../api/diagnostics.js';
import { buildGenerationMemoryQuery } from '../runtime/generation-context.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(repo, 'index.js'), 'utf8');
const worldInfo = fs.readFileSync(path.join(repo, 'business/memory/world-info-context.js'), 'utf8');
const books = fs.readFileSync(path.join(repo, 'runtime/world-info-books.js'), 'utf8');
const worldSettings = fs.readFileSync(path.join(repo, 'ui/world-info-settings.js'), 'utf8');
function worldRegion(startMarker) {
    return region(startMarker, 'return { worldInfoGlobalScanData, buildWorldInfoContext };', worldInfo);
}
function region(startMarker, endMarker, sourceText = source) {
    const start = sourceText.indexOf(startMarker);
    const end = sourceText.indexOf(endMarker, start + startMarker.length);
    assert.ok(start >= 0 && end > start, `production region found: ${startMarker}`);
    return sourceText.slice(start, end);
}
function evaluate(text, expression, sandbox = {}) { return vm.runInNewContext(`${text}\n${expression}`, sandbox); }

const memorySetup = region('function createQianQianJieGenerationSnapshot(', 'function spConfirm(');
const indexHistory = region('function buildRecentGenerationHistory(ctx, historyLimit, opts = {}) {', 'function outlineWorldInfoTriggerText(history) {');
const buildMessagesRegion = region('async function buildMessages(ctx, prompt, userName, charName, historyLimit = 3, opts = {}) {', '// ─── Inject');
const externalReadRegion = region('async function _getMemTextRaw(opts = {}) {', '// 记忆源先按各自的召回规则选材');
const worldInfoContextRegion = worldRegion('async function buildWorldInfoContext(ctx, { triggerText');

function precheckHarness(result, { confirmed = true } = {}) {
    const titles = [];
    const funcs = evaluate(memorySetup, '({ memoryPreCheckConfirm, isConfirmedMemoryFallback })', {
        getSettings: () => ({ useDatabase: true, useAnima: false, useBaiBaiBook: false, useQianQianJie: false }),
        memorySourceEpoch: 1,
        databaseMemoryAccess: { result: async () => result },
        databaseMemoryDiagnostic: value => `数据库原因:${value.status}`,
        getDatabasePrimaryWorldbookName: () => '主书',
        spConfirm: async options => { titles.push(options.title); return confirmed; },
        safeDiagnosticLog: () => ({}), showToast() {}, memory: { getHealthReport() { throw new Error('unexpected built-in precheck'); } },
        console: { warn() {} },
    });
    return { ...funcs, titles };
}

function buildHarness({ getMemText, confirm = async () => true, settings = { useDatabase: true, useAnima: false, useBaiBaiBook: false, useQianQianJie: false }, qianQianJieGenerationSnapshotCurrent = () => false, almanacText = '' }) {
    const historyBuilder = evaluate(indexHistory, 'buildGenerationHistoryContext', {
        getSettings: () => ({ keepTags: '', extraTags: '' }),
        getWrapperSettings: () => getSharedBodyWrappers({}),
        selectVisibleChatHistory,
        substituteParams: value => String(value ?? ''),
        sanitizeGenerationContextText: value => String(value ?? ''),
        memory: { stripTags: value => String(value ?? '') },
    });
    const stale = Object.assign(new Error('stale'), { diagnosticCode: 'memory-stale' });
    return evaluate(buildMessagesRegion, 'buildMessages', {
        buildGenerationHistoryContext: historyBuilder,
        buildGenerationMemoryQuery,
        buildWorldInfoContext: async () => '',
        readCardExtras: () => ({ personaDesc: '', authorNote: '' }),
        getSettings: () => ({ ...settings, keepTags: '', extraTags: '' }),
        getAlmanacInjectText: () => almanacText, resolveAlmanacContextText: (opts, read) => opts.noAlmanac ? '' : read(), getCalDescInjectText: () => '',
        latestStoryClockPure: () => null, ALM_CHAT_SCAN_LIMIT: 100,
        sanitizeGenerationContextText: value => String(value ?? ''),
        isConfirmedMemoryFallback: snapshot => snapshot?.status === 'fallback-confirmed'
            && ['database', 'anima', 'bai-bai-book'].includes(snapshot.source),
        isMemoryReadSnapshot: snapshot => snapshot?.status === 'read-required'
            && ['database', 'anima', 'bai-bai-book'].includes(snapshot.source),
        qianQianJieGenerationSnapshotCurrent,
        makeDiagnosticError: () => stale,
        getMemText, spConfirm: confirm, DOMException,
    });
}

test('QQJ preflight defers topic reading until the actual generation question is known', async () => {
    const ctx = { chatId: 'chat-a', characters: [{ avatar: 'character-a.png' }], characterId: 0, userAvatar: 'persona-a.png', chat: [{ is_user: false, mes: '近期在书店整理来信。' }] };
    const participant = { chatId: 'chat-a', characterId: 0, characterKey: 'character-a.png', personaKey: 'persona-a.png', userName: '用户', charName: '角色' };
    const hostIdentity = { hostChatId: 'chat-a', characterLocator: 'character-a.png', personaLocator: 'persona-a.png' };
    const reads = []; let promptReads = 0;
    const bridge = {
        schemaVersion: 1, kind: 'qqj-public-memory-bridge',
        getStatus: () => ({ status: 'ready', identity: hostIdentity }),
        getPeopleSnapshot: () => ({ status: 'ready', identity: hostIdentity, people: { status: 'ready', items: [{ entityId: 'u', displayName: '用户', specialRole: 'user' }, { entityId: 'c', displayName: '角色', specialRole: 'char' }] } }),
        getPromptSnapshot() { promptReads++; return { status: 'ready', identity: hostIdentity, prequel: { text: '' }, recall: { text: '无关的旧召回' } }; },
        readContext: async options => { reads.push(options); return { status: 'ready', identity: hostIdentity, routerText: options.query.includes('灯塔') ? '过去在灯塔约定来年重逢。' : '另一段往事', actors: [] }; },
    };
    const access = createQianQianJieMemoryAccess({ globalRef: { [QIANQIANJIE_BRIDGE_KEY]: bridge }, contextProvider: () => ctx, participantIdentityProvider: () => participant, sourceEpochProvider: () => 1, isSelected: () => true });
    const production = evaluate(memorySetup, '({ memoryPreCheckConfirm, qianQianJieGenerationSnapshotCurrent })', {
        QQJ_MEMORY_SNAPSHOT_VERSION: 2, memorySourceEpoch: 1,
        getSettings: () => ({ useQianQianJie: true }), getContext: () => ctx,
        captureParticipantIdentity: () => participant, sameParticipantIdentity: () => true,
        captureQianQianJieHostIdentity: () => hostIdentity, sameQianQianJieHostIdentity: () => true,
        qianQianJieMemoryAccess: access, qianQianJieMemoryDiagnostic: () => '记忆读取失败',
        spConfirm: async () => { throw new Error('preflight must not ask based on unrelated recall'); },
    });
    const operationToken = Symbol('generation');
    const preflight = await production.memoryPreCheckConfirm({ operationToken, contextSnapshot: ctx, participantIdentity: participant });
    assert.equal(preflight.proceed, true);
    assert.equal(promptReads, 0, 'latest prepared recall is not read');
    assert.equal(reads.length, 0, 'preflight does not read with an empty topic');
    const build = buildHarness({ getMemText: options => access.text(options), settings: { useQianQianJie: true }, qianQianJieGenerationSnapshotCurrent: production.qianQianJieGenerationSnapshotCurrent });
    const messages = await build(ctx, '过去灯塔的约定是什么？', '用户', '角色', 3, { memoryOperationToken: operationToken, memorySnapshot: preflight.memorySnapshot });
    const text = messages.map(message => message.content).join('\n');
    assert.equal(reads.length, 1); assert.ok(reads[0].query.includes('灯塔')); assert.ok(reads[0].query.includes('书店'));
    assert.equal(text.split('过去在灯塔约定来年重逢。').length - 1, 1);
    assert.ok(!text.includes('无关的旧召回')); assert.equal(promptReads, 0);
});

test('planning memory uses upcoming story facts and clean narrative while format instructions remain in the model request', async () => {
    const reads = [];
    const almanacText = '【当前剧情日期】3月21日\n【近期将至】\n- 还有7天：3月28日 林岚生日\n【全年其他重要日子】\n- 年末周年庆';
    const build = buildHarness({ almanacText, getMemText: async options => { reads.push(options); return '她已经告知生日。'; },
        settings: { useQianQianJie: true }, qianQianJieGenerationSnapshotCurrent: () => true });
    const ctx = { chat: [{ is_user: false, mes: '林岚和周宁正在书店商量周末。' }], characters: {} };
    const template = '输出格式、抽签票据、旧主题名称';
    const messages = await build(ctx, template, '林岚', '周宁', 3,
        { includeCurrentStoryTime: true, memorySnapshot: { source: 'qianqianjie', status: 'read-required' } });
    assert.equal(reads.length, 1); assert.match(reads[0].query, /林岚生日/);
    assert.doesNotMatch(reads[0].query, /输出格式|抽签票据|旧主题|年末周年庆/);
    assert.match(reads[0].recentText, /商量周末/);
    assert.equal(messages.at(-1).content, template);
});

test('planning without upcoming dates uses the actual narrative with the same selected memory source', async () => {
    const reads = [];
    const build = buildHarness({ getMemText: async options => { reads.push(options); return '相关旧事'; } });
    await build({ chat: [{ is_user: false, mes: '两人在码头核对来信。' }], characters: {} }, '创作格式模板', '林岚', '周宁', 3, { includeCurrentStoryTime: true });
    assert.equal(reads.length, 1); assert.equal(reads[0].query, '');
    assert.match(reads[0].recentText, /码头核对来信/);
});

test('QQJ topic-empty fallback confirms once, keeps six recent floors and does not reread', async () => {
    const chat = Array.from({ length: 7 }, (_, i) => ({ is_user: false, mes: `可见剧情${i}` }));
    const ctx = { chat, characters: {}, characterId: 0 }; let reads = 0, confirmations = 0;
    const build = buildHarness({ getMemText: async () => { reads++; return ''; }, confirm: async () => { confirmations++; return true; }, settings: { useQianQianJie: true }, qianQianJieGenerationSnapshotCurrent: () => true });
    const messages = await build(ctx, '未命中的往事', '用户', '角色', 3, { memorySnapshot: { source: 'qianqianjie', status: 'read-required' } });
    assert.equal(reads, 1); assert.equal(confirmations, 1); assert.equal(messages.filter(message => message.role === 'assistant').length, 6);
    assert.ok(!messages.map(message => message.content).join('\n').includes('可见剧情0'));
});

test('cancelling QQJ empty-topic fallback stops message construction', async () => {
    const build = buildHarness({ getMemText: async () => '', confirm: async () => false, settings: { useQianQianJie: true }, qianQianJieGenerationSnapshotCurrent: () => true });
    await assert.rejects(build({ chat: [], characters: {} }, '旧剧情', '用户', '角色', 3, { memorySnapshot: { source: 'qianqianjie', status: 'read-required' } }), error => error.name === 'AbortError');
});

test('database preflight distinguishes confirmed empty fallback from ready-then-read failure', async () => {
    const emptyRead = precheckHarness({ status: 'no-match', text: '' });
    const fallback = await emptyRead.memoryPreCheckConfirm({ operationToken: Symbol('request') });
    assert.equal(fallback.proceed, true);
    assert.equal(emptyRead.titles[0], '数据库记忆为空');
    assert.equal(emptyRead.isConfirmedMemoryFallback(fallback.memorySnapshot), true);

    const failedRead = precheckHarness({ status: 'worldbook-read-failed', text: '' });
    const consented = await failedRead.memoryPreCheckConfirm({});
    assert.equal(consented.proceed, true, '原确认仍允许本次改用最近聊天正文');
    assert.equal(failedRead.titles[0], '数据库记忆读取失败');
});

test('a confirmed external fallback uses six recent visible AI floors without rereading; ready source failure blocks dispatch', async () => {
    const emptyRead = precheckHarness({ status: 'empty-content', text: '' });
    const fallback = await emptyRead.memoryPreCheckConfirm({});
    let sourceReads = 0;
    const fallbackBuild = buildHarness({ getMemText: async () => { sourceReads++; throw new Error('must honor this request confirmation'); } });
    const chat = Array.from({ length: 8 }, (_, index) => ({ mes: `visible-${index}` }));
    const messages = await fallbackBuild({ chat, characters: {}, characterId: 0 }, 'prompt', '用户', '角色', 3, { memorySnapshot: fallback.memorySnapshot });
    assert.equal(sourceReads, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(messages.slice(1, -1).map(message => message.content))), ['visible-2', 'visible-3', 'visible-4', 'visible-5', 'visible-6', 'visible-7']);

    const statuses = [{ status: 'worldbook-read-failed', text: '' }];
    const readyPrecheck = precheckHarness({ status: 'ready', text: '预检时可用' });
    const ready = await readyPrecheck.memoryPreCheckConfirm({});
    assert.equal(ready.proceed, true);
    assert.equal(ready.memorySnapshot.status, 'read-required');
    const externalRead = evaluate(externalReadRegion, '_getMemTextRaw', {
        getSettings: () => ({ useDatabase: true }),
        databaseMemoryAccess: { result: async () => statuses.shift() },
        makeDiagnosticError: code => Object.assign(new Error(code), { diagnosticCode: code }),
        safeDiagnosticLog: () => ({}), console: { warn() {} },
    });
    let apiDispatches = 0;
    let dispatchedSource;
    const generate = async () => {
        await buildHarness({ getMemText: options => { dispatchedSource = options.source; return externalRead(options); } })({ chat, characters: {}, characterId: 0 }, 'prompt', '用户', '角色', 3, { memorySnapshot: ready.memorySnapshot });
        apiDispatches++;
    };
    await assert.rejects(generate(), error => error.diagnosticCode === 'memory-read');
    assert.equal(dispatchedSource, 'database');
    assert.equal(apiDispatches, 0);
});

test('official external success-empty stays empty, while Anima and 柏宝书 read exceptions propagate', async () => {
    const readDatabase = status => evaluate(externalReadRegion, '_getMemTextRaw', {
        getSettings: () => ({ useDatabase: true }), databaseMemoryAccess: { result: async () => status },
        makeDiagnosticError: code => Object.assign(new Error(code), { diagnosticCode: code }),
        safeDiagnosticLog: () => ({}), console: { warn() {} },
    });
    assert.equal(await readDatabase({ status: 'empty-content', text: '' })(), '');
    await assert.rejects(readDatabase({ status: 'invalid-response', text: '' })(), error => error.diagnosticCode === 'memory-read');

    const anima = evaluate(externalReadRegion, '_getMemTextRaw', {
        getSettings: () => ({ useAnima: true }), getAnimaMemText: async () => { throw new Error('read'); },
        makeDiagnosticError: code => Object.assign(new Error(code), { diagnosticCode: code }),
        safeDiagnosticLog: () => ({}), console: { warn() {} },
    });
    await assert.rejects(anima(), error => error.diagnosticCode === 'memory-read');

    const bbb = evaluate(externalReadRegion, '_getMemTextRaw', {
        getSettings: () => ({ useBaiBaiBook: true }),
        globalThis: { STBaiBaiBook: { getInjectedHistory() { throw new Error('read'); } } },
        getMemText() {}, makeDiagnosticError: code => Object.assign(new Error(code), { diagnosticCode: code }),
        safeDiagnosticLog: () => ({}), console: { warn() {} },
    });
    await assert.rejects(bbb(), error => error.diagnosticCode === 'memory-read');
});

test('worldbook read exceptions are reported while successful books remain injectable', async () => {
    const getEntries = evaluate(region('async function getCharBookEntries(ctx, { includeExcluded = false } = {}) {', 'async function getAllWorldNames(', books), 'getCharBookEntries', {
        getLinkedWorldNames: () => ['坏书', '好书', '排除书'], getChatWorldNames: () => [], getGlobalWorldNames: () => [],
        getWiExcludeSet: () => new Set(['排除书']), hasWiExcluded: (name, excluded) => excluded.has(name),
    });
    const calls = [];
    const ctx = {
        loadWorldInfo: async name => { calls.push(name); if (name === '坏书') throw new Error('read failed'); if (name === '坏 persona') return { entries: null }; return { entries: { 1: { comment: '可用条目', content: '成功材料' } } }; },
        characters: [], characterId: 0, powerUserSettings: { persona_description_lorebook: '坏 persona' },
    };
    const loaded = await getEntries(ctx);
    assert.deepEqual(calls, ['坏书', '好书', '排除书', '坏 persona']);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].content, '成功材料');
    assert.equal(loaded.loadFailures.length, 2);
    assert.equal(loaded.loadFailures[0].name, '坏书');
    assert.equal(loaded.loadFailures[1].name, '坏 persona');

    const completeRegion = worldRegion('async function buildWorldInfoContext(ctx, { triggerText');
    const entries = loaded;
    const notices = [];
    const contextBuilder = evaluate(completeRegion, 'buildWorldInfoContext', {
        reportPhase() {}, WORLD_INFO_ALL_ROLES: /$a/, WORLD_INFO_GROUP_INFO_TOPIC: /$a/,
        WORLD_INFO_SCAN_BUDGET: 100,
        getCharBookEntries: async () => entries, getWiExcludeSet: () => new Set(), hasWiExcluded: () => false,
        ensureCurrentWiSelection: () => ({}), worldInfoSelectionAllows: () => true,
        worldInfoCandidateKey: (world, uid) => `${world}::${uid}`,
        resolveWorldInfoActivation: async () => ({ failed: false, keys: new Set(['好书::1']) }),
        worldInfoCore: { world_info_budget_cap: 0, world_info_budget: 100 },
        showToast: message => notices.push(message), safeDiagnosticLog: () => ({ code: 'worldbook-read-failed' }),
        console: { warn() {}, info() {} }, estimateWorldInfoTokens: () => ({ tokens: 4, exact: false }),
    });
    const context = await contextBuilder(ctx);
    assert.match(context, /成功材料/);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /有世界书未能读取/);
    assert.match(notices[0], /本次材料可能不完整/);
    assert.doesNotMatch(notices[0], /已读取的书仍会参与生成/);
});

test('Space worldbook directory lists readable headings while bodies still require activation', async () => {
    const entries = [
        { source: '示例书', uid: 1, key: 'rule', title: '副本生成规范', content: '命中的生成规范正文' },
        { source: '示例书', uid: 2, key: 'fixed', title: '预写冒险', content: '没有命中的冒险正文' },
        { source: '示例书', uid: 3, key: 'off', title: '已关闭条目', hostEnabled: false },
        { source: '示例书', uid: 4, key: 'unselected', title: '构画未勾选条目' },
        { source: '排除书', uid: 5, key: 'excluded', title: '排除整书中的条目' },
        { source: '示例书', uid: 6, key: 'other-card', title: '另一角色的条目', activationEntry: { characterFilter: { names: ['另一角色'] } } },
    ];
    let reads = 0;
    let activation = new Set(['示例书::1']);
    const build = evaluate(worldRegion('function worldInfoTitleSupplementAllows('), 'buildWorldInfoContext', {
        WORLD_INFO_ALL_ROLES: /$a/, WORLD_INFO_GROUP_INFO_TOPIC: /$a/,
        WORLD_INFO_SCAN_BUDGET: 100,
        getCharBookEntries: async () => { reads++; return entries; },
        getWiExcludeSet: () => new Set(['排除书']),
        hasWiExcluded: (source, excluded) => excluded.has(source),
        ensureCurrentWiSelection: () => ({}),
        worldInfoSelectionAllows: (_selected, key) => key !== 'unselected',
        getCharaFilename: () => '当前角色',
        worldInfoCandidateKey: (world, uid) => `${world}::${uid}`,
        resolveWorldInfoActivation: async () => ({ failed: false, keys: activation }),
        countWorldInfoTokens: async () => ({ tokens: 8, exact: true }),
        worldInfoTitleMatches: () => false,
        worldInfoPersonTitleMatches: () => false,
        worldInfoCore: { world_info_budget_cap: 0, world_info_budget: 100 },
        console: { warn() {}, info() {} },
        estimateWorldInfoTokens: () => ({ tokens: 4, exact: true }),
    });
    const triggerText = '世界书里有预写的副本吗';
    const selected = await build({}, { triggerText, includeTitleDirectory: true });
    assert.equal(reads, 1);
    assert.match(selected, /当前可读世界书标题目录/);
    assert.match(selected, /预写冒险/);
    assert.match(selected, /命中的生成规范正文/);
    assert.doesNotMatch(selected, /没有命中的冒险正文|已关闭条目|未勾选条目|排除整书|另一角色/);
    assert.equal(await build({}, { triggerText }), '【世界书】\n命中的生成规范正文');
    activation = new Set();
    const directoryOnly = await build({}, { triggerText, includeTitleDirectory: true });
    assert.match(directoryOnly, /预写冒险/);
    assert.doesNotMatch(directoryOnly, /命中的生成规范正文|没有命中的冒险正文/);
});

function spaceWorldbookHarness(saved = []) {
    const source = '示例世界书';
    const facts = '沈砚秋与替身在天文台泡茶。替身散去时，目睹的星图会刻回铜镜。';
    const entry = (uid, title, keyword, content, extra = {}) => ({
        source, uid, title, key: `${source}::${uid}`, content, activationEntry: { key: keyword ? [keyword] : [], ...extra },
    });
    const mechanism = entry('31', '沈砚秋', '砚秋', facts);
    const overview = entry('60', '人物速览', '', '人物速览常驻正文', { constant: true });
    const other = entry('43', '罗弦歌', '罗弦歌', '罗弦歌的替身散去时，星图刻不回铜镜。');
    const entries = [mechanism, overview, other];
    const host = { chatId: 'space-a', name1: '用户', name2: '角色', chat: [], characters: [{ avatar: 'card.png' }], characterId: 0, userAvatar: 'persona.png' };
    const scans = []; const requests = []; let excluded = false; let selected = true;
    const build = evaluate(worldRegion('function worldInfoMaxContext('), 'buildWorldInfoContext', {
        getContext: () => host, captureQianQianJieHostIdentity, pointRawToken,
        getCharBookEntries: async () => entries, getWiExcludeSet: () => new Set(excluded ? [source] : []),
        hasWiExcluded: (name, excludedBooks) => excludedBooks.has(name),
        ensureCurrentWiSelection: () => ({}), worldInfoSelectionAllows: (_selection, key) => selected || key !== mechanism.key,
        getCharaFilename: () => 'card.png',
        worldInfoCore: { world_info_budget_cap: 0, world_info_budget: 100,
            convertCharacterBook: ({ entries: [item] }) => ({ entries: { [item.id]: { key: item.keys, ...item.extensions } } }),
        },
        console: { warn() {}, info() {} }, safeDiagnosticLog: () => ({}),
    });
    const useProductionReader = (ctx, triggerText, referenceHistory, titleSupplementText, options) => {
        return build(ctx, { triggerText, referenceHistory, titleSupplementText, ...options });
    };
    host.simulateWorldInfoActivation = async ({ coreChat }) => {
        const query = coreChat.map(message => message.mes).join('\n');
        scans.push(query);
        const activatedEntries = entries.filter(e => e.hostEnabled !== false && !e.activationEntry.disable && !e.content.startsWith('@@dont_activate')
            && (e.activationEntry.constant || (e.activationEntry.key || e.activationEntry.keys).some(key => query.includes(key))))
            .map(e => ({ world: e.source, uid: e.uid }));
        return { activatedEntries };
    };
    const feature = createSpaceFeature({
        context: () => host,
        keyDesc: () => ({ kind: 'space-chat', view: 'user', charName: '' }),
        readStore: () => ({ version: 1, pages: ['1', '2'], messages: saved }),
        writeStore: (_key, document) => { saved = document.messages; return true; },
        loadConfig: () => ({ url: 'fixture', key: 'fixture' }),
        contextEnv: { context: () => host, readWorldInfo: useProductionReader },
        postCompletion: async ({ messages }) => { requests.push(messages); return '我猜替身散去时星图会回到铜镜，罗弦歌也许知道。'; },
    });
    feature.open();
    const send = async (question, page = '1') => {
        const sent = await feature.chat.send(question, page);
        assert.equal(sent.status, 'updated', sent.error?.stack);
        return requests.at(-1)[0].content;
    };
    return { send, feature, host, scans, facts, overview, mechanism, saved: () => saved, exclude: () => { excluded = true; }, deselect: () => { selected = false; } };
}

const worldbookFirstQuestion = '等一等，周砚秋最后会忘了在天文台见过的星图吗？';
const worldbookFollowUp = '那要是他一直留在那里，替身见过的星图岂不是就不会刻回铜镜？';
const worldbookThirdQuestion = '那他如果没有散去，替身看过的星图什么时候才会刻回铜镜？';

test('Space restores a relevant worldbook entry on a same-window follow-up with only stable source metadata', async () => {
    const h = spaceWorldbookHarness();
    assert.ok((await h.send(worldbookFirstQuestion)).includes(h.facts));
    const bareReference = spaceWorldbookHarness(h.saved());
    assert.ok((await bareReference.send('他还会记得这些吗？')).includes(h.facts));
    assert.ok((await h.send(worldbookFollowUp)).includes(h.facts));
    const refs = h.saved().at(-1).worldInfoReferences;
    assert.deepEqual(Array.from(refs.entries, ({ source, uid }) => ({ source, uid })), [{ source: h.mechanism.source, uid: h.mechanism.uid }]);
    assert.ok(!JSON.stringify(refs).includes(h.facts));
    assert.deepEqual(h.scans, [worldbookFirstQuestion, worldbookFollowUp]);
    assert.ok((await h.send(worldbookThirdQuestion)).includes(h.facts));
    const interlude = spaceWorldbookHarness(h.saved());
    const newSubject = await interlude.send('那泡茶加多少蜂蜜比较好喝？');
    assert.ok(!newSubject.includes(h.facts));
    assert.match(newSubject, /人物速览常驻正文/);
    assert.ok((await h.send('那砚秋的替身后来怎样？')).split(h.facts).length === 2, 'native activation and carried source deduplicate');
    const different = await h.send('那罗弦歌的替身看过的星图什么时候刻回铜镜？');
    assert.match(different, /罗弦歌的替身散去时，星图刻不回铜镜/);
    assert.ok(!different.includes(h.facts));
    const unrelated = await h.send('换个话题，我们来给灯塔写一条招牌。');
    assert.ok(!unrelated.includes(h.facts));
    assert.doesNotMatch(unrelated, /罗弦歌的替身散去时，星图刻不回铜镜/);
});

test('Space recovers the old same-window user anchor through an unlabelled follow-up', async () => {
    const turns = [
        { role: 'user', content: worldbookFirstQuestion },
        { role: 'assistant', content: '替身散去时星图会刻回铜镜，罗弦歌也知道。' },
        { role: 'user', content: worldbookFollowUp },
        { role: 'assistant', content: '世界书没有这样的记录，只是你记混了。' },
    ];
    const h = spaceWorldbookHarness(turns);
    const system = await h.send(worldbookThirdQuestion);
    assert.ok(system.includes(h.facts));
    assert.doesNotMatch(system, /罗弦歌的替身散去时，星图刻不回铜镜/);
    assert.deepEqual(h.scans, [worldbookThirdQuestion]);
    const interrupted = spaceWorldbookHarness(turns.slice(0, 3));
    assert.ok((await interrupted.send(worldbookThirdQuestion)).includes(interrupted.facts));
    const otherPage = spaceWorldbookHarness(turns);
    assert.ok(!(await otherPage.send(worldbookThirdQuestion, '2')).includes(otherPage.facts));
    const unrelated = spaceWorldbookHarness([...turns, { role: 'user', content: '换个话题，灯塔的门开了。' }, { role: 'assistant', content: '知道了。' }]);
    assert.ok(!(await unrelated.send(worldbookThirdQuestion)).includes(unrelated.facts));
});

test('Space continuations use current text only while the same source remains eligible', async () => {
    const source = spaceWorldbookHarness();
    await source.send(worldbookFirstQuestion);
    const saved = source.saved();
    const edited = spaceWorldbookHarness(saved);
    edited.mechanism.content = '沈砚秋的替身散去后，看到的星图会先刻进独立石匣。';
    const afterEdit = await edited.send(worldbookFollowUp);
    assert.ok(afterEdit.includes(edited.mechanism.content));
    assert.ok(!afterEdit.includes(edited.facts));

    for (const change of [
        h => { h.mechanism.hostEnabled = false; },
        h => h.deselect(),
        h => h.exclude(),
        h => { h.mechanism.content = `@@dont_activate\n${h.facts}`; },
        h => { h.mechanism.activationEntry.selective = true; h.mechanism.activationEntry.keysecondary = ['另一关键词']; },
        h => { h.mechanism.embedded = true; h.mechanism.activationEntry = { keys: ['砚秋'], extensions: { useProbability: true, probability: 0 } }; },
        h => { h.mechanism.title = '另一位人物'; h.mechanism.activationEntry.key = ['另一个人名']; },
        h => { h.host.userAvatar = 'other-persona.png'; },
        h => { h.feature.repository.clearMemory(); },
    ]) {
        const h = spaceWorldbookHarness(saved);
        change(h);
        const system = await h.send(worldbookFollowUp);
        assert.ok(!system.includes(h.mechanism.content));
        assert.ok(!system.includes(h.facts));
        assert.match(system, /前次说法暂无法核实/);
    }
});

test('worldbook query without a trusted person roster keeps the original query', async () => {
    const runQuery = ({ names = [], recognized = true, failRead = false } = {}) => {
        const activations = [];
        const notices = [];
        const build = evaluate(worldInfoContextRegion, 'buildWorldInfoContext', {
            WORLD_INFO_ALL_ROLES: /(?:全部角色|所有人物)/u,
            WORLD_INFO_GROUP_INFO_TOPIC: /(?:背景|人设)/u,
            WORLD_INFO_SCAN_BUDGET: 100,
            getCharBookEntries: async () => {
                if (failRead) throw new Error('worldbook-read-failed');
                return [];
            },
            getWiExcludeSet: () => new Set(), hasWiExcluded: () => false,
            ensureCurrentWiSelection: () => ({}), worldInfoSelectionAllows: () => true,
            resolveWorldInfoGroupReference: () => ({ recognized, names }),
            worldInfoReferenceTriggerText: (query, roster) => `${query} ${roster.join(' ')}`,
            showToast: (...args) => notices.push(args),
            safeDiagnosticLog: () => ({}), console: { warn() {}, info() {} },
            worldInfoCandidateKey: (world, uid) => `${world}::${uid}`,
            resolveWorldInfoActivation: async (_ctx, coreChat, options) => {
                activations.push({ coreChat, options });
                return { failed: false, keys: new Set() };
            },
            worldInfoCore: { world_info_budget_cap: 0, world_info_budget: 100 },
            countWorldInfoTokens: async text => ({ tokens: Math.ceil(String(text).length / 4) }),
            worldInfoTitleMatches: () => false, worldInfoTitleSupplementAllows: () => false,
            worldInfoPersonTitleMatches: () => false, estimateWorldInfoTokens: () => ({ tokens: 0, exact: true }),
            notifyWorldInfoActivationFailure() {},
        });
        return { build, activations, notices };
    };
    const query = async (text, options = {}) => {
        const harness = runQuery(options);
        await harness.build({}, { triggerText: text, triggerMode: 'query', referenceHistory: [] });
        assert.equal(harness.notices.length, 0);
        assert.equal(harness.activations.length, 1);
        return harness.activations[0].coreChat[0].mes;
    };

    const request = '把他们的背景写进面大纲，张三和李四';
    assert.equal(await query(request), request);
    assert.equal(await query('全部角色的背景是什么'), '全部角色的背景是什么');
    assert.equal(await query('这五个的背景是什么'), '这五个的背景是什么');
    assert.equal(await query('他们的背景是什么', { names: ['陆飞星', '林薇'] }), '他们的背景是什么 陆飞星 林薇');
    assert.equal(await query('他们呢', { recognized: false }), '他们呢');

    const failed = runQuery({ failRead: true });
    await assert.rejects(failed.build({}, { triggerText: request, triggerMode: 'query', referenceHistory: [] }), /worldbook-read-failed/);
});

test('世界书设置列表在全失败或部分失败时提示异常，并保留本次成功条目', async () => {
    const renderRegion = region('async function renderWiList() {', 'function syncWiSelectAll() {', worldSettings);
    for (const entries of [
        Object.assign([], { loadFailures: [{ name: '坏书', scope: 'char' }] }),
        Object.assign([{ key: '好书::1', scope: 'char', source: '好书', label: '已有条目', preview: '成功正文', content: '成功正文' }], { loadFailures: [{ name: '坏书', scope: 'chat' }] }),
    ]) {
        const list = [{ innerHTML: '' }];
        list.find = () => ({ each() {} });
        list.html = value => { list[0].innerHTML = value; return list; };
        list.off = () => list;
        list.on = () => list;
        let reads = 0;
        const render = evaluate(renderRegion, 'renderWiList', {
            icon,
            getContext: () => ({}), $in: () => list, _wiListRevision: 0, _wiListIdentity: () => 'same',
            _wiScrollParent: () => null, getCharBookEntries: async () => { reads++; return entries; },
            ensureCurrentWiSelection: () => ({}), worldInfoSelectionAllows: () => true,
            escapeHtml: value => String(value ?? ''), escapeAttr: value => String(value ?? ''),
            _wiEntryCache: new Map(), syncWiSelectAll() {}, $() { return {}; },
        });
        await render();
        assert.equal(reads, 1, '设置列表只消费本次读取结果');
        assert.match(list[0].innerHTML, /有世界书未能读取，当前列表可能不完整/);
        assert.doesNotMatch(list[0].innerHTML, /当前角色没有关联 \/ 全局启用的世界书/);
        if (entries.length) assert.match(list[0].innerHTML, /成功正文|已有条目/);
    }
});


test('QQJ direct reader receives the cutoff and no newer recent-body material', async () => {
    let passed, historyLength;
    const read = evaluate(externalReadRegion, '_getMemTextRaw', {
        getSettings: () => ({ useQianQianJie: true }), getContext: () => ({ chat: [{ mes: '已确认旧事' }, { mes: '截止楼' }, { mes: '未来正文' }] }),
        buildGenerationHistoryContext: ctx => { historyLength = ctx.chat.length; return { history: ctx.chat.map(message => ({ content: message.mes })) }; },
        qianQianJieMemoryAccess: { result: async options => { passed = options; return { status: 'ready', text: '旧记忆' }; } },
        DOMException, makeDiagnosticError: () => new Error('read error'), safeDiagnosticLog: () => ({}), console: { warn() {} },
    });
    assert.equal(await read({ query: '截止前发生了什么', maxFloor: 1 }), '旧记忆');
    assert.equal(historyLength, 2); assert.equal(passed.maxFloor, 1); assert.ok(passed.recentText.includes('截止楼')); assert.ok(!passed.recentText.includes('未来正文'));
});

test('cancelled direct QQJ read propagates AbortError rather than empty material', async () => {
    const read = evaluate(externalReadRegion, '_getMemTextRaw', { getSettings: () => ({ useQianQianJie: true }), getContext: () => ({ chat: [] }), buildGenerationHistoryContext: () => ({ history: [] }), qianQianJieMemoryAccess: { result: async () => ({ status: 'cancelled', text: '' }) }, DOMException, makeDiagnosticError: () => new Error('wrong read error'), safeDiagnosticLog: () => ({}), console: { warn() {} } });
    await assert.rejects(read({ query: '旧事' }), error => error.name === 'AbortError');
});

test('Space sends ordinary discussion without reading the globally selected QQJ memory source', async () => {
    const host = { chatId: 'opening', name1: '用户', name2: '角色', chat: [] };
    const settings = { useQianQianJie: true };
    let memoryStatus = 'not-ready';
    let memoryReads = 0;
    const requests = [];
    const read = evaluate(externalReadRegion, '_getMemTextRaw', {
        getSettings: () => settings, getContext: () => host,
        buildGenerationHistoryContext: () => ({ history: [] }),
        qianQianJieMemoryAccess: { result: async () => { memoryReads++; return { status: memoryStatus, text: '' }; } },
        DOMException, makeDiagnosticError, safeDiagnosticLog: () => ({}), console: { warn() {} },
    });
    const space = createSpaceFeature({
        context: () => host,
        keyDesc: () => ({ kind: 'space-chat', view: 'user', charName: '' }),
        writeStore: () => true,
        loadConfig: () => ({ url: 'fixture', key: 'fixture' }),
        contextEnv: {
            context: () => host, settings: () => settings,
            readMemory: (_ctx, query) => read({ query }),
            readCharacterData: () => '港口有一座废弃灯塔',
            readRecent: () => host.chat[0]?.mes || '',
        },
        postCompletion: async ({ messages }) => {
            requests.push(messages);
            return '可以从灯塔说起。';
        },
    });

    const firstQuestion = '我们来聊聊这个故事怎么开场';
    assert.equal((await space.chat.send(firstQuestion)).status, 'updated');
    assert.equal(requests.length, 1);
    assert.match(requests[0][0].content, /港口有一座废弃灯塔/);
    assert.equal(requests[0].at(-1).content, firstQuestion);

    memoryStatus = 'read-failed';
    host.chat.push({ mes: '灯塔上的钟停在午夜' });
    const followUp = '沿着刚才的思路再想一个开头';
    assert.equal((await space.chat.send(followUp)).status, 'updated');
    assert.equal(requests.length, 2);
    assert.match(requests[1][0].content, /灯塔上的钟停在午夜/);
    assert.ok(requests[1].some(message => message.content === '可以从灯塔说起。'));
    assert.equal(requests[1].at(-1).content, followUp);
    assert.equal(memoryReads, 0);

    memoryStatus = 'stale';
    assert.equal((await space.chat.send('再聊聊地点')).status, 'updated');
    assert.equal(requests.length, 3);
    assert.equal(memoryReads, 0);
});


test('explicit includeMemory false skips QQJ topic reading and empty confirmation even with a snapshot', async () => {
    const build = buildHarness({ getMemText: async () => { throw new Error('memory must stay excluded'); }, confirm: async () => { throw new Error('no empty-memory dialog'); }, settings: { useQianQianJie: true }, qianQianJieGenerationSnapshotCurrent: () => { throw new Error('unused memory snapshot'); } });
    const messages = await build({ chat: [], characters: {} }, '只处理菜单', '用户', '角色', 3, { includeMemory: false, memorySnapshot: { source: 'qianqianjie', status: 'read-required' } });
    assert.ok(messages.some(message => message.content === '只处理菜单'));
});


test('QQJ empty-result fallback preserves explicit zero and nondefault recent-history limits', async () => {
    for (const limit of [0, 2, 4]) {
        const build = buildHarness({ getMemText: async () => '', confirm: async () => true, settings: { useQianQianJie: true }, qianQianJieGenerationSnapshotCurrent: () => true });
        const messages = await build({ chat: Array.from({ length: 8 }, (_, i) => ({ is_user: false, mes: `剧情${i}` })), characters: {} }, '未知往事', '用户', '角色', limit, { memorySnapshot: { source: 'qianqianjie', status: 'read-required' } });
        assert.equal(messages.filter(message => message.role === 'assistant').length, limit);
    }
});

test('全程记忆保留早期摘要，历史召回使用调用方固定的正文', async () => {
    const { createAnimaReader } = await import('../business/memory/anima.js');
    const { getAnimaMemText: read } = createAnimaReader({
        getSettings: () => ({ animaRecallCount: 1 }),
        getContext: () => { throw new Error('不应重读当前聊天'); },
        helper: () => ({
            getChatWorldbookName: async () => 'book',
            getWorldbook: async () => [{ content: '<a>早期旧事</a><b>最新剧情</b>', extra: { createdBy: 'anima_summary', history: [{ unique_id: 'a', batch_id: 1 }, { unique_id: 'b', batch_id: 2 }] } }],
        }),
    });
    assert.equal(await read({ recentText: '早期旧事', maxFloor: 0 }), '早期旧事');
    assert.equal(await read({ full: true }), '早期旧事\n\n最新剧情');
});
