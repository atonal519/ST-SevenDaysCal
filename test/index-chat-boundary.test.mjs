import test from 'node:test';
import { createPortableChatActions } from '../ui/portable-chat.js';
import { buildPortableChatPackage } from '../runtime/portable-chat-data.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSpaceContext } from '../business/space/context.js';
import { selectVisibleChatHistory } from '../business/lines/history.js';
import { getSharedBodyWrappers } from '../utils/shared-body-wrappers.js';
import { buildGenerationMemoryQuery } from '../runtime/generation-context.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexSource = fs.readFileSync(path.join(repo, 'index.js'), 'utf8');

function productionFunctions(startMarker, endMarker) {
    const start = indexSource.indexOf(startMarker);
    const end = indexSource.indexOf(endMarker, start + startMarker.length);
    assert.ok(start >= 0 && end > start, `production source region found: ${startMarker}`);
    return indexSource.slice(start, end);
}

function evaluateFunctionRegion(region, expression, sandbox = {}) {
    return vm.runInNewContext(`${region}\n${expression}`, sandbox);
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

test('delayed chat UI callback runs against the live view without a boundary reference error', () => {
    const timers = [];
    const schedule = evaluateFunctionRegion(
        productionFunctions('function scheduleForChatBoundary(callback, delay) {', 'function latestFloorBoundaryIdentity() {'),
        'scheduleForChatBoundary',
        { setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; } },
    );
    let calls = 0;
    schedule(() => { calls++; }, 300);
    assert.equal(calls, 0);
    assert.equal(timers[0].delay, 300);
    assert.doesNotThrow(() => timers[0].callback());
    assert.equal(calls, 1);
});

test('chat creation events have no automatic backend migration listener; chat-change wiring remains', () => {
    const region = productionFunctions('if (_stListeners.chat) eventSource.removeListener?.(event_types.CHAT_CHANGED, _stListeners.chat);', '// 初始化时当前聊天可能已经 ready');
    const source = productionFunctions('function capturePanelChatSource(ctx) {', 'function scheduleForChatBoundary(callback, delay) {');
    const registrations = [];
    const removed = [];
    const eventSource = {
        on: (type, handler) => registrations.push([type, handler]),
        removeListener: (type, handler) => removed.push([type, handler]),
    };
    const sandbox = {
        _stListeners: { chat: null, diagnosticRetention: null, legacyReturn: null },
        eventSource,
        event_types: { CHAT_CHANGED: 'chat-changed', CHAT_CREATED: 'chat-created', GROUP_CHAT_CREATED: 'group-chat-created', CHARACTER_MESSAGE_RENDERED: 'rendered', MESSAGE_DELETED: 'deleted' },
        currentCharacterExcluded: () => false,
        refreshDiagnosticRetention() {}, getContext: () => ({ chat: [] }), hasLegacyChatStorage: () => false,

    };
    evaluateFunctionRegion(source + region, 'undefined', sandbox);
    assert.deepEqual(registrations.map(([type]) => type), ['chat-changed', 'rendered']);
    assert.ok(!registrations.some(([type]) => type === 'chat-created' || type === 'group-chat-created'));
    assert.equal(removed.length, 0);
    assert.equal(indexSource.includes('handleNewChatStorage'), false);
    assert.equal(indexSource.includes('routeChatStorageToAvailableBackend'), false);
});

