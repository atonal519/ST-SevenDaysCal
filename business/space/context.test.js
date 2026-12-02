import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySpaceIntent, createSpaceContext, numberedSpaceLineList, numberedSpacePointGroups, requestedSpaceMaterials } from './context.js';
import { parseLines } from '../lines/schema.js';
import { pointRawToken } from './schema.js';

const kinds = ['schedule_widget', 'line_widget', 'almanac_widget', 'era_widget', 'outline_widget'];

test('间每轮读最新衣橱文本且只读，不扩五类应用卡', async()=>{
    let value='【已存衣橱】老板：灰围裙',reads=0;
    const context=createSpaceContext({context:()=>({name1:'用户',name2:'角色'}),settings:()=>({}),readWardrobe:()=>{reads++;return value;}});
    const question = '聊一下衣橱里的穿搭';
    const first=await context.buildMessages({target:{},userMsg:question,historySnapshot:[]});
    assert.match(first[0].content,/老板：灰围裙/);
    value='【已存衣橱】老板：蓝围裙';
    const second=await context.buildMessages({target:{},userMsg:'刚刚的方案呢',historySnapshot:[{role:'user',content:question},{role:'assistant',content:'推荐灰围裙。'}]});
    assert.equal(reads,2);assert.match(second[0].content,/老板：蓝围裙/);assert.doesNotMatch(second[0].content,/老板：灰围裙/);
    assert.deepEqual(second.allowedWidgetKinds,kinds);
    assert.match(second[0].content,/衣橱.*只读/);
});

test('所有自然语言请求进入同一语义路由并开放五类支持合同', () => {
    for (const message of [
        '这段关系接下来怎么发展？',
        '把刚才的想法整理成可应用方案',
        '修改上一张但保留人物语气',
        '把旧线里的承诺转换成我能应用的内容',
        '我说的“面”是比喻，不是要生成面',
        '不要生成卡片，先解释怎么操作',
    ]) {
        const intent = classifySpaceIntent(message, []);
        assert.equal(intent.action, 'semantic-route', message);
        assert.deepEqual(intent.allowedWidgetKinds, kinds, message);
        assert.equal(intent.kind, null, message);
    }
});

test('资料关键词只作为描述 hint，不决定上下文资料是否读取', () => {
    assert.equal(requestedSpaceMaterials('把这段整理成可应用方案').points, false);
    assert.equal(requestedSpaceMaterials('把这段整理成可应用方案').outline, false);
    assert.equal(requestedSpaceMaterials('待办').points, false);
    assert.equal(requestedSpaceMaterials('待办').ledger, true);
});

test('明确询问多种构画资料时，各来源照常提供并保留失败或缺失状态', async () => {
    const calls = [];
    const context = createSpaceContext({
        context: () => ({ name1: '我', name2: 'TA' }), settings: () => ({}),
        readPointScopes: () => { calls.push('points'); return [{ view: 'user', raw: 'POINTS' }]; },
        numberedPoints: raw => raw,
        readLineRaw: () => { calls.push('lines'); return 'LINES'; },
        parseLines: () => [{ name: '线', stage: '延展', agency: 'world', desc: 'LINES' }],
        readOutlineDraftSnapshot: () => { calls.push('outline'); return { raw: 'OUTLINE' }; },
        rawToken: raw => `TOKEN:${raw}`,
        readLedgerText: () => { calls.push('ledger'); return 'LEDGER'; },
        readStoryDate: () => { calls.push('date'); return 'DATE'; },
        readAlmanacText: () => { calls.push('almanac'); return 'ALMANAC'; },
        readCalendarText: () => { calls.push('calendar'); return 'CALENDAR'; },
        readColdKnowledge: () => { calls.push('cold'); return 'COLD'; },
        readDailyMenu: () => { calls.push('menu'); throw new Error('menu unavailable'); },
        readTheater: () => { calls.push('theater'); return 'THEATER_INDEX'; },
        readCoordinates: () => { calls.push('coordinates'); return ''; },
        readMemory: async () => 'MEMORY', readRecent: async () => 'RECENT', readWorldInfo: async () => '',
    });
    const messages = await context.buildMessages({ target: {}, userMsg: '先查当前日程、当前线和正式面，再告诉我刻度、节日、历法、冷知识、今天吃点啥、衣橱、棱作品和坐标。', historySnapshot: [] });
    assert.deepEqual(calls, ['outline', 'points', 'lines', 'ledger', 'date', 'almanac', 'calendar', 'cold', 'menu', 'theater', 'coordinates']);
    for (const material of ['POINTS', 'LINES', 'OUTLINE', 'LEDGER', 'DATE', 'ALMANAC', 'CALENDAR', 'COLD', 'THEATER_INDEX', 'MEMORY', 'RECENT']) assert.match(messages[0].content, new RegExp(material));
    assert.match(messages[0].content, /今天吃点啥读取失败/);
    assert.match(messages[0].content, /坐标未提供/);
    assert.match(messages[0].content, /month\/day 必须是数字/);
    assert.equal(messages.expectedWidgetKind, undefined);
    assert.deepEqual(messages.allowedWidgetKinds, kinds);
    assert.equal(messages.outlineRawToken, 'TOKEN:OUTLINE');
});

