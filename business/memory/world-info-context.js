import { getContext } from '../../../../../extensions.js';
import * as worldInfoCore from '../../../../../world-info.js';
import { getCharaFilename } from '../../../../../utils.js';
import * as scriptCore from '../../../../../../script.js';
import { safeDiagnosticLog } from '../../api/diagnostics.js';
import { ensureCurrentWiSelection, getWiExcludeSet, hasWiExcluded, getCharBookEntries } from '../../runtime/world-info-books.js';
import { worldInfoSelectionAllows } from '../../runtime/world-info-selection.js';
import { pointRawToken } from '../space/schema.js';
import { captureQianQianJieHostIdentity } from './qianqianjie.js';

export function createWorldInfoReader(showToast) {
    function worldInfoMaxContext(ctx) {
        try {
            const value = Number(typeof scriptCore.getMaxPromptTokens === 'function' ? scriptCore.getMaxPromptTokens() : NaN);
            if (Number.isFinite(value) && value > 0) return value;
        } catch {}
        const fallback = Number(ctx?.maxContext);
        return Number.isFinite(fallback) && fallback > 0 ? fallback : undefined;
    }

    function worldInfoGlobalScanData(ctx) {
        let fields = null;
        try {
            if (typeof ctx?.getCharacterCardFields === 'function') fields = ctx.getCharacterCardFields() || null;
        } catch {}
        const character = ctx?.characters?.[ctx?.characterId] || {};
        const data = character?.data || {};
        const cardValue = (field, ...fallbacks) => {
            const value = fields?.[field];
            if (value !== undefined && value !== null) return String(value);
            for (const fallback of fallbacks) if (typeof fallback === 'string') return fallback;
            return '';
        };
        const persona = ctx?.powerUserSettings?.persona_description;
        return {
            personaDescription: cardValue('persona', persona),
            characterDescription: cardValue('description', character.description, data.description),
            characterPersonality: cardValue('personality', character.personality, data.personality),
            characterDepthPrompt: typeof fields?.charDepthPrompt === 'string'
                ? fields.charDepthPrompt
                : cardValue('charDepthPrompt', character.extensions?.depth_prompt?.prompt, data.extensions?.depth_prompt?.prompt),
            scenario: cardValue('scenario', character.scenario, data.scenario),
            creatorNotes: cardValue('creatorNotes', character.creator_notes, data.creator_notes),
            trigger: 'quiet',
        };
    }

    function worldInfoCandidateKey(world, uid) {
        const book = String(world ?? '').trim();
        const id = String(uid ?? '').trim();
        return book && id ? `${book}::${id}` : '';
    }

    function worldInfoActivationEntries(result, mode) {
        if (!result || typeof result !== 'object') return null;
        const entries = mode === 'luker' ? result.activatedEntries : result.allActivatedEntries;
        if (mode === 'luker') {
            if (!Array.isArray(entries)) return null;
            return entries.filter(entry => entry && typeof entry === 'object' && worldInfoCandidateKey(entry.world, entry.uid));
        }
        if (!(entries instanceof Set)) return null;
        return [...entries].filter(entry => entry && typeof entry === 'object' && worldInfoCandidateKey(entry.world, entry.uid));
    }

    const WORLD_INFO_SCAN_BUDGET = 60000;
    let lastWorldInfoFailureNoticeKey = '';

    function estimateWorldInfoTokens(text) {
        const value = String(text || '');
        let bytes = 0;
        if (typeof TextEncoder === 'function') bytes = new TextEncoder().encode(value).length;
        else for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i);
            if (code <= 0x7f) bytes++;
            else if (code <= 0x7ff) bytes += 2;
            else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
            else bytes += 3;
        }
        return { tokens: bytes, exact: false };
    }

    async function countWorldInfoTokens(text) {
        const value = String(text || '');
        try {
            const counter = getContext()?.getTokenCountAsync;
            if (typeof counter === 'function') {
                const total = Number(await counter.call(getContext(), value));
                if (Number.isFinite(total) && total >= 0) return { tokens: total, exact: true };
            }
        } catch {}
        return estimateWorldInfoTokens(value);
    }

    function notifyWorldInfoActivationFailure(ctx) {
        const key = `${String(ctx?.chatId || ctx?.chatMetadata?.chat_id_hash || 'default')}:${Math.floor(Date.now() / 2000)}`;
        if (lastWorldInfoFailureNoticeKey === key) return;
        lastWorldInfoFailureNoticeKey = key;
        try { showToast('世界书激活失败，本次未注入世界书', null, true); } catch {}
    }

    async function resolveWorldInfoActivation(ctx, coreChat, { independentTrigger = false, scanBudgetTokens = WORLD_INFO_SCAN_BUDGET } = {}) {
        const actualMaxContext = worldInfoMaxContext(ctx);
        const scanPercent = Number(worldInfoCore.world_info_budget);
        const scanTarget = Number.isFinite(scanPercent) && scanPercent > 0
            ? Math.ceil((scanBudgetTokens + 2) * 100 / scanPercent) + 2
            : Math.max(scanBudgetTokens, WORLD_INFO_SCAN_BUDGET) * 4;
        const maxContext = independentTrigger ? Math.max(actualMaxContext || 0, scanTarget) : actualMaxContext;
        const includeNames = worldInfoCore.world_info_include_names !== false;
        const globalScanData = independentTrigger ? { trigger: 'quiet' } : worldInfoGlobalScanData(ctx);
        const simulate = ctx?.simulateWorldInfoActivation;
        let lukerFailed = false;
        if (typeof simulate === 'function') {
            try {
                const result = await simulate.call(ctx, {
                    coreChat,
                    dryRun: true,
                    type: 'quiet',
                    ...(maxContext ? { maxContext } : {}),
                    includeNames,
                    globalScanData,
                });
                const entries = worldInfoActivationEntries(result, 'luker');
                if (!entries) throw new Error('invalid Luker world-info activation result');
                return { supported: true, keys: new Set(entries.map(entry => worldInfoCandidateKey(entry?.world, entry?.uid)).filter(Boolean)) };
            } catch (error) {
                console.warn('[构画] Luker 世界书激活失败，回退兼容模式', safeDiagnosticLog('world-info', 'activation', error));
                lukerFailed = true;
            }
        }
        const check = worldInfoCore.checkWorldInfo;
        if (typeof check === 'function') {
            try {
                const chatForWI = coreChat.map(message => {
                    const text = String(message.mes ?? message.content ?? '').trim();
                    if (!includeNames) return text;
                    return `${String(message.name || '').trim()}: ${text}`;
                }).filter(Boolean).reverse();
                const result = await check(chatForWI, maxContext, true, globalScanData);
                const entries = worldInfoActivationEntries(result, 'native');
                if (!entries) throw new Error('invalid native world-info activation result');
                return { supported: true, keys: new Set(entries.map(entry => worldInfoCandidateKey(entry?.world, entry?.uid)).filter(Boolean)) };
            } catch (error) {
                console.warn('[构画] 原生世界书激活失败，回退兼容模式', safeDiagnosticLog('world-info', 'activation', error));
            }
        }
        return { supported: false, failed: true, keys: new Set(), lukerFailed };
    }

    const WORLD_INFO_PERSON_CATEGORIES = /^(?:人物|人物索引|人物主卡|角色|角色索引|character|characters|char)$/iu;
    const WORLD_INFO_PERSON_LIST_QUERY = /(?:(?:几个|多少|有哪些|所有|全部|各个).{0,8}(?:人物|角色|char|character)|(?:人物|角色|char|character).{0,8}(?:介绍|资料|有哪些|几个|多少))/iu;
    const WORLD_INFO_GROUP_REFERENCE = /(?:他们|她们|它们|这(?:[一二两三四五六七八九十\d]+)(?:个|位|人)(?!点|天|日|日期|时间|周|月|年|事项|事件)|这(?:几|些)(?:个|位)?(?:人|人物|角色|char|character)|每个(?:人物|角色|char|character)|各个(?:人物|角色|char|character)|全部(?:人物|角色|char|character)|所有(?:人物|角色|char|character))/iu;
    const WORLD_INFO_ALL_ROLES = /(?:(?:每个|各个|全部|所有|全体)(?:人物|角色|char|character)|(?:人物|角色|char|character)(?:全部|所有|全体))/iu;
    const WORLD_INFO_ROSTER_QUERY = /(?:(?:几个|多少|有哪些|都有哪些|一共.{0,6})(?:人物|角色|char|character)|(?:人物|角色|char|character).{0,8}(?:有哪些|几个|多少|总数))/iu;
    const WORLD_INFO_SPIRIT_TOPIC = /(?:精神体|精神结构|守护灵|魂兽)/u;
    const WORLD_INFO_GROUP_INFO_TOPIC = /(?:精神体|精神结构|守护灵|魂兽|性格|介绍|背景|人设|人物资料|角色资料|是谁|经历|特点|喜好|详细说说|外貌|能力|职业|身份)/u;

    function worldInfoPersonSubject(title) {
        for (const [, category, rawSubject] of String(title || '').matchAll(/<([^|<>]+)\|([^<>]+)>/gu)) {
            if (WORLD_INFO_PERSON_CATEGORIES.test(category.trim())) return rawSubject.trim();
        }
        return '';
    }

    function worldInfoCountFromPhrase(text) {
        const match = String(text || '').match(/(?<!第)([0-9０-９一二两三四五六七八九十]+)\s*(?:个|位|人|名)/u);
        if (!match) return null;
        const value = match[1].replace(/[０-９]/gu, digit => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
        if (/^\d+$/u.test(value)) return Number(value);
        const digits = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
        if (value === '十') return 10;
        if (value.startsWith('十')) return 10 + (digits[value.slice(1)] || 0);
        if (value.endsWith('十')) return (digits[value[0]] || 0) * 10;
        if (value.includes('十')) {
            const [tens, ones] = value.split('十');
            return (digits[tens] || 1) * 10 + (digits[ones] || 0);
        }
        return digits[value] ?? null;
    }

    // 回指 roster 只由当前可用的人物主卡／索引标题给出；先前 assistant 正文不可信，也不进入宿主扫描。
    function resolveWorldInfoGroupReference(query, priorHistory, selectedEntries) {
        const text = String(query || '').trim();
        const isAllRoles = WORLD_INFO_ALL_ROLES.test(text);
        const isGroupReference = WORLD_INFO_GROUP_REFERENCE.test(text);
        if (!isAllRoles && !isGroupReference) return { recognized: false };
        // 只有本轮明确询问人物资料时才接管回指；“他们呢”和日程／点／日期问句留给原问题路径。
        if (!WORLD_INFO_GROUP_INFO_TOPIC.test(text)) return { recognized: false };

        const names = [...new Set(selectedEntries.map(entry => worldInfoPersonSubject(entry.title)).filter(Boolean))];
        if (!names.length) return { recognized: true, names: [] };
        const checkCount = phrase => {
            const count = worldInfoCountFromPhrase(phrase);
            return count === null || count === names.length;
        };
        if (isAllRoles) return { recognized: true, names: checkCount(text) ? names : [] };

        const currentCount = worldInfoCountFromPhrase(text);
        if (currentCount !== null) return { recognized: true, names: currentCount === names.length ? names : [] };

        const recentUserTurns = (Array.isArray(priorHistory) ? priorHistory : [])
            .filter(item => item?.role === 'user' && String(item.content || '').trim())
            .slice(-5);
        let anchored = false;
        for (let index = recentUserTurns.length - 1; index >= 0; index--) {
            const previous = String(recentUserTurns[index].content || '').trim();
            if (WORLD_INFO_ROSTER_QUERY.test(previous)) {
                anchored = true;
                break;
            }
            if (WORLD_INFO_GROUP_REFERENCE.test(previous) && WORLD_INFO_GROUP_INFO_TOPIC.test(previous)) {
                const count = worldInfoCountFromPhrase(previous);
                if (count !== null && count !== names.length) return { recognized: true, names: [] };
                if (count !== null) anchored = true;
                if (anchored) break;
                continue;
            }
            break;
        }
        return { recognized: true, names: anchored ? names : [] };
    }

    function worldInfoReferenceTriggerText(query, names, entries) {
        const topics = [...new Set([...String(query || '').matchAll(new RegExp(WORLD_INFO_GROUP_INFO_TOPIC.source, 'gu'))].map(([topic]) => topic))];
        const spiritCategories = WORLD_INFO_SPIRIT_TOPIC.test(query)
            ? [...new Set(entries.flatMap(entry => {
                const title = String(entry.title || '');
                const matches = [...title.matchAll(/<([^|<>]+)\|([^<>]+)>/gu)];
                return matches.filter(([, , subject]) => names.includes(subject.trim()))
                    .map(([, category]) => category.trim())
                    .filter(category => /(?:精神|守护灵|魂兽)/u.test(category));
            }))]
            : [];
        // 旧世界书主 key 是无空格的“姓名+主题”；保留原问题用于语义标题补充，并并列提供连续 keyword phrase。
        return names.map(name => [name, query, ...spiritCategories, ...topics.map(topic => `${name}${topic}`)].join(' ')).join('\n');
    }

    function worldInfoTitleMatches(entry, query) {
        const title = String(entry?.title || '').trim();
        const text = String(query || '').trim();
        if (!title || !text) return false;
        const structured = [...title.matchAll(/<([^|<>]+)\|([^<>]+)>/gu)];
        for (const [, rawCategory, rawSubject] of structured) {
            const category = rawCategory.trim();
            const subject = rawSubject.trim();
            if (WORLD_INFO_PERSON_CATEGORIES.test(category)) {
                if (subject.length > 1 && text.includes(subject)) return true;
                if (WORLD_INFO_PERSON_CATEGORIES.test(category) && WORLD_INFO_PERSON_LIST_QUERY.test(text)) return true;
                continue;
            }
            // Structured titles require both their category and subject in the actual request;
            // a shared character name alone must not pull relation, location, or adult entries.
            if (category.length > 1 && subject.length > 1 && text.includes(category) && text.includes(subject)) return true;
        }
        const plainTitle = title.replace(/<([^|<>]+)\|([^<>]+)>/gu, '$1 $2').replace(/[<>]/gu, '').replace(/[|｜]/gu, ' ').replace(/\s+/gu, ' ').trim();
        return plainTitle.length > 2 && text.includes(plainTitle);
    }

    function worldInfoPersonTitleMatches(entry, text) {
        const source = String(text || '');
        if (!source) return false;
        return [...String(entry?.title || '').matchAll(/<([^|<>]+)\|([^<>]+)>/gu)]
            .some(([, rawCategory, rawSubject]) => WORLD_INFO_PERSON_CATEGORIES.test(rawCategory.trim())
                && rawSubject.trim().length > 1 && source.includes(rawSubject.trim()));
    }

    function worldInfoKeyMatchesText(text, rawKey, entry, ctx) {
        const key = String(typeof ctx?.substituteParams === 'function' ? ctx.substituteParams(rawKey) : rawKey || '').trim();
        if (!key) return false;
        const regex = worldInfoCore.parseRegexFromString?.(key);
        if (regex) {
            regex.lastIndex = 0;
            return regex.test(text);
        }
        const caseSensitive = entry.caseSensitive ?? worldInfoCore.world_info_case_sensitive;
        const haystack = caseSensitive ? String(text) : String(text).toLowerCase();
        const needle = caseSensitive ? key : key.toLowerCase();
        if (!(entry.matchWholeWords ?? worldInfoCore.world_info_match_whole_words)) return haystack.includes(needle);
        if (needle.split(/\s+/u).length > 1) return haystack.includes(needle);
        const escaped = needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        return new RegExp(`(?:^|\\W)(${escaped})(?:$|\\W)`).test(haystack);
    }

    function worldInfoTitleSupplementAllows(entry, triggerText, ctx) {
        const prepared = entry?.embedded && !entry.spaceHostOnly ? worldInfoSpaceEntry(entry) : entry;
        if (prepared?.spaceHostOnly) return false;
        const raw = prepared?.activationEntry || {};
        if (raw.disable === true || (Array.isArray(raw.triggers) && raw.triggers.length && !raw.triggers.includes('quiet'))) return false;
        if (!worldInfoCharacterFilterAllows(raw.characterFilter)) return false;
        // These outcomes depend on host chat/timed-effect state; a title-only path has no safe read-only equivalent.
        if (worldInfoHasActivationDecorator(entry) || raw.decorators?.includes?.('@@dont_activate') || raw.decorators?.includes?.('@@activate') || raw.constant || raw.group || raw.delay || raw.delayUntilRecursion || raw.cooldown || raw.sticky) return false;
        // A simple person card may be absent from the host dry-run because its scan budget
        // was consumed earlier; the title fallback still honors every readable author gate.
        const secondary = raw.selective === true && Array.isArray(raw.keysecondary) ? raw.keysecondary.filter(value => String(value || '').trim()) : [];
        if (secondary.length) {
            const matched = secondary.map(key => worldInfoKeyMatchesText(triggerText, key, raw, ctx));
            const logic = raw.selectiveLogic ?? worldInfoCore.world_info_logic?.AND_ANY ?? 0;
            const rules = worldInfoCore.world_info_logic || { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 };
            const pass = logic === rules.AND_ANY ? matched.some(Boolean)
                : logic === rules.NOT_ALL ? matched.some(value => !value)
                    : logic === rules.NOT_ANY ? !matched.some(Boolean)
                        : logic === rules.AND_ALL ? matched.every(Boolean) : false;
            if (!pass) return false;
        }
        // 低概率是否命中只由宿主本轮 dry-run 决定；标题补充不可再掷一次概率。
        if (raw.useProbability && Number(raw.probability) !== 100) return false;
        return true;
    }

    function worldInfoCharacterFilterAllows(filter) {
        const names = filter?.names;
        if (Array.isArray(names) && names.length) {
            const includesName = names.includes(getCharaFilename());
            if (filter.isExclude ? includesName : !includesName) return false;
        }
        // Tag filters need host tag-map state for a read-only applicability check.
        return !Array.isArray(filter?.tags) || !filter.tags.length;
    }

    const WORLD_INFO_DISCUSSION_LIMIT = 12;
    const WORLD_INFO_TOPIC_CHANGE = /换(?:个|一个|下)?话题|聊(?:点|些)?别的|(?:先)?不谈(?:这个|刚才|上一|前面)|change the (?:subject|topic)/iu;
    const WORLD_INFO_REFERENCE_QUESTION = /^(?:[那这](?:个|条|段)?|(?:你)?刚才(?:说的|那[段条个])?)\s*(?:又?是?(?:什么意思|怎么回事|怎么说|什么依据)|为什么|的?依据|的?出处|从哪[里儿]看)/u;
    const WORLD_INFO_DISCUSSION_FILLER = new Set('不是 奇怪 永远 一个 另一 个人 接受 一直 如果 要是 什么时候 究竟 才能 怎么 什么 为什么 怎么回事 可以 多少 哪些 比较 有点 之后 还会 不会 世界书 设定 事情 故事 人物 刚才 觉得 这里 那里 真的 介绍 角色'.split(' '));
    const worldInfoDiscussionSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;

    function worldInfoDiscussionIdentity(ctx) {
        const { hostChatId, characterLocator, personaLocator } = captureQianQianJieHostIdentity(ctx);
        return hostChatId ? JSON.stringify([hostChatId, characterLocator, personaLocator]) : '';
    }

    function worldInfoDiscussionKeywords(entry) {
        const keys = entry.activationEntry?.key ?? entry.activationEntry?.keys;
        return (Array.isArray(keys) ? keys : [keys]).map(key => String(key ?? '').trim()).filter(Boolean);
    }

    function worldInfoDiscussionEntrySignature(entry) {
        // A source and UID can be reused. Keep the subject/trigger signature so edits to its body still use current text.
        return pointRawToken(JSON.stringify([entry.title, worldInfoDiscussionKeywords(entry).sort()]));
    }

    function worldInfoHasActivationDecorator(entry) {
        const leading = String(entry.activationEntry?.content || entry.content || '').match(/^(?:@@[^\n]*(?:\n|$))+/u)?.[0] || '';
        return /^@@@?(?:dont_activate|activate)/mu.test(leading);
    }

    function worldInfoSpaceEntry(entry) {
        if (!entry.embedded) return entry;
        const raw = entry.activationEntry || {};
        const converted = worldInfoCore.convertCharacterBook?.({ entries: [{ ...raw, id: entry.uid }] })?.entries?.[entry.uid];
        return converted ? { ...entry, activationEntry: { ...raw, ...converted, characterFilter: raw.characterFilter } } : { ...entry, spaceHostOnly: true };
    }

    function worldInfoSpaceSupplementAllows(entry, question, ctx) {
        return !entry.spaceHostOnly && worldInfoTitleSupplementAllows(entry, question, ctx);
    }

    function worldInfoDiscussionQuestion(question) {
        const text = String(question || '').trim().slice(0, 2000);
        const lower = text.toLowerCase();
        const words = worldInfoDiscussionSegmenter ? Array.from(worldInfoDiscussionSegmenter.segment(lower), item => item.isWordLike ? item.segment : '') : lower.match(/[\p{L}\p{N}]+/gu) || [];
        return {
            text, topicChanged: WORLD_INFO_TOPIC_CHANGE.test(text),
            reference: WORLD_INFO_REFERENCE_QUESTION.test(text),
            shortPronoun: text.length <= 16 && /^(?:那[， ]*)?[他她它](?=[\p{L}])/u.test(text),
            terms: [...new Set(words.filter(word => word.length > 1 && !WORLD_INFO_DISCUSSION_FILLER.has(word)))],
        };
    }

    function selectSpaceDiscussionWorldInfo(ctx, question, turns, identity, selected, included) {
        if (!identity || !turns.length) return [];
        const matchesAnchor = (entry, query) => worldInfoTitleMatches(entry, query)
            || worldInfoDiscussionKeywords(entry).some(key => worldInfoKeyMatchesText(query, key, entry.activationEntry || {}, ctx));
        const subjectEntries = selected.filter(entry => {
            if (worldInfoPersonSubject(entry.title)) return true;
            const subject = /^\p{Script=Han}{2,4}$/u.test(entry.title || '') ? entry.title : '';
            return subject && worldInfoDiscussionKeywords(entry).some(key => subject.endsWith(key));
        });
        const discussionQuestion = text => {
            const tokens = worldInfoDiscussionQuestion(text);
            return { ...tokens, namesSubject: subjectEntries.some(entry => matchesAnchor(entry, tokens.text)) };
        };
        const discussionTurn = turn => ({ question: discussionQuestion(turn.question), answer: String(turn.answer || '').slice(0, 8000).toLowerCase() });
        const relevant = (entry, query, previous, uniqueSource) => {
            if (query.topicChanged || (query.namesSubject && !matchesAnchor(entry, query.text))) return false;
            if (uniqueSource && (query.reference || (query.shortPronoun && subjectEntries.includes(entry)))) return true;
            const body = String(entry.content || '').toLowerCase();
            // Earlier model wording corroborates a topic only after the source has been established separately.
            return query.terms.some(word => body.includes(word) && (previous.question.terms.includes(word) || previous.answer.includes(word)));
        };
        const current = discussionQuestion(question);
        if (current.topicChanged) return [];
        const eligible = (entry, query) => worldInfoSpaceSupplementAllows(entry, query, ctx);
        const previousIndex = turns[0].pending ? 1 : 0;
        const prior = turns[previousIndex]?.references;
        const available = selected.filter(entry => entry.content && !included.has(worldInfoCandidateKey(entry.source, entry.uid)) && eligible(entry, current.text));
        if (prior) {
            if (prior.identity !== identity || !Array.isArray(prior.entries)) return [];
            const sources = new Map(prior.entries.slice(0, WORLD_INFO_DISCUSSION_LIMIT).map(ref => [worldInfoCandidateKey(ref?.source, ref?.uid), ref?.signature]));
            const pending = previousIndex ? discussionTurn(turns[0]) : null;
            const previous = discussionTurn(turns[previousIndex]);
            const allowReference = sources.size === 1;
            return available.filter(entry => sources.get(worldInfoCandidateKey(entry.source, entry.uid)) === worldInfoDiscussionEntrySignature(entry)
                && relevant(entry, current, pending || previous, allowReference)
                && (!pending || relevant(entry, pending.question, previous, allowReference)));
        }

        // 旧版对话只有问答文本。从本窗口最近的用户问句找锚点；此前的答复不参与激活。
        const chain = [];
        for (const turn of turns) {
            if (turn.references) break;
            const earlier = discussionTurn(turn);
            const anchors = turn.pending ? [] : available.filter(entry => matchesAnchor(entry, earlier.question.text) && eligible(entry, earlier.question.text));
            const allowReference = anchors.length === 1;
            const matches = anchors.filter(entry => relevant(entry, current, chain[0] || earlier, allowReference)
                && chain.every(({ question }, index) => relevant(entry, question, chain[index + 1] || earlier, allowReference)));
            if (matches.length) return matches.slice(0, WORLD_INFO_DISCUSSION_LIMIT);
            if (earlier.question.topicChanged || (!turn.pending && earlier.question.namesSubject)) break;
            chain.push(earlier);
        }
        return [];
    }

    async function buildWorldInfoContext(ctx, { triggerText, titleSupplementText = '', triggerMode = 'query', referenceHistory, onGenerationPhase, signal, includeTitleDirectory = false, spaceDiscussion } = {}) {
        const reportPhase = phase => { try { onGenerationPhase?.(phase); } catch {} };
        const identity = spaceDiscussion && worldInfoDiscussionIdentity(ctx);
        const throwIfAborted = () => {
            if (signal?.aborted || (identity && worldInfoDiscussionIdentity(getContext()) !== identity)) throw new DOMException('The operation was aborted.', 'AbortError');
        };
        const resultWithReferences = (text, entries = []) => spaceDiscussion ? { text, references: { identity, entries } } : text;
        reportPhase('world-info-books');
        const scanEntries = triggerText !== undefined ? await getCharBookEntries(ctx, { includeExcluded: true }) : null;
        throwIfAborted();
        const excluded = getWiExcludeSet();
        const entries = scanEntries
            ? scanEntries.filter(entry => !hasWiExcluded(entry.source, excluded))
            : await getCharBookEntries(ctx);
        const loadFailures = (scanEntries || entries).loadFailures || [];
        if (loadFailures.length) {
            showToast('有世界书未能读取，本次材料可能不完整。请检查世界书状态和读取权限。', null, true);
            for (const failure of loadFailures) {
                console.warn('[构画] 世界书读取失败', {
                    book: failure.name,
                    scope: failure.scope,
                    ...safeDiagnosticLog('world-info', 'request', failure.error),
                });
            }
        }
        throwIfAborted();
        const selectReadable = list => {
            const selection = ensureCurrentWiSelection(ctx, list);
            return list.filter(entry => worldInfoSelectionAllows(selection, entry.key) && entry.hostEnabled !== false);
        };
        const initiallySelected = selectReadable(entries);
        let effectiveTriggerText = triggerText;
        // 「间」可凭自己的历史快照解析回指；面内只有本轮明确要求全体角色时才能直接列名单。
        const explicitAllRosterQuery = WORLD_INFO_ALL_ROLES.test(String(triggerText || ''))
            && WORLD_INFO_GROUP_INFO_TOPIC.test(String(triggerText || ''));
        if (triggerText !== undefined && triggerMode === 'query' && (Array.isArray(referenceHistory) || explicitAllRosterQuery)) {
            const reference = resolveWorldInfoGroupReference(triggerText, referenceHistory, initiallySelected);
            if (reference.recognized && reference.names.length) {
                // 名单仅用于补充取材；未确认时保留原问句，不凭空扩展人物名单。
                effectiveTriggerText = worldInfoReferenceTriggerText(triggerText, reference.names, initiallySelected);
            }
        }
        // Opt-in callers provide a private scan snapshot: “间” passes only this question,
        // while manual outline creation passes only the current visible AI bodies sent as recent model context.
        // No prior user turns are copied into that scan, and ctx.chat remains untouched.
        const coreChat = effectiveTriggerText !== undefined
            ? (String(effectiveTriggerText || '').trim() ? [{ name: '', is_user: true, mes: String(effectiveTriggerText).trim() }] : [])
            : Array.isArray(ctx?.chat) ? ctx.chat.filter(message => {
            if (!message || message.is_system) return false;
            return String(message.mes ?? message.content ?? '').trim().length > 0;
        }) : [];
        let scanBudgetTokens = WORLD_INFO_SCAN_BUDGET;
        if (effectiveTriggerText !== undefined && scanEntries.length) {
            const content = [String(effectiveTriggerText || ''), ...scanEntries.map(entry => {
                const raw = String(entry.content || '');
                return typeof ctx?.substituteParams === 'function' ? ctx.substituteParams(raw) : raw;
            })].join('\n');
            scanBudgetTokens = (await countWorldInfoTokens(content)).tokens + scanEntries.length * 2 + 2;
            throwIfAborted();
        }
        reportPhase('world-info-activation');
        const activation = await resolveWorldInfoActivation(ctx, coreChat, {
            independentTrigger: effectiveTriggerText !== undefined,
            scanBudgetTokens,
        });
        // The host activation can finish after the caller timed out; suppress stale error UI/logs and all later work.
        throwIfAborted();
        const currentExcluded = spaceDiscussion ? getWiExcludeSet() : excluded;
        const selected = spaceDiscussion
            ? selectReadable((scanEntries || entries).filter(entry => !hasWiExcluded(entry.source, currentExcluded))).map(worldInfoSpaceEntry)
            : initiallySelected;
        const titleRows = includeTitleDirectory ? selected
            .filter(entry => worldInfoCharacterFilterAllows(entry.activationEntry?.characterFilter))
            .flatMap(entry => {
                const title = String(entry.title ?? '').replace(/\s+/gu, ' ').trim();
                return title ? [`- ${entry.source}｜${title}`] : [];
            }) : [];
        const titleDirectory = titleRows.length ? `【当前可读世界书标题目录】\n${titleRows.join('\n')}` : '';
        if (activation.failed) {
            notifyWorldInfoActivationFailure(ctx);
            console.warn('[构画] 世界书激活失败诊断', {
                ...safeDiagnosticLog('world-info', 'activation', null),
                candidateCount: entries.length,
                lukerAvailable: typeof ctx?.simulateWorldInfoActivation === 'function',
                nativeAvailable: typeof worldInfoCore.checkWorldInfo === 'function',
            });
            return resultWithReferences(titleDirectory);
        }
        const candidates = selected
            .filter(e => activation.keys.has(worldInfoCandidateKey(e.source, e.uid))
                || (effectiveTriggerText !== undefined
                    && (worldInfoTitleMatches(e, effectiveTriggerText) || worldInfoPersonTitleMatches(e, titleSupplementText))
                    && (spaceDiscussion ? worldInfoSpaceSupplementAllows(e, effectiveTriggerText, ctx) : worldInfoTitleSupplementAllows(e, effectiveTriggerText, ctx))))
            .filter(e => e.content);
        const carried = spaceDiscussion ? selectSpaceDiscussionWorldInfo(ctx, triggerText, spaceDiscussion, identity, selected,
            new Set(candidates.map(entry => worldInfoCandidateKey(entry.source, entry.uid)))) : [];
        const hostBudgetCap = Number(worldInfoCore.world_info_budget_cap);
        const hostBudgetPercent = Number(worldInfoCore.world_info_budget);
        const scanPrompts = Object.values(ctx?.extensionPrompts || {}).filter(prompt => prompt?.scan).length;
        if (effectiveTriggerText !== undefined && ((hostBudgetCap > 0 && hostBudgetCap < scanBudgetTokens) || !Number.isFinite(hostBudgetPercent) || hostBudgetPercent <= 0 || scanPrompts > 0)) {
            console.warn('[构画] 世界书宿主硬预算可能在构画筛选前省略后续命中项', {
                hostBudget: hostBudgetCap,
                hostBudgetPercent,
                estimatedScanTokens: scanBudgetTokens,
                scanPromptCount: scanPrompts,
                activatedCount: activation.keys.size,
                titleMatchedCount: selected.filter(e => worldInfoTitleMatches(e, effectiveTriggerText)).length,
                candidateCount: candidates.length,
                warning: '宿主 API 未返回预算溢出标记；硬上限或外部扫描 prompt 可能导致宿主在构画筛选前省略候选。',
            });
        }
        if (!candidates.length && !carried.length) return resultWithReferences(titleDirectory);
        const result = `【世界书】\n${[...candidates, ...carried].map(entry => entry.content).join('\n\n')}`;
        // Final diagnostics are observational only: never wait for the host tokenizer after selection; send chosen entries unchanged.
        const estimate = estimateWorldInfoTokens(result);
        console.info('[构画] 世界书注入诊断', {
            candidateCount: candidates.length + carried.length,
            activatedCount: activation.keys.size,
            estimatedTokens: estimate.tokens,
            exactCount: estimate.exact,
            warning: '构画不裁剪已命中的世界书；宿主扫描预算仍可能使宿主在构画筛选前省略候选。',
        });
        const references = spaceDiscussion ? [...carried, ...candidates]
            .filter(entry => worldInfoCandidateKey(entry.source, entry.uid) && !entry.activationEntry?.constant)
            .slice(0, WORLD_INFO_DISCUSSION_LIMIT)
            .map(entry => ({ source: entry.source, uid: String(entry.uid), signature: worldInfoDiscussionEntrySignature(entry) })) : [];
        return resultWithReferences(titleDirectory ? `${titleDirectory}\n\n${result}` : result, references);
    }

    return { worldInfoGlobalScanData, buildWorldInfoContext };
}