test('Tauri same-chat notification keeps the current page and drafts, while reload reads the new data', async () => {
    const source = productionFunctions('function captureChatBoundary() {', 'function scheduleForChatBoundary(callback, delay) {');
    const region = productionFunctions('let panelChatSource = capturePanelChatSource(getContext());', '    // Business roots always stay');
    let context = { chatId: 'a', characterId: 4, chatMetadata: { saved: 'old' }, chat: [{ mes: '开场' }] };
    const calls = [];
    const chain = { css() { return this; }, hide() { return this; }, show() { return this; }, empty() { return this; }, addClass() { return this; }, removeClass() { return this; }, text() { return this; }, is() { return true; } };
    const sandbox = {
        window: { __TAURITAVERN__: {} }, getContext: () => context, _stListeners: {},
        eventSource: {}, event_types: {}, chatBoundaryEpoch: 0, activeChatBoundaryIdentity: { chatId: 'a' },
        _abortAllBackground: reason => calls.push(['stop', reason]), wardrobeController: null, wardrobeImageController: { cancelAll() {} }, clearMemoryCheckFeedback() {},
        axisFailureRecency: { clearAll() {} }, pendingDateBootstrap: null, latestFloorBoundaryIdentity() {},
        pointTaskOwners: { currentChatRevision() {}, nextChatRevision() {} }, recordChatBoundary() {},
        linesFeature: { nextChatRevision() {}, onChatChanged() {}, clearAllSwipe() {}, setSheet() {}, dashed: { resetError() {} } },
        _timeTravelSelectionSeq: 0, _activeTimeTravelSelection: null, _activeSpConfirmCancel: null, _activeStoreConflictFinish: null,
        customDialog: { cancelActive() {} }, closeActivePortableImportOverlay() {}, removeDialogOverlays() {}, clearAutomationClaims() {},
        outlineFeature: { onChatChanged() {} }, spaceFeature: { onChatChanged({ preserveDrafts }) { calls.push(['space-change', preserveDrafts]); } },
        theaterFeature: { onChatChanged() {} }, linesRuntime: { resetDisplay() {} },
        almanacLastJudgedMsgId: 0, almanacJudgeCounter: 0, ledgerLastCapturedMsgId: 0, ledgerCaptureCounter: 0,
        ledgerLastJudgedMsgId: 0, ledgerJudgeCounter: 0, ledgerRegeneratedMsgId: 0, ledgerRegenerationDeleted: false,
        currentView: 'user', charViewName: null, outlineMode: false, linesMode: false, spaceMode: true, theaterMode: false,
        manualEditing: {}, axisState: {}, resetLedgerRenderState() {}, axisCalendarManager: { close() {} },
        _lastMainView: 'space', coordinateRuntime: null, currentCharacterExcluded: () => false, hasLegacyChatStorage: () => false,
        store: { migrateChatFromLocalStorage: () => ({}) }, pluginEnabled: () => true,
        $: () => chain, $in: () => chain, $inAll: () => chain, FAB_ID: 'fab', MODAL_ID: 'modal', fabEnabled: () => true,
        closeTaDrawer() {}, updateTaTriggerLabel() {}, pointState: { cachedSchedule: '' }, pointScheduleEmptyHtml: () => '',
        setBody() {}, refreshChatStorageViews: ({ preserveSpaceDrafts }) => { calls.push([context.chatMetadata.saved, preserveSpaceDrafts]); },
        openSidebarView: (view, options) => { calls.push([view, options.keepSettings]); },
        backfillLinesInlineBlocks() {}, scheduleForChatBoundary() {}, checkMemoryMigrationNotice() {}, maybeApplyBoundCalendarTemplate: async () => {},
    };
    const onChatChanged = evaluateFunctionRegion(source + region, '_stListeners.chat', sandbox);
    await onChatChanged('a');
    assert.deepEqual(calls, [['space-change', true], ['old', true], ['space', true]]);
    calls.length = 0;
    sandbox.spaceMode = true;
    await onChatChanged('a');
    assert.deepEqual(calls, []);
    assert.equal(sandbox._lastMainView, 'space');
    assert.equal(sandbox.spaceMode, true);

    context.chatMetadata.saved = 'manual refresh';
    await onChatChanged(undefined, true);
    assert.deepEqual(calls, [['space-change', false], ['manual refresh', false], ['space', true]]);
    calls.length = 0;

    context = { ...context, chatMetadata: { saved: 'fresh' } };
    await onChatChanged('a');
    assert.deepEqual(calls, [['space-change', true], ['fresh', true], ['space', true]]);
    assert.equal(sandbox._lastMainView, 'space');

    calls.length = 0;
    context = { ...context, chatId: 'b', chatMetadata: { saved: 'other' } };
    await onChatChanged('b');
    assert.deepEqual(calls, [['stop', 'chat-changed'], ['space-change', false], ['other', false]]);
    assert.equal(sandbox._lastMainView, 'schedule');
});