test('正式面优先使用完整快照，兼容环境缺少快照 reader 时才读取投影', async () => {
    const calls = [];
    const withSnapshot = createSpaceContext({
        context: () => ({}), readOutlineDraftSnapshot: () => { calls.push('snapshot'); return { raw: 'FULL' }; },
        readOutline: () => { calls.push('projection'); return 'PROJECTION'; }, rawToken: raw => raw,
        readMemory: async () => '', readRecent: async () => '', readWorldInfo: async () => '',
    });
    const messages = await withSnapshot.buildMessages({ target: {}, userMsg: '整理当前面', historySnapshot: [] });
    assert.deepEqual(calls, ['snapshot']);
    assert.match(messages[0].content, /FULL/);
    assert.doesNotMatch(messages[0].content, /PROJECTION/);

    const fallbackCalls = [];
    const fallback = createSpaceContext({
        context: () => ({}), readOutline: () => { fallbackCalls.push('projection'); return 'PROJECTION'; },
        rawToken: raw => raw,
        readMemory: async () => '', readRecent: async () => '', readWorldInfo: async () => '',
    });
    const fallbackMessages = await fallback.buildMessages({ target: {}, userMsg: '整理当前面', historySnapshot: [] });
    assert.deepEqual(fallbackCalls, ['projection']);
    assert.match(fallbackMessages[0].content, /PROJECTION/);
    assert.equal(fallbackMessages.outlineRawToken, undefined);
});

test('正式面空稿使用真实空 token，读取失败不生成 token', async () => {
    const base = {
        context: () => ({}), rawToken: raw => `TOKEN:${raw}`,
        readMemory: async () => '', readRecent: async () => '', readWorldInfo: async () => '',
    };
    const empty = await createSpaceContext({ ...base, readOutlineDraftSnapshot: () => ({ raw: '' }) })
        .buildMessages({ target: {}, userMsg: '讨论面', historySnapshot: [] });
    assert.equal(empty.outlineRawToken, 'TOKEN:');
    assert.match(empty[0].content, /当前正式面为空/);

    const failed = await createSpaceContext({ ...base, readOutlineDraftSnapshot: () => { throw new Error('read failed'); } })
        .buildMessages({ target: {}, userMsg: '讨论面', historySnapshot: [] });
    assert.equal(failed.outlineRawToken, undefined);
    assert.match(failed[0].content, /正式面读取失败/);

    const target = { chatId: 'draft' };
    let reads = 0;
    const asynchronous = createSpaceContext({
        ...base,
        readOutlineDraftSnapshot: requestedTarget => {
            assert.equal(requestedTarget, target);
            return ++reads === 1 ? Promise.resolve({ raw: 'ASYNC_OUTLINE' }) : Promise.reject(new Error('async read failed'));
        },
        readOutline: () => assert.fail('完整快照读取失败时不能改用投影'),
    });
    const outlineDraft = asynchronous.captureOutlineDraft(target);
    assert.equal(reads, 1);
    const ready = await asynchronous.buildMessages({ target, userMsg: '讨论面', outlineDraft });
    assert.equal(ready.outlineRawToken, 'TOKEN:ASYNC_OUTLINE');
    assert.match(ready[0].content, /ASYNC_OUTLINE/);
    assert.equal(reads, 1);
    const rejected = asynchronous.captureOutlineDraft(target);
    await new Promise(resolve => setImmediate(resolve));
    const unavailable = await asynchronous.buildMessages({ target, userMsg: '讨论面', outlineDraft: rejected });
    assert.equal(unavailable.outlineRawToken, undefined);
    assert.match(unavailable[0].content, /正式面读取失败/);
    assert.equal(reads, 2);
    assert.match(failed[0].content, /month 1-12、day 1-31/);
});

