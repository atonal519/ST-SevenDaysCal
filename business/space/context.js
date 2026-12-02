import { buildSpaceChatSystemPrompt, buildSpaceHelpText } from './prompts.js';
import { compactLineBaselines, compactPointBaselines, latestSpaceWidget, spacePageId, stripWidgetsForApi, SPACE_WIDGET_KINDS } from './schema.js';
import { createSpaceQianQianJieReader } from './qianqianjie.js';
import { prefixNext } from '../lines/inline.js';

const LINE_NUMBER = '[0-9０-９一二两三四五六七八九十百]+';
const LINE_TARGET = `线\\s*(?:[#＃第]\\s*)?${LINE_NUMBER}|第\\s*${LINE_NUMBER}\\s*条\\s*线(?![索路])|线(?:卡片?|列表|面板|模块)|(?:已有|现有|当前|这条|那条)的?线(?![索路])|构画(?:里|中)?的?(?:线(?![索路])|平行事件)`;
const LINE_REQUEST = new RegExp(`(?:${LINE_TARGET})|(?:查|看|改|编辑|更新|讨论)(?:一?下)?\\s*(?:(?:平行事件|事件线|剧情线|伏笔线|支线)|线(?=$|[\\s，。？！?吧呢啊]))`, 'u');
const LINE_EXCLUDED = new RegExp(`(?:先别|别|不要|不用|无需|暂不|先不)\\s*(?:看|查|读|参考|考虑|用|带上|带入)\\s*(?:${LINE_TARGET}|线(?![索路]))|(?:${LINE_TARGET})\\s*(?:先|暂时?)?不(?:看|管|查|考虑|参考)`, 'u');
const MATERIAL_FOLLOW_UP = new RegExp(`第\\s*${LINE_NUMBER}\\s*条(?=$|[\\s，。？！?呢呀啊]|怎么|可以|能|该|写|是什么|改|调整)|(?:[这那]一?|上一)(?:条|项|道|份|套|篇|段)(?=$|[\\s，。？！?呢呀啊]|怎么|可以|能|该|改|调整)|(?:接着|继续)\\s*(?:按它|聊这个)|(?:刚刚|刚才|上次)的?(?:推荐|方案|安排|结果)`, 'u');
const NAMED_MATERIAL_REFERENCE = /(?:第\s*)?\d+\s*(?:楼|层)|《[^》]+》|(?:展开|查找|读|看)\s*["“「]/u;
const CARD_REFERENCE = /(?:上一张|上张|这张|那张|刚才那张)\s*(?:(?:点|线)?卡片?|面草稿|(?=改|调整|重写))|刚才的(?:点卡片?|线卡片?|面草稿)|(?:把|将)(?:这条|那条)线(?![索路])/u;
const BODY_ONLY = /(?:只|仅)(?:按|看|用|依据|参考)(?:主楼)?正文/u;
const SKIP_READING = /(?:忽略|(?:先别|别|不要|不用|无需|暂不|先不)\s*(?:看|查|读|参考|考虑|用|带上|带入))/u;
const CARD_MATERIALS = { schedule_widget: 'points', line_widget: 'lines', outline_widget: 'outline' };
const SPECIAL_MATERIALS = ['outline', 'points', 'lines', 'ledger', 'almanac', 'cold', 'menu', 'wardrobe', 'theater', 'coordinate'];
const SPACE_MATERIAL_RX = Object.freeze({
    outline: /(?:大纲|面规划|当前面|正式面|下一面|面草稿|面节点|规划到哪)|(?:查|看|改|讨论|生成|更新|整理|重写)(?:一下)?面(?=$|[\s，。？！?])|(?:按|照|根据)面(?=$|[\s，。？！?]|改|修改|调整|安排|更新)|当前点\s*(?:和|与|及|、)\s*面/u,
    points: new RegExp(`日程|点(?:卡片?|里|中|列表|面板|模块)|已有的点|当前点|构画(?:里|中)?的?点|${LINE_NUMBER}\\s*(?:条|个)\\s*点(?![钟名])`, 'u'),
    lines: LINE_REQUEST,
    ledger: /(?:刻度|暗历|暗账|伤情|病情|怀孕|孕期|约定|周期|待办|身心状态|伤好了没|没了结)/,
    date: /(?:故事日期|剧情日期|当前故事时间|今天几月|当前日期|几月几日|哪一天|节日|生日|纪念日|周年)/,
    almanac: /(?:日历|节日|生日|纪念日|周年|重要日期|轴日期|历表)/,
    calendar: /(?:历法|纪年|年号|月名|每月几天|几个月|历法月份)/,
    cold: /(?:冷知识|边角知识|已存知识|冷门知识)/,
    menu: /(?:今天吃点啥|菜单|上次的菜|(?:推荐|换)(?:一|几)道菜)/,
    wardrobe: /(?:衣橱|今天穿点啥|(?:上次|已有|已存)的?(?:穿搭|搭配))/,
    theater: /(?:棱(?:作品|模板|草稿|里|中|的|保存)|构画(?:里|中)?的?棱|小剧场|番外|已存作品|已保存作品|作品列表|模板列表)/,
    coordinate: /(?:坐标|收藏夹|收藏楼|收藏的楼|已存坐标|坐标收藏|锚点收藏|展开第\s*\d+\s*楼坐标正文)/,
    worldInfoDirectory: /世界书\s*(?:的\s*)?(?:目录|标题|条目列表|[这那]几)|世界书[^，。！？?\n]{0,24}(?:哪些|哪几|多少|有没有|(?:有|写|包含|收录|记载)[^，。！？?\n]{0,12}(?:什么|啥|吗))|(?:列出|查看|看看)(?:一下)?世界书\s*[里中内]?的?\s*(?:内容|条目)/u,
});
const textMatches = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

export function requestedSpaceMaterials(message) {
    const text = String(message || '');
    return Object.freeze(Object.fromEntries(Object.entries(SPACE_MATERIAL_RX).map(([key, rx]) => [key, rx.test(text)])));
}

export function classifySpaceIntent() {
    return Object.freeze({ action: 'semantic-route', kind: null, faq: true, pointContext: false, lineContext: false, recentWidget: null, allowedWidgetKinds: [...SPACE_WIDGET_KINDS], reason: '' });
}

function spaceMaterialSelection(message, pageHistory, parsers) {
    const requested = { ...requestedSpaceMaterials(message) };
    const skip = new Set();
    const clauses = message.split(/[，,。！？!?；;\n]/u);
    for (const clause of clauses) {
        if (!SKIP_READING.test(clause)) continue;
        const mentioned = requestedSpaceMaterials(clause);
        for (const key of SPECIAL_MATERIALS) if (mentioned[key]) skip.add(key);
    }
    if (LINE_EXCLUDED.test(message)) skip.add('lines');
    if (BODY_ONLY.test(message)) for (const key of SPECIAL_MATERIALS) skip.add(key);
    for (const key of skip) requested[key] = false;

    const lastOnPage = pageHistory.at(-1);
    const ignoresCard = clauses.some(clause => SKIP_READING.test(clause) && CARD_REFERENCE.test(clause));
    const previousCard = !ignoresCard && CARD_REFERENCE.test(message) ? latestSpaceWidget([lastOnPage], null, parsers) : null;
    const cardMaterial = CARD_MATERIALS[previousCard?.kind];
    const candidate = cardMaterial && !skip.has(cardMaterial) ? { message: lastOnPage, kind: previousCard.kind } : null;
    if (candidate) requested[cardMaterial] = true;

    let referenceMessage = '';
    const followUp = MATERIAL_FOLLOW_UP.test(message);
    const direct = SPECIAL_MATERIALS.filter(key => requested[key]);
    const objectReference = NAMED_MATERIAL_REFERENCE.test(message) || (direct.length === 1 && ['theater', 'coordinate'].includes(direct[0]));
    if (direct.length <= 1 && !requested.worldInfoDirectory && !candidate && !ignoresCard && (followUp || objectReference)) {
        const userTurns = pageHistory.filter(item => item.role === 'user').slice(-3).reverse();
        for (const { content } of userTurns) {
            if (BODY_ONLY.test(content) || SKIP_READING.test(content) || LINE_EXCLUDED.test(content)) break;
            const previous = requestedSpaceMaterials(content);
            const sources = SPECIAL_MATERIALS.filter(key => previous[key]);
            const [source] = sources;
            const storedObject = source === 'theater' || source === 'coordinate';
            if (sources.length === 1 && !skip.has(source) && (!direct.length || direct[0] === source) && (followUp || storedObject)) {
                requested[source] = true;
                if (storedObject) referenceMessage = content;
            }
            if (sources.length || !MATERIAL_FOLLOW_UP.test(content)) break;
        }
    }
    return { requested, candidate, referenceMessage };
}

export function numberedSpaceLineList(raw, parseLines) {
    return (parseLines?.(raw) || []).map((line, index) => {
        const bits = [`#${index + 1}`, line.name || '(未命名)'];
        if (line.type) bits.push(`｜${line.type}`);
        if (line.stage) bits.push(`｜${line.stage}${line.stall ? '(停滞)' : ''}`);
        if (line.when) bits.push(`｜时间锚点：${line.when}`);
        bits.push(`｜${line.agency === 'player' ? '等待用户' : '世界推进'}`);
        if (line.desc) bits.push(`｜线卡描述：${line.desc}`);
        if (line.next) bits.push(`｜${prefixNext(line.next, line.stall)}`);
        return bits.join(' ');
    }).join('\n');
}

const pointOwnerHeading = (scope, userName) => scope.view === 'char'
    ? `【TA｜人物：${scope.charName}｜view="char" char="${String(scope.charName || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}"】`
    : `【我｜人物：${userName}｜view="user"】`;

export function numberedSpacePointGroups(scopes, numberedPoints, userName = '用户') {
    return (Array.isArray(scopes) ? scopes : []).map(scope => {
        const list = numberedPoints?.(scope.raw) || '';
        return list ? `${pointOwnerHeading(scope, userName)}\n${list}` : '';
    }).filter(Boolean).join('\n\n');
}

const readWithStatus = async (reader, label, ...args) => {
    try {
        const value = await reader?.(...args);
        return value ? String(value) : `【${label}未提供】本轮没有可用的${label}资料。`;
    } catch {
        return `【${label}读取失败】本轮无法读取${label}，不得据此编造或覆盖正式内容。`;
    }
};

const outlineMaterial = raw => ({ raw, status: raw ? '' : '【当前正式面为空】本轮没有可供修改的正式节点，不能据此编造节点。' });

const readOutlineMaterial = async (draft, hasSnapshotReader, projectionReader, target) => {
    if (draft) return outlineMaterial(draft.raw);
    if (hasSnapshotReader) return { raw: '', status: '【正式面读取失败】本轮无法读取完整正式面，不得据此编造或覆盖正式内容。' };
    if (projectionReader) {
        try {
            return outlineMaterial(String(await projectionReader(target) || ''));
        } catch {
            return { raw: '', status: '【正式面读取失败】本轮无法读取正式面，不得据此编造或覆盖正式内容。' };
        }
    }
    return { raw: '', status: '【正式面未提供】本轮没有正式面 reader，不能据此编造正式内容。' };
};

export function createSpaceContext(env = {}) {
    const readQianQianJie = createSpaceQianQianJieReader({ globalRef: env.qianQianJieGlobals, contextProvider: env.context, timeoutMs: env.qianQianJieTimeoutMs });
    const outlineDraftFromSnapshot = snapshot => {
        const raw = snapshot?.raw;
        return typeof raw === 'string' ? { raw, token: env.rawToken?.(raw) } : null;
    };
    const captureOutlineDraft = target => {
        try {
            const snapshot = env.readOutlineDraftSnapshot?.(target);
            return typeof snapshot?.then === 'function'
                ? Promise.resolve(snapshot).then(outlineDraftFromSnapshot).catch(() => null)
                : outlineDraftFromSnapshot(snapshot);
        } catch {
            return null;
        }
    };
    const buildMessages = async ({ target, outlineDraft = captureOutlineDraft(target), userMsg, historySnapshot = [], pageId = '1', pages = ['1'], signal }) => {
        const ctx = env.context?.() || {};
        const userName = ctx.name1 || '用户';
        const charName = ctx.name2 || '角色';
        const message = String(userMsg || '');
        const intent = classifySpaceIntent(message, historySnapshot, { pageId, parseAlmanac: env.parseAlmanac, parseEra: env.parseEra });
        const priorMessages = historySnapshot.at(-1)?.role === 'user' && textMatches(historySnapshot.at(-1).content, message) ? historySnapshot.slice(0, -1) : historySnapshot;
        const pageHistory = priorMessages.filter(item => spacePageId(item) === pageId);
        const { requested, candidate, referenceMessage } = spaceMaterialSelection(message, pageHistory, { parseAlmanac: env.parseAlmanac, parseEra: env.parseEra });
        const capturedOutline = outlineDraft instanceof Promise ? await outlineDraft : outlineDraft;
        const outlineSource = requested.outline ? await readOutlineMaterial(capturedOutline, !!env.readOutlineDraftSnapshot, env.readOutline, target) : null;
        const outlineRaw = outlineSource?.raw || '';
        let pointScopes = [];
        if (requested.points) {
            pointScopes = await env.readPointScopes?.(target);
            if (!Array.isArray(pointScopes)) {
                const legacyPointRaw = String(env.readPointRaw?.(target) || '');
                pointScopes = legacyPointRaw.trim() ? [{ view: 'user', charName: '', raw: legacyPointRaw, ts: null }] : [];
            }
        }
        const pointList = numberedSpacePointGroups(pointScopes, env.numberedPoints, userName);
        const lineRaw = requested.lines ? String(await env.readLineRaw?.(target) || '') : '';
        const lineList = requested.lines ? numberedSpaceLineList(lineRaw, env.parseLines) : '';
        const ledgerList = requested.ledger ? await readWithStatus(env.readLedgerText, '刻度', target) : '';
        const dateAnchor = await env.readStoryDateAnchor?.(ctx) || null;
        const storyDate = await readWithStatus(env.readStoryDate, '故事日期', ctx, dateAnchor);
        const almanacText = requested.almanac ? await readWithStatus(env.readAlmanacText, '轴日期', target, dateAnchor) : '';
        const calDescText = await readWithStatus(env.readCalendarText, '现行历法', target);
        const calDescForContract = calDescText.startsWith('【现行历法') ? '' : calDescText;
        const materialText = (await Promise.all([
            requested.cold && readWithStatus(env.readColdKnowledge, '冷知识'),
            requested.menu && readWithStatus(env.readDailyMenu, '今天吃点啥'),
            requested.wardrobe && readWithStatus(env.readWardrobe, '衣橱'),
            requested.theater && readWithStatus(env.readTheater, '棱作品与模板', target, ctx, message, referenceMessage),
            requested.coordinate && readWithStatus(env.readCoordinates, '坐标', target, ctx, message, referenceMessage),
        ])).concat([outlineSource?.status, calDescText.startsWith('【现行历法') ? calDescText : '']).filter(Boolean).join('\n\n');
        const settings = env.settings?.() || {};
        const faqText = buildSpaceHelpText(settings);
        const characterData = env.readCharacterData?.(ctx) || '';
        const historyMessages = stripWidgetsForApi(historySnapshot, { preserveCandidates: true, planningCandidate: candidate });
        const lastHistory = historyMessages.at(-1);
        if (lastHistory?.role === 'user' && String(lastHistory.content ?? '').trim() === message.trim()) historyMessages.pop();
        let memText = '';
        if (!settings.useQianQianJie) {
            try { memText = await env.readMemory?.(ctx, message) || ''; }
            catch (error) { if (error?.diagnosticCode !== 'memory-read') throw error; }
        }
        const previous = pageHistory.findLast(item => item.role === 'assistant' || item.role === 'user');
        const spaceDiscussion = [];
        let end = pageHistory.length - 1;
        if (pageHistory[end]?.role === 'user') {
            spaceDiscussion.push({ question: pageHistory[end--].content, pending: true });
        }
        for (; end >= 1 && spaceDiscussion.length < 3; end -= 2) {
            const reply = pageHistory[end];
            const question = pageHistory[end - 1];
            if (reply.role !== 'assistant' || question.role !== 'user') break;
            spaceDiscussion.push({ question: question.content, answer: reply.content, references: reply.worldInfoReferences });
            if (reply.worldInfoReferences) break;
        }
        const priorEvidence = previous?.role !== 'assistant' ? null : previous.qqjEvidence || (previous.qqjEvidenceRef
            ? pageHistory.findLast(item => item.role === 'assistant' && item.qqjEvidence?.id === previous.qqjEvidenceRef)?.qqjEvidence : null);
        const recentQuestions = pageHistory.filter(item => item.role === 'user').slice(-3).reverse().map(item => item.content);
        const lookup = await readQianQianJie({ ctx, target, message, priorEvidence, recentQuestions, signal });
        const recentCtx = await env.readRecent?.(ctx) || '';
        const { personaDesc = '', authorNote = '' } = env.readCardExtras?.(ctx) || {};
        const useCharacterPersona = settings.spaceUseCharacterPersona === true;
        const personaOverride = useCharacterPersona ? '' : String(settings.spacePersona || '').trim();
        const titleSupplementText = [message, outlineRaw, pointList, lineList, ledgerList, memText, recentCtx, personaDesc, characterData, authorNote, almanacText, calDescText, storyDate, materialText, personaOverride].filter(Boolean).join('\n\n');
        const worldInfo = await env.readWorldInfo?.(ctx, message, pageHistory, titleSupplementText, {
            includeTitleDirectory: requested.worldInfoDirectory,
            spaceDiscussion, signal,
        });
        const wiContext = typeof worldInfo === 'string' ? worldInfo : worldInfo?.text || '';
        const system = buildSpaceChatSystemPrompt({ userName, charName, personaDesc, characterData, authorNote, storyDate, outlineRaw, wiContext, memText, qqjMaterial: lookup?.material, recentCtx, pointList, lineList, ledgerList, almanacText, calDescText: calDescForContract, materialText, requestedMaterials: requested, faqText, personaOverride, useCharacterPersona, preferences: env.preferences?.(ctx) || { direction: env.lineDirection?.(ctx) || 'natural' }, intent });
        const sharedPages = pages.length > 1 || historySnapshot.some(item => spacePageId(item) === '2');
        const pageNote = sharedPages ? `\n【讨论窗口】当前在窗口${pageId}。以下两窗口记录按实际先后共享；窗口标记表示来源，不表示连续问答。` : '';
        const apiHistory = sharedPages ? historyMessages.map((item, index) => ({ ...item, content: `【窗口${spacePageId(historySnapshot[index])}】\n${item.content}` })) : historyMessages;
        const content = lookup?.images?.length ? [
            { type: 'text', text: userMsg },
            ...lookup.images.flatMap(image => [{ type: 'text', text: `${image.name}的已保存头像` }, { type: 'image_url', image_url: { url: image.url } }]),
        ] : userMsg;
        const messages = [{ role: 'system', content: system + pageNote }, ...apiHistory, { role: 'user', content }];
        if (worldInfo?.references) Object.defineProperty(messages, 'worldInfoReferences', { value: worldInfo.references, enumerable: false });
        if (lookup?.evidence) Object.defineProperty(messages, 'qqjEvidence', { value: lookup.evidence, enumerable: false });
        if (lookup?.evidenceRef) Object.defineProperty(messages, 'qqjEvidenceRef', { value: lookup.evidenceRef, enumerable: false });
        Object.defineProperty(messages, 'pointBaselines', { value: compactPointBaselines(pointScopes), enumerable: false });
        Object.defineProperty(messages, 'lineBaselines', { value: compactLineBaselines(lineRaw, requested.lines ? env.parseLines : null), enumerable: false });
        Object.defineProperty(messages, 'allowedWidgetKinds', { value: Object.freeze([...SPACE_WIDGET_KINDS]), enumerable: false });
        if (capturedOutline?.token) Object.defineProperty(messages, 'outlineRawToken', { value: capturedOutline.token, enumerable: false });
        return messages;
    };
    return Object.freeze({ buildMessages, captureOutlineDraft });
}