test('Tauri chat-bound dialogs ignore repeated notifications and close on a reload or a different chat', () => {
    const region = productionFunctions('function capturePanelChatSource(ctx) {', 'function scheduleForChatBoundary(callback, delay) {');
    let context = { chatId: 'a', characterId: 4, chatMetadata: {}, chat: [{ mes: '开场' }] };
    const listeners = new Set();
    const eventSource = {
        on: (_type, listener) => listeners.add(listener),
        removeListener: (_type, listener) => listeners.delete(listener),
    };
    const notify = () => [...listeners].forEach(listener => listener());
    const subscribe = evaluateFunctionRegion(region, 'subscribePanelChatChange', {
        window: { __TAURITAVERN__: {} }, getContext: () => context, eventSource, event_types: { CHAT_CHANGED: 'chat-changed' },
    });
    let closed = 0;
    const closeOnChange = () => {
        const unsubscribe = subscribe(() => { closed++; unsubscribe(); });
    };
    closeOnChange();
    notify();
    assert.equal(closed, 0);
    assert.equal(listeners.size, 1);
    context = { ...context, chatMetadata: {} };
    notify();
    assert.equal(closed, 1);
    assert.equal(listeners.size, 0);

    closeOnChange();
    context = { ...context, chatId: 'b' };
    notify();
    assert.equal(closed, 2);
    assert.equal(listeners.size, 0);
});

test('confirmed portable import to an empty normal chat commits through its current storage mode', async () => {
    const calls = { commit: [], refreshed: 0 };
    const built = buildPortableChatPackage({
        selectedModules: ['lines'],
        roots: { 'sp-store': { version: 1, data: { 'dashed-user': { items: [{ text: 'test' }] } } } },
    });
    assert.ok(built.ok);
    const { importPortableFile } = createPortableChatActions({
        portableStorageAvailable: () => true,
        customDialog: {
            selectMany: async () => ({ values: ['lines'] }),
            choose: async () => { calls.preview = true; return 'apply'; },
        },
        currentPortableRoots: () => ({ 'sp-store': calls.preview ? { changed: true } : null, 'sp-theater': null }),
        mountPortableImportOverlay: () => ({ close() { calls.closed = true; } }),
        commitPortableImport: async value => { calls.commit.push(value); return { ok: true, commitState: 'local-applied' }; },
        refreshPortableImportedModules: () => { calls.refreshed++; },
        showToast() {},
    });
    const raw = JSON.stringify(built.package);
    await importPortableFile({ size: raw.length, text: async () => raw }, { chatId: 'empty-normal-chat' });
    assert.equal(calls.closed, true);
    assert.equal(calls.commit.length, 1);
    assert.equal(calls.commit[0].identity.chatId, 'empty-normal-chat');
    assert.deepEqual(JSON.parse(JSON.stringify(calls.commit[0].originalRoots)), { 'sp-store': null, 'sp-theater': null });
    assert.equal(calls.refreshed, 1);
});

test('generation history carries real mesids only for internal memory exclusion, not API messages', () => {
    const region = productionFunctions('function buildRecentGenerationHistory(ctx, historyLimit, opts = {}) {', 'function outlineWorldInfoTriggerText(history) {');
    const context = evaluateFunctionRegion(region, 'buildGenerationHistoryContext', {
        getSettings: () => ({ keepTags: '', extraTags: '' }),
        getWrapperSettings: () => getSharedBodyWrappers({}),
        selectVisibleChatHistory,
        substituteParams: value => value,
        sanitizeGenerationContextText: value => String(value).replace(/<erase>[\s\S]*?<\/erase>/g, ''),
        memory: { stripTags: value => value },
    });
    const chat = [
        { mes: 'older AI' },
        { is_user: true, mes: 'user turn' },
        { mes: 'recent one' },
        { mes: 'recent <erase>hidden</erase>' },
        { mes: 'recent three' },
        { mes: 'hidden AI', is_hidden: true },
        { mes: 'system', role: 'system' },
    ];
    const selected = context({ chat }, 3);
    assert.deepEqual(JSON.parse(JSON.stringify(selected.excludeMesIds)), [2, 3, 4]);
    assert.deepEqual(JSON.parse(JSON.stringify(selected.history)), [
        { role: 'assistant', content: 'recent one' },
        { role: 'assistant', content: 'recent ' },
        { role: 'assistant', content: 'recent three' },
    ]);
    assert.equal(selected.history.some(message => Object.hasOwn(message, 'mesId')), false);
});