test('点线分组与编号只负责提供真实资料，不替模型决定用户意图', () => {
    assert.match(numberedSpacePointGroups([{ view: 'user', raw: 'P' }], raw => `#1 ${raw}`, '我'), /view="user"/);
    assert.match(numberedSpacePointGroups([{ view: 'char', charName: 'TA', raw: 'P' }], raw => `#1 ${raw}`, '我'), /char="TA"/);
    assert.match(numberedSpaceLineList('raw', () => [{ name: '线', stage: '延展', agency: 'world', desc: 'D' }]), /#1 线/);
});

test('间保留线卡编号供讨论，同时把交信设想与正文分开', async () => {
    const otherLines = ['礼部请示', '更换守卫', '寻访商队', '太医告假'].map(name =>
        `Line: ${name}|延展|近日|world|false|false\nDesc: 准备中。\nNext: 等候消息。`);
    const handover = 'Line: 交信|收束|今日|world|true|false\nDesc: 太傅已将信交给皇后。\nNext: 恢复条件：收到皇后的回信。';
    const context = createSpaceContext({
        readLineRaw: () => `<storylines_widget>\n${[...otherLines, handover].join('\n\n')}\n</storylines_widget>`,
        parseLines,
        readRecent: () => '【最近对话】太傅携信走到宫门口。',
    });
    const historySnapshot = [
        { role: 'user', content: '可以设想太傅把信交给了皇后。' },
        { role: 'assistant', content: '可以按交信之后的情节推演。' },
    ];
    const plainQuestion = await context.buildMessages({ userMsg: '太傅把信交给皇后了吗？', historySnapshot });
    assert.match(plainQuestion[0].content, /【最近对话】太傅携信走到宫门口。/);
    assert.doesNotMatch(plainQuestion[0].content, /太傅已将信交给皇后/);
    for (const userMsg of ['线5写了已交信，正文里真交了吗？', '线5写了什么，接下来可以怎么展开？']) {
        const messages = await context.buildMessages({ userMsg, historySnapshot });
        const system = messages[0].content;
        assert.match(system, /【最近对话】太傅携信走到宫门口。/);
        assert.match(system, /【当前的线·构画创作设想[^】]*】/);
        assert.match(system, /#5 交信[^\n]*收束[^\n]*线卡描述：太傅已将信交给皇后。[^\n]*恢复条件：收到皇后的回信。/);
        assert.doesNotMatch(system, /恢复条件：恢复条件/);
        assert.match(system, /收束、淡出只表示追踪状态/);
        assert.match(system, /可按编号转述、讨论或推演/);
        assert.match(system, /只有创作设想时，说清方案写了什么、剧情实际写到哪里/);
        assert.equal(messages.at(-2).content, historySnapshot[1].content);
        assert.equal(messages.at(-1).content, userMsg);
    }
});

test('间只在用户问线或沿用同窗线话题时读取当前线及编辑定位', async () => {
    let reads = 0;
    const titleSupplements = [];
    const candidate = 'Line: 旧候选|延展|明日|world|false|false\nDesc: 只有旧候选才提到黑礁。\nNext: 查黑礁。';
    const active = 'Line: 实际线|延展|后日|world|false|false\nDesc: 当前线的专用调查。\nNext: 去北岸。';
    const context = createSpaceContext({
        readLineRaw: () => { reads++; return active; }, parseLines,
        readWorldInfo: (_ctx, _query, _prior, supplement) => { titleSupplements.push(supplement); return ''; },
    });
    const historySnapshot = [
        { role: 'user', pageId: '1', content: '线5现在是什么？' },
        { role: 'assistant', pageId: '1', content: `${candidate.replaceAll('\n', '\n\n').replace('Desc: ', 'Desc:\n')}\n说过的普通回复。`, expectedWidgetKind: 'line_widget' },
        { role: 'assistant', pageId: '2', content: `<line_widget>${candidate.replaceAll('黑礁', '灯塔')}</line_widget>` },
    ];
    const plain = await context.buildMessages({ userMsg: '我们聊聊正文里的线索吧。', historySnapshot });
    assert.equal(reads, 0);
    assert.doesNotMatch(plain.map(message => message.content).join('\n'), /专用调查|黑礁|灯塔/);
    assert.match(plain[2].content, /说过的普通回复/);
    assert.doesNotMatch(titleSupplements.at(-1), /专用调查/);
    const otherPage = await context.buildMessages({ userMsg: '那第五条呢？', pageId: '2', historySnapshot });
    assert.doesNotMatch(otherPage[0].content, /专用调查/);
    const topicEnded = [...historySnapshot, { role: 'user', pageId: '1', content: '换个话题，列五天的日程。' }, { role: 'assistant', pageId: '1', content: '先聊日程。' }];
    await context.buildMessages({ userMsg: '那第五条呢？', historySnapshot: topicEnded });
    for (const userMsg of ['故事里的支线已经写完了吗？', '先别看线5，按正文回答。', '只按正文，线5先不管。', '忽略上一张卡片，只看正文。']) {
        const excluded = await context.buildMessages({ userMsg, historySnapshot });
        assert.doesNotMatch(excluded[0].content, /专用调查/, userMsg);
    }
    assert.equal(reads, 0);
    for (const userMsg of ['那第五条呢？', '修改线1，让它先停下来。', '把第一条改成明天。', '把上一张卡片写短一点。']) {
        const messages = await context.buildMessages({ userMsg, historySnapshot });
        assert.match(messages[0].content, /#1 实际线/);
        assert.equal(messages.lineBaselines[0].name, '实际线');
        if (userMsg.includes('上一张')) assert.match(messages[2].content, /黑礁/);
    }
    assert.equal(reads, 4);
});

test('间的普通事实问答只携带正文和设定，推荐类资料随同页明确话题取用', async () => {
    const reads = [];
    let supplement = '';
    const read = key => () => { reads.push(key); return `PRIVATE_${key}`; };
    const context = createSpaceContext({
        readOutlineDraftSnapshot: () => ({ raw: read('outline')() }), rawToken: pointRawToken,
        readPointScopes: read('points'), readLineRaw: read('lines'),
        readLedgerText: read('ledger'), readAlmanacText: read('calendar'), readCoordinates: read('coordinates'),
        readColdKnowledge: read('cold'), readDailyMenu: read('menu'), readWardrobe: read('wardrobe'), readTheater: read('theater'),
        readRecent: () => '【最近对话】他昨晚穿黑衣跨进门来。',
        readCharacterData: () => '确立的角色设定', readMemory: () => '有来源的旧剧情',
        readWorldInfo: (_ctx, _query, _history, text) => { supplement = text; return '既有世界书规则'; },
    });
    const prior = [
        { role: 'assistant', content: '我们先聊正文。\n<schedule_widget>Event: main|PRIVATE_POINT|内容|明天||</schedule_widget>\n<outline_widget>Beat: 明天|PRIVATE_OUTLINE|调查||确认\nScene: 查找</outline_widget>' },
    ];
    for (const userMsg of ['她昨晚吃什么？', '他在正文里穿什么？', '原文里有什么线索？']) {
        const messages = await context.buildMessages({ userMsg, historySnapshot: prior });
        assert.match(messages[0].content, /他昨晚穿黑衣跨进门来/);
        assert.match(messages[0].content, /确立的角色设定/);
        assert.match(messages[0].content, /既有世界书规则/);
        assert.match(messages[0].content, /有来源的旧剧情/);
        assert.doesNotMatch(messages.map(item => item.content).join('\n'), /PRIVATE_/);
        assert.match(messages[1].content, /我们先聊正文/);
        assert.doesNotMatch(supplement, /PRIVATE_/);
        assert.deepEqual(messages.pointBaselines, []);
        assert.deepEqual(messages.lineBaselines, []);
        assert.equal(messages.outlineRawToken, pointRawToken('PRIVATE_outline'));
        assert.doesNotMatch(JSON.stringify(messages), /outlineRawToken|PRIVATE_/);
    }
    assert.deepEqual(reads, ['outline', 'outline', 'outline']);
    reads.length = 0;
    const first = '菜单推荐过什么？';
    for (const userMsg of [first, '按上次的推荐换一道。']) {
        const historySnapshot = userMsg === first ? prior : [...prior, { role: 'user', content: first }, { role: 'assistant', content: '可以换一道。' }];
        const messages = await context.buildMessages({ userMsg, historySnapshot });
        assert.match(messages[0].content, /PRIVATE_menu/);
    }
    assert.deepEqual(reads, ['outline', 'menu', 'outline', 'menu']);
});

test('明确接着改同页草稿时恢复对应候选和正式面版本', async () => {
    const raw = '<outline_widget>Beat: 明天|正式材料|调查|主线|确认\nScene: 保留正文</outline_widget>';
    const draft = raw.replace('正式材料', '上一张面草稿');
    const context = createSpaceContext({ readOutlineDraftSnapshot: () => ({ raw }), rawToken: () => '正式版本' });
    const historySnapshot = [{ role: 'assistant', content: draft }, { role: 'assistant', pageId: '2', content: draft.replace('上一张面草稿', '另一窗口的面草稿') }];
    const messages = await context.buildMessages({ userMsg: '把上一张卡片写短一点。', historySnapshot });
    assert.match(messages[0].content, /正式材料/);
    assert.match(messages[1].content, /上一张面草稿/);
    assert.doesNotMatch(messages[2].content, /另一窗口的面草稿/);
    assert.equal(messages.outlineRawToken, '正式版本');
});

test('保留人格、worldInfo 召回输入、分页顺序与本轮 user 去重合同', async () => {
    const worldInfoCalls = [];
    const context = createSpaceContext({
        context: () => ({ name1: '我', name2: 'TA' }), settings: () => ({ spacePersona: 'CUSTOM_PERSONA' }),
        readCharacterData: () => 'CHARACTER',
        readCardExtras: () => ({ personaDesc: 'PERSONA_DESC', authorNote: 'AUTHOR_NOTE' }),
        readOutlineDraftSnapshot: () => ({ raw: 'FORMAL' }), rawToken: raw => raw,
        readMemory: async () => 'MEMORY', readRecent: async () => 'RECENT',
        readWorldInfo: async (...args) => { worldInfoCalls.push(args); return 'WORLD_INFO'; },
    });
    const messages = await context.buildMessages({
        target: {}, pageId: '1', pages: ['1', '2'], userMsg: '核对当前面的本轮问题',
        historySnapshot: [
            { role: 'user', content: '前一问', pageId: '1' },
            { role: 'assistant', content: '前一答', pageId: '2' },
            { role: 'user', content: '核对当前面的本轮问题', pageId: '1' },
        ],
    });
    assert.match(messages[0].content, /CUSTOM_PERSONA|PERSONA_DESC|AUTHOR_NOTE|CHARACTER|WORLD_INFO/);
    assert.equal(worldInfoCalls.length, 1);
    assert.match(worldInfoCalls[0][3], /FORMAL|MEMORY|RECENT/);
    assert.deepEqual(messages.slice(1).map(item => item.content), ['【窗口1】\n前一问', '【窗口2】\n前一答', '核对当前面的本轮问题']);
});

test('本轮问题原样传入同一次记忆读取，保留历史细节的查询召回', async () => {
    const ctx = { name1: '用户', name2: '角色' };
    const question = '根据旧港口的那次约定调整面，其他节点保留';
    const calls = [];
    const context = createSpaceContext({ context: () => ctx, settings: () => ({}), readMemory: async (...args) => { calls.push(args); return '旧约定材料'; } });
    const messages = await context.buildMessages({ target: {}, userMsg: question, historySnapshot: [] });
    assert.equal(calls.length, 1);
    assert.strictEqual(calls[0][0], ctx);
    assert.equal(calls[0][1], question);
    assert.match(messages[0].content, /旧约定材料/);
});

test('间明确查问世界书内容时，同一轮请求带标题目录', async () => {
    const calls = [];
    const context = createSpaceContext({
        readWorldInfo: async (_ctx, query, _history, _supplement, options) => {
            calls.push({ query, directory: options?.includeTitleDirectory });
            return options?.includeTitleDirectory ? '【当前可读世界书标题目录】\n- 示例书｜预写副本' : '';
        },
    });
    const questions = [
        { query: '除了世界书的这几场试炼，还能另开一场吗', directory: true },
        { query: '世界书里不是还收录了几座迷宫吗', directory: true },
        { query: '列出世界书里的条目', directory: true },
        { query: '世界书里都写了啥', directory: true },
        { query: '雾港迷宫的解法是什么', directory: false },
        { query: '世界书设置在哪打开', directory: false },
        { query: '按世界书里的设定接着写', directory: false },
    ];
    for (const { query: userMsg, directory } of questions) {
        const messages = await context.buildMessages({
            target: {}, userMsg,
            historySnapshot: [{ role: 'user', content: userMsg }],
        });
        assert.equal(messages.at(-1).content, userMsg);
        assert.equal(messages.filter(item => item.role === 'user' && item.content === userMsg).length, 1);
        if (directory) {
            assert.match(messages[0].content, /当前可读世界书标题目录/);
            assert.match(messages[0].content, /具体设定以本轮提供的条目正文为准/);
        } else {
            assert.doesNotMatch(messages[0].content, /当前可读世界书标题目录/);
        }
    }
    assert.deepEqual(calls, questions);
});

test('语义路由的历法编辑合同保留所有未提及字段，不依赖预判卡型', async () => {
    const context = createSpaceContext({ context: () => ({}), settings: () => ({}), readCalendarText: () => '旧纪年｜风月30天、雨月31天｜classical' });
    const messages = await context.buildMessages({ target: {}, userMsg: '把雨月改成32天，其他照旧', historySnapshot: [] });
    assert.match(messages[0].content, /编辑已有历法时.*未提及.*月份.*天数.*顺序.*样式.*纪年.*保留.*完整/);
});


test('间的普通聊天不读取全局千千结，其他源仍只收本轮问题', async () => {
    for (const selected of [true, false]) {
        let query;
        const context = createSpaceContext({ context: () => ({}), settings: () => ({ useQianQianJie: selected }), readMemory: async (_ctx, value) => { query = value; return '灯塔往事'; } });
        await context.buildMessages({ target: {}, userMsg: '后来呢？', historySnapshot: [{ role: 'user', content: '讲讲从前灯塔的约定' }, { role: 'assistant', content: '这里可能有模型推测' }, { role: 'user', content: '后来呢？' }] });
        assert.equal(query, selected ? undefined : '后来呢？');
    }
});