test('line advance adds in-window player actions and one pending input with the same assistant quota', async () => {
    const region = productionFunctions('function buildRecentGenerationHistory(ctx, historyLimit, opts = {}) {', 'function outlineWorldInfoTriggerText(history) {');
    const buildRegion = productionFunctions('async function buildMessages(ctx, prompt, userName, charName, historyLimit = 3, opts = {}) {', '// ─── Inject');
    let memoryReads = 0, confirms = 0;
    const { buildMessages, buildGenerationHistoryContext: context } = evaluateFunctionRegion(
        region + buildRegion, '({ buildMessages, buildGenerationHistoryContext })', {
        getSettings: () => ({}), getWrapperSettings: () => getSharedBodyWrappers({}), selectVisibleChatHistory,
        substituteParams: value => value, sanitizeGenerationContextText: value => String(value).replace(/<erase>[\s\S]*?<\/erase>/g, ''),
        memory: { stripTags: value => value },
        buildGenerationMemoryQuery, resolveAlmanacContextText: () => '',
        qianQianJieGenerationSnapshotCurrent: () => true,
        getMemText: async () => { memoryReads++; return ''; },
        spConfirm: async () => { confirms++; return true; },
        buildWorldInfoContext: async () => '', readCardExtras: () => ({}), getCalDescInjectText: () => '',
    });
    const player = mes => ({ is_user: true, mes });
    const chat = Array.from({ length: 7 }, (_, id) => [player(`玩家${id + 1}`), { mes: `正文${id + 1}` }]).flat();
    chat.splice(11, 0, { ...player('隐藏行动'), extra: { is_hidden: true } }, player('   '), { mes: '系统楼', role: 'system' });
    chat.splice(chat.findIndex(message => message.mes === '正文6'), 0, { mes: '<erase>AI 包装里无正文</erase>' });
    chat.push(player('早先待回复'), player('<erase>无正文</erase>'), player('当前待回复'), { ...player('末尾隐藏话'), is_hidden: true });
    const json = value => JSON.parse(JSON.stringify(value));
    const normal = context({ chat }, 3, { includeLinePlayerContext: true });
    assert.deepEqual(Array.from(normal.history, message => message.content), [
        '玩家5', '正文5', '玩家6', '正文6', '玩家7', '正文7', '当前待回复',
    ]);
    assert.deepEqual(json(normal.excludeMesIds), chat.map((message, id) => /^正文[567]$/.test(message.mes) ? id : null).filter(id => id !== null));
    assert.deepEqual(json(normal.history.at(-1)), { role: 'user', content: '当前待回复' });
    const fallback = context({ chat }, 3, { includeLinePlayerContext: true, memorySnapshot: { status: 'fallback-confirmed' } });
    assert.deepEqual(Array.from(fallback.history, message => message.content), [
        '玩家2', '正文2', '玩家3', '正文3', '玩家4', '正文4', '玩家5', '正文5', '玩家6', '正文6', '玩家7', '正文7', '当前待回复',
    ]);
    const dispatch = await buildMessages({ chat }, '推进命令', '玩家', '角色', 3, {
        includeLinePlayerContext: true,
        memorySnapshot: { source: 'qianqianjie', status: 'ready' },
    });
    assert.deepEqual(json(dispatch.slice(1, -1)), json(fallback.history));
    assert.equal(memoryReads, 1);
    assert.equal(confirms, 1);
    assert.deepEqual(Array.from(context({ chat }, 3, { reroll: true }).history, message => message.content), ['正文5', '正文6', '正文7']);
    assert.deepEqual(Array.from(context({ chat }, 0, { includeLinePlayerContext: true }).history), []);

    const many = Array.from({ length: 25 }, (_, id) => player(`连续行动${id}`));
    const tail = [...many, { mes: '有效正文' }, ...many, player('<erase>末尾空内容</erase>')];
    assert.deepEqual(Array.from(context({ chat: tail }, 3, { includeLinePlayerContext: true }).history, message => message.content),
        ['连续行动22', '连续行动23', '连续行动24', '有效正文', '连续行动24']);
});

test('间按酒馆原楼号引用近期可见正文，记忆排除同一批楼，棱保持原格式', async () => {
    const region = productionFunctions('function buildRecentChatEntries(ctx, floorCount = 6, perMessageChars = 2500) {', 'const { getAnimaRecallCount,');
    const readRecent = productionFunctions('        readRecent: ctx =>', '        readCardExtras,');
    const helpers = evaluateFunctionRegion(region, `({ buildRecentChatEntries, getRecentVisibleFloorIds, buildRecentChatContext, ${readRecent} })`, {
        getSettings: () => ({ keepTags: '', extraTags: '' }),
        getWrapperSettings: () => getSharedBodyWrappers({}),
        selectVisibleChatHistory,
        memory: { stripTags: value => String(value).replace(/<erase>[\s\S]*?<\/erase>/g, '') },
    });
    const chat = [
        { mes: 'old AI' },
        { is_user: true, mes: 'user' },
        { mes: '<erase>only hidden content</erase>' },
        { mes: 'recent one' },
        { mes: 'recent two' },
        { mes: 'hidden AI', is_hidden: true },
        { mes: 'recent three' },
        { mes: 'system', role: 'system' },
    ];
    const entries = helpers.buildRecentChatEntries({ chat, name2: '角色' }, 4, Infinity);
    assert.deepEqual(JSON.parse(JSON.stringify(entries.map(entry => entry.mesId))), [0, 3, 4, 6]);
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.getRecentVisibleFloorIds({ chat, name2: '角色' }, 4))), [0, 3, 4, 6]);
    assert.deepEqual(JSON.parse(JSON.stringify(entries.map(entry => entry.text))), ['【角色】old AI', '【角色】recent one', '【角色】recent two', '【角色】recent three']);

    const ctx = { chat, name2: '角色' };
    const space = createSpaceContext({ context: () => ctx, readRecent: helpers.readRecent });
    const [system] = await space.buildMessages({ userMsg: '你说的是哪一楼？' });
    assert.deepEqual(system.content.match(/^第\d+楼【角色】.*$/gm), [
        '第0楼【角色】old AI', '第3楼【角色】recent one', '第4楼【角色】recent two', '第6楼【角色】recent three',
    ]);
    assert.equal(await helpers.readRecent({ chat: [] }), '');
    assert.equal(await helpers.buildRecentChatContext(ctx, 3),
        '【最近对话】以下是主聊天中最近几层对话原文，供理解当前剧情走向。\n\n【角色】recent one\n\n【角色】recent two\n\n【角色】recent three');
});

test('built-in memory receives exclusion ids while alternate source options stay unchanged', async () => {
    const region = productionFunctions('async function _getMemTextRaw(opts = {}) {', '// 记忆源先按各自的召回规则选材');
    const builtinCalls = [];
    const readBuiltin = evaluateFunctionRegion(region, '_getMemTextRaw', {
        getSettings: () => ({}),
        memory: { getMemoryContext: opts => { builtinCalls.push(opts); return 'built-in'; } },
    });
    assert.equal(await readBuiltin({ query: 'prompt', excludeMesIds: [3, 4, 5] }), 'built-in');
    assert.deepEqual(JSON.parse(JSON.stringify(builtinCalls)), [{ excludeMesIds: [3, 4, 5], includeRecentRaw: true }]);

    let externalOptions;
    const readExternal = evaluateFunctionRegion(region, '_getMemTextRaw', {
        getSettings: () => ({ useAnima: true }),
        getAnimaMemText: async opts => { externalOptions = opts; return 'external'; },
    });
    assert.equal(await readExternal({ query: 'prompt', excludeMesIds: [3, 4, 5] }), 'external');
    assert.deepEqual(JSON.parse(JSON.stringify(externalOptions)), { query: 'prompt' });
});

test('menu buildMessages with includeMemory false skips the memory reader before any fetch', async () => {
    const region = productionFunctions('async function buildMessages(ctx, prompt, userName, charName, historyLimit = 3, opts = {}) {', '// ─── Inject');
    let reads = 0;
    const build = evaluateFunctionRegion(region, 'buildMessages', {
        buildGenerationMemoryQuery,
        buildGenerationHistoryContext: () => ({ history: [], excludeMesIds: [] }),
        buildWorldInfoContext: async () => '',
        readCardExtras: () => ({ personaDesc: '', authorNote: '' }),
        getSettings: () => ({}),
        getAlmanacInjectText: () => '',
        resolveAlmanacContextText: () => '',
        getCalDescInjectText: () => '',
        getMemText: async () => { reads++; throw new Error('memory should be skipped'); },
    });
    const messages = await build({ characters: {}, characterId: 0 }, 'menu prompt', '用户', '角色', 3, { includeMemory: false });
    assert.equal(reads, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
        { role: 'system', content: '你是一位旁观者和叙事分析助手，负责以第三人称视角分析 用户 与 角色 的故事。\n\n不要扮演任何角色，不要使用第一人称。所有输出必须以第三人称叙述。' },
        { role: 'user', content: 'menu prompt' },
    ]);
});

test('buildMessages passes internal recent ids to memory but returns only API role/content fields', async () => {
    const region = productionFunctions('async function buildMessages(ctx, prompt, userName, charName, historyLimit = 3, opts = {}) {', '// ─── Inject');
    let memoryOptions;
    const build = evaluateFunctionRegion(region, 'buildMessages', {
        buildGenerationMemoryQuery,
        buildGenerationHistoryContext: () => ({ history: [{ role: 'assistant', content: 'recent floor' }], excludeMesIds: [7, 8, 9] }),
        buildWorldInfoContext: async () => '',
        readCardExtras: () => ({ personaDesc: '', authorNote: '' }),
        getSettings: () => ({}),
        getAlmanacInjectText: () => '',
        resolveAlmanacContextText: () => '',
        getCalDescInjectText: () => '',
        sanitizeGenerationContextText: value => value,
        getMemText: async opts => { memoryOptions = opts; return 'memory'; },
    });
    const messages = await build({ characters: {}, characterId: 0 }, 'prompt', '用户', '角色', 3, {});
    assert.deepEqual(JSON.parse(JSON.stringify(memoryOptions.excludeMesIds)), [7, 8, 9]);
    assert.equal(messages.some(message => Object.hasOwn(message, 'mesId')), false);
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-2))), { role: 'assistant', content: 'recent floor' });
});

test('间的记忆接口传递本轮查询与匹配的近期六楼排除ID', async () => {
    const region = productionFunctions('readMemory: (ctx, query) =>', '        readRecent:');
    let options;
    const ports = evaluateFunctionRegion('', `({${region}})`, {
        getMemText: async opts => { options = opts; return 'builtin'; },
        getRecentVisibleFloorIds: (_ctx, count) => { assert.equal(count, 6); return [12, 14, 15, 16, 17, 18]; },
    });
    const result = await ports.readMemory({}, '讨论');
    assert.equal(result, 'builtin');
    assert.deepEqual(JSON.parse(JSON.stringify(options)), { query: '讨论', excludeMesIds: [12, 14, 15, 16, 17, 18] });
});
