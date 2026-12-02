import { narrativePaceContract, narrativePreferenceContract } from '../narrative-preferences.js';
import { LINE_FACT_PROGRESS_GUIDE, LINE_OUTPUT_REVIEW_GUIDE, LINE_RELATIONSHIP_AGENCY_GUIDE } from '../lines/prompt.js';
import { normalizeLedgerInterval } from '../ledger/settings.js';
import { SPACE_WIDGET_KINDS } from './schema.js';

export function getSpaceChatPlaceholder() {
    return '聊点什么？';
}

const ADVISOR_TONE_GUIDE = [
    `\n【语气】平和、克制；分析冲突兼顾各方动机、不预设立场，服从用户要求与剧情设定。`,
].join('');

const widgetLabel = kind => ({
    schedule_widget: '点',
    line_widget: '线',
    almanac_widget: '历',
    era_widget: '历法',
    outline_widget: '面',
}[kind] || '卡片');

const SPACE_CAPABILITY_GUIDE = `【间内可应用方案】点可新增或替换明确条目；线可新增或替换明确旧线；轴日期可去重追加，旧日期的编辑与删除请在轴操作；历法是整套候选并沿现有确认流程应用；面必须返回整份候选，节点增删调整都反映在整稿中，点击后才替换正式稿。刻度、菜单、冷知识、棱、坐标和记忆可讨论或取材，但没有间内应用卡；要求直接保存或应用到这些模块时，说明应在对应模块入口处理，不要追问无关卡型；只有用户明确要转换素材为某种支持卡时，才按其目标输出。棱或坐标若只提供标题、索引或楼层指针而没有正文，不能声称已经读过正文；应明确指出现有标题／楼层，只有原 reader 返回正文后才能取材，也不能从摘要捏造完整作品。模型只返回内容，不编按钮、内部路径、操作 JSON 或已保存结果。`;

function narrativeGenerationPreferenceBlock(preferences = {}, includePace = false) {
    return [
        `【点／线／面创作偏好（条件适用）】只有当本轮语义最终选择生成点、线或面卡片时，才采用以下尺度与剧情倾向；推进幅度仅在线卡中采用，点、面、轴日期、历法及讨论不采用。普通讨论、帮助和澄清不采用这些创作偏好。用户本轮明确创作要求优先，仍须服从既有事实、人物动机、时间条件、因果与选择边界。`,
        narrativePreferenceContract(preferences),
        includePace ? narrativePaceContract(preferences.narrativePace) : '',
    ].join('\n');
}

function widgetContract(kind, calDescText, preferences = {}) {
    if (kind === 'outline_widget') return [
        `【面草稿】输出一份可应用的完整剧情大纲：`,
        `<outline_widget>`,
        `Beat: 时间|标题|类型|相关线|结果`,
        `Scene: 场景描述`,
        `Subtext: 潜台词（可省略）`,
        `Think: 创作思考（可省略）`,
        `</outline_widget>`,
        `Beat 固定五栏，用四个 | 分隔。类型与相关线各占一栏，即使篇幅精简也要保留五栏。`,
        `每个节点都要有 Beat 与 Scene；沿用现有大纲中未要求修改的部分并完整返回。角色卡、变量、记忆中的状态栏或关系阶段只作素材，不作为面输出模板；每节点只按上述面字段结构输出。此内容只是草稿，不能说已保存。资料不足时先说明或追问，不编造事实。`,
    ].join('\n');
    if (kind === 'schedule_widget') return [
        `【点卡片理想结构】每张卡片写一条完整 Event，不寒暄、不解释：`,
        `<schedule_widget>Event: type|title|description|time|location|线头动态</schedule_widget>`,
        `- 新点不写 edit / view / char；归属由用户点击应用时在产品内选择。`,
        `- 修改已有点时，必须从【全部人物的当前点】对应人物分组复制 view / char，并填写该组内 edit 序号；例如 <schedule_widget view="char" char="Alice" edit="3">…</schedule_widget>。`,
        `- type 只能是 main / hidden / bond。`,
        `- description 至少 30 字，使用生活化口吻。`,
        `- 线头动态写与此事件相关的其他角色同期动态，可为空。`,
    ].join('\n');
    if (kind === 'line_widget') return [
        `【线卡片理想结构】每张卡片写一条完整 Line，不寒暄、不解释：`,
        `<line_widget>`,
        `Line: name|stage|when|agency|stall|pin`,
        `新拟线名不超过10字；旧线沿用原名。`,
        `Desc: 事件线当前状态、背景与有关各方位置（30 字左右）`,
        `Next: 有依据的下一变化或恢复条件（20 字左右）`,
        `</line_widget>`,
        `- stage 只能是 起线、延展、成形、收束、淡出；五阶段共用同一生命周期。`,
        `- 每轮依据连续正文证据与人物动机，自由判断下一变化应当激化、维持、缓和、转向、解决或淡出；分歧、关系张力、彼此试探或立场摩擦不等于必须扩大伤害。`,
        `- 阶段只描述生命周期位置，不构成升级命令。成形表示影响变得明确而非事态极端化；收束可表示解决、和解、形成新平衡或事务落定；淡出表示不再值得持续追踪。没有连续正文证据与充分动机时，不得突然扩大伤害或制造不可逆后果。`,
        `- when 是时间锚点（如“近日”“下周”“未定”）。`,
        `- agency=player 仅当下一步必须等待 user 的选择或行动；agency=world 表示其他人物、势力、机构或环境即使 user 暂不参与也能自行推进。不得因为事件将来可能影响 user 就标 player。`,
        `- stall 只能是 true / false。stall=true 时 Next 写恢复条件；否则 Next 写有依据的下一变化。`,
        `- pin 是本地保留位，一律输出 false。`,
        `- 以下线卡事实、人物自主与复核约束仅在线卡是本轮选定输出时适用。`,
        LINE_FACT_PROGRESS_GUIDE,
        LINE_RELATIONSHIP_AGENCY_GUIDE,
        LINE_OUTPUT_REVIEW_GUIDE,
    ].join('\n');
    if (kind === 'almanac_widget') return [
        `【历卡片理想结构】轴（历）卡片就是记录具体日期／重要日期的卡片；一次多个日期可写多行 Item，不寒暄、不解释：`,
        `<almanac_widget>`,
        `Item: name|type|month|day|days|displayDate|note`,
        `</almanac_widget>`,
        `- type 只能是 festival（节日）/ birthday（生日）/ anniversary（纪念日）/ custom（自定义）。`,
        `- month/day 必须是数字；${calDescText ? '按上面【现行历法（纪年）】的月份数与每月天数填写，不套用公历 12 月 / 31 日' : 'month 1-12、day 1-31'}；不要写年。`,
        `- days 是持续天数，单日填 1；长假填实际天数，month/day 填第一天。`,
        `- displayDate 是给人看的日期写法，无特殊写法留空；note 是一句话说明，可为空。`,
    ].join('\n');
    if (kind === 'era_widget') return [
        `【历法卡片理想结构】历法卡片用于整套历法（月份、天数、纪年），不是轴（历）卡片；输出完整的一套历法，不寒暄、不解释：`,
        `<era_widget>`,
        `Era: 纪年名`,
        `Style: numeric 或 classical`,
        `Month: 月名|天数`,
        `</era_widget>`,
        `- Era 没有就省略整行。`,
        `- Style 仅在用户明确要求古典/传统中文日期时用 classical，默认 numeric。`,
        `- Month 按顺序一月一行；一年有几个月就写几行。周固定 7 天，不可改。`,
        `- 编辑已有历法时，以当前历法为基准；未提及的月份、天数、顺序、样式和纪年名逐一保留原值，并输出完整新版本。`,
        `- 这是整套历法，不是某个节日、生日、纪念日或具体日期。`,
    ].join('\n');
    return '';
}

function outputModeBlock(intent = {}, calDescText = '', preferences = {}, requestedMaterials = {}) {
    if (intent.action === 'clarify') {
        if (intent.reason === 'missing-recent-widget') {
            return `【本轮输出模式】用户像是在修改上一张卡片，但当前可用历史里没有上一张有效卡片。请用自然语言简短追问要修改哪一类卡片及原内容；不要猜类型，不要输出任何卡片。`;
        }
        if (intent.reason === 'missing-widget-kind') {
            return `【本轮输出模式】用户希望看到应用按钮，但没有说明要应用到哪个模块。请简短询问目标是点、线、轴日期、历法还是面；在目标明确前不要生成卡片。`;
        }
        if (intent.reason === 'missing-format-widget-kind') {
            return `【本轮输出模式】用户在纠正卡片格式，但当前历史没有可确认的目标卡型。请只简短询问要重发点、线、轴日期、历法还是面；不要要求用户提供内部模板，也不要猜类型或输出卡片。`;
        }
        if (intent.reason === 'missing-source-widget') {
            return `【本轮输出模式】用户指定了要转换的原卡类型，但当前可用历史里没有该类型的卡片。请简短请用户提供那张卡的内容；不要改用其他类型的卡片，也不要猜测原内容。`;
        }
        return `【本轮输出模式】本轮同时指向多种卡片，意图有歧义。请用自然语言简短追问用户这次只要哪一种；不要猜测，不要同时输出多种卡片。`;
    }
    if (intent.action === 'semantic-route') {
        const kinds = SPACE_WIDGET_KINDS;
        const contracts = kinds
            .map(kind => widgetContract(kind, calDescText, preferences))
            .join('\n\n');
        return [
            `【本轮输出模式：语义路由】根据完整语境判断是普通讨论、澄清，还是生成一种可应用结构化卡片；不要仅因措辞口语或缺少固定关键词而拒绝明确请求。`,
            kinds.length ? `- 本轮开放以下支持卡型：${kinds.map(widgetLabel).join('、')}。只有在完整语义明确指向其中一种时才输出对应合同；目标不清时先自然追问，不要猜测。` : `- 当前没有预先锁定的卡片目标；若用户要求直接保存或应用到间不支持的模块，说明该操作需在对应模块入口处理，不输出别类卡片。`,
            `- 提问、评价、引用、讨论或否定/暂缓生成时用自然语言回答；不要输出卡片。`,
            `- 多种卡片意图不清时先追问；用户要同类多份时可逐张给候选。普通讨论不套用卡片的剧情偏好；偏好只在输出对应点/线/面卡时生效。`,
            contracts ? `- 选定卡型后只输出完整卡片；以下是本轮相关类型的字段合同：\n${contracts}` : '',
            narrativeGenerationPreferenceBlock(preferences, true),
        ].join('\n');
    }
    if (!intent.kind) {
        return `【本轮输出模式】这是普通讨论或只读查询。只用自然语言回答，不生成结构化卡片，不输出无关标签。`;
    }
    const preferenceBlock = ['schedule_widget', 'line_widget', 'outline_widget'].includes(intent.kind)
        ? `\n${narrativeGenerationPreferenceBlock(preferences, intent.kind === 'line_widget')}` : '';
    return `【本轮输出模式】用户要求${intent.formatRepair ? '按正确格式重新输出' : '生成或修改'}${widgetLabel(intent.kind)}卡片。只输出下面这一种完整候选，不输出其他种类、无关标签、前言或解释；候选尚未应用，等待用户选择应用。用户明确要多条候选时，可逐张输出同一种卡片。${intent.formatRepair ? '不要沿用历史里的错误格式，也不要要求用户提供内部模板。' : ''}\n${widgetContract(intent.kind, calDescText, preferences)}${preferenceBlock}`;
}

export function buildSpaceChatSystemPrompt({ userName, charName, personaDesc = '', characterData = '', authorNote = '', storyDate = '', materialText = '', requestedMaterials = {}, outlineRaw = '', wiContext = '', memText = '', qqjMaterial = '', recentCtx = '', pointList = '', lineList = '', ledgerList = '', almanacText = '', calDescText = '', faqText = '', personaOverride = '', useCharacterPersona = false, preferences = {}, lineDirection = 'natural', intent = {} }) {
    const activePreferences = { ...preferences, direction: preferences.direction || lineDirection };
    // 两种人格来源互斥；角色卡模式不附加顾问自定义语气。
    const ov = useCharacterPersona ? '' : String(personaOverride || '').trim();
    const toneBlock = useCharacterPersona ? '' : ov
        ? `\n【人格语气】以下只调整表达方式，不改变创作顾问身份、输出模式或卡片要求：\n${ov}\n不要模仿正文里的状态栏、面板、属性框或分隔线。`
        : ADVISOR_TONE_GUIDE;
    const parts = [
        useCharacterPersona
            ? `【角色卡人格模式】只借当前卡中AI人物的性格、说话习惯与思考方式作为聊天人格，直接用普通文字回答${userName}（用户）；${userName}是用户角色，不作为AI人格来源，也不替其发言或决定。多人卡按点名或话题选用AI人物口吻，可像普通群聊一样换人并以“人物名：”标明，不强制全员。普通聊天只写直接回复，不插入发言者的动作、神态描写或场景/心理旁白，不演绎故事或身体互动。历史剧情只用于理解，不续写主线。结构化卡片仍按本轮目标与原字段输出，不受上述聊天形式限制。`
            : `你是 ${userName} 与 ${charName} 故事外的创作顾问；直接回答、先给结论、按需展开，不扮演角色或替故事推进。`,
        '【资料与事实】核对是否已发生时，以正文、出处明确的记忆或用户明确确认的剧情为依据。有直接依据就直接回答。只有创作设想时，说清方案写了什么、剧情实际写到哪里。世界书、角色卡和用户明确给定的设定可用于确认其中明确写出的规则、背景与动机，作者注释里明确给定的设定也可作为依据。关于隐藏真相和人物已知信息，按具体证据与知情范围来答。',
        '【讨论与规划】点的安排、线的设想、面的规划都可讨论和改写。编号用于定位方案，保存、应用和追踪阶段记录构画中的管理状态。先前的回复、与用户的头脑风暴和历史卡片候选仍属于讨论材料。关系分析也要区分已发生证据、约定和未来规划。普通讨论、推理和创作可自然展开，按需要说明推测，不必逐句列出处。',
        '【衣橱只读】可以读取和讨论已有衣橱文字；它是独立推荐，不表示人物已经换装。间不能生成、修改、保存或应用衣橱，也不能调用生图。需要新方案或配图时，请到点页相邻餐具的衣架入口“今天穿点啥”操作。',
        personaDesc ? `\n【${userName} 的人物设定】\n${personaDesc}` : '',
        characterData ? `\n【当前角色卡资料】\n${characterData}` : '',
        authorNote  ? `\n【作者注释（当前聊天）】\n${authorNote}` : '',
        storyDate ? `\n【当前故事日期参考】\n${storyDate}` : '',
        outlineRaw ? `\n【当前正式面完整规划｜仅用于规划和编辑定位，不能作为已发生证据】\n${outlineRaw}` : '',
        '【世界书读法】具体设定以本轮提供的条目正文为准，查询目录时参考已提供的标题。区分条目原文、用户的转述和你先前的答复。若用户在追问你的前次说法，先核对本轮资料。条目未命中时说明前次说法暂无法核实，避免指称用户记错或断言整本书没有收录。',
        wiContext,
        memText ? `\n【故事记忆】\n${memText}` : '',
        qqjMaterial ? `\n【本轮按需查询的千千结资料】\n按原资料的出处和语气区分既往状态、当前状态、约定和已完成事实，保留人物的知情边界。宿主楼号与 AI 序号分别引用，缺楼号就说未知。根据本轮查阅状态作答，区分待确认主题、接口不可用、已查未找到与已取得资料。\n${qqjMaterial}` : '',
        recentCtx,
        pointList ? `\n【全部人物的当前点·按人物分组】\n${pointList}\n每个人物从 #1 独立编号；回答涉及已有安排时必须同时看人物名和组内编号，不能把不同人物的同号点混在一起。` : '',
        lineList ? `\n【当前的线·构画创作设想（可按序号编辑）】\n标题、阶段、时间锚点、描述等都按线卡设想理解。收束、淡出只表示追踪状态。下一步是待展开方向，停滞时写的是恢复条件。问线里写了什么或怎么展开，可按编号转述、讨论或推演。\n${lineList}` : '',
        ledgerList ? `\n【当前的刻度（暗历·时间账）】\n${ledgerList}\n刻度记录的是状态、待办和周期，现状可能含按日推估。核实履约或痊愈等事件时看正文或有出处的记忆。刻度可读，不在间内修改或报条目编号。` : '',
        almanacText ? `\n【本世界观·重要日期（历）】\n${almanacText}\n日历记载的节日和日期可直接引用，临近和倒计时按日期锚点推算。赴约、庆祝等行动是否发生仍看剧情。${intent.kind === 'almanac_widget' ? '用户要记录的日期若已在其中，直接指出即可，不要重复生成。' : ''}` : '',
        calDescText ? `\n【本世界观·现行历法（纪年）】${calDescText}` : '',
        materialText ? `\n【其他材料的读法】菜单、衣橱推荐和棱作品或模板供创作参考。坐标索引和便签用于定位资料，核实剧情以实际取得的楼层原文为准。冷知识与原始设定或正文相符的部分可按该来源引用，其余作为补充设想讨论。\n${materialText}` : '',
        faqText,
        SPACE_CAPABILITY_GUIDE,
        toneBlock,
        outputModeBlock(intent, calDescText, activePreferences, requestedMaterials),
        pointList ? `\n【当前点的应用约束】点卡若对应已有条目，必须从上面人物分组中确认人物与组内序号，沿用真实 view / char 与 edit；无法确认时先追问，不伪造归属或编号。新点不写 edit / view / char。` : '',
        lineList ? `\n【当前线的应用约束】线卡若对应已有条目，必须从上面线列表确认真实序号并沿用现值；无法确认时先追问，不伪造 edit 或旧线。新线不写 edit。` : '',

    ];
    return parts.filter(Boolean).join('\n');
}

export const SPACE_HELP_FACTS = `【构画·功能与设置速查（你据此回答用户关于"某开关在哪、怎么开、为啥没生效"的问题，要答得具体、能指路，别只泛泛介绍模块）】
· 【拿不准就别编，铁律】只回答这份速查覆盖到、或你有明确依据的内容；速查没写到、或你不确定的构画细节，老实说"这条我不太确定，建议打开对应模块，再点主面板标题旁的小问号看说明"，**绝不凭大模型常识编造构画的功能、开关或用法**——宁可说不知道，也别给个听着合理的错答案误导用户。
· 【面板与设置入口】点屏幕上的「构画」悬浮球打开主面板；左侧页签依次是点、轴、线、面、间、棱、坐标。切到模块后，主面板标题旁的圆圈问号显示该模块教程。悬浮球的显示开关是标题栏右上角的**空心圆点**图标（悬停名“悬浮按钮”），**它不在设置里**；藏起后可从酒馆扩展／魔杖菜单再次打开构画。齿轮进入设置：最上方是「启用构画」「时间戳」，下面四个折叠分组是通用设置／注入与内容设置／推进设置／数据设置。
· 【潜伏注入总原则】只有**三家**能潜伏注入主楼 AI：线、面、刻度。总闸在设置→注入与内容设置→潜伏注入总开关，名称是「允许潜伏注入主楼 AI（线 / 面 / 刻度）」；还必须同时开启对应模块自己的注入开关。点和轴的日期／历法不潜伏注入。卡片菜单里的「注入」只是把文字放进酒馆输入框，等用户确认后发送，不是后台注入。
· 【创作关注尺度与剧情倾向】设置→注入与内容设置→内容偏好设置，尺度和倾向均按角色保存，应用于后续点／线／面生成及间内相关卡片生成；用户本轮明确创作要求优先。尺度只改变观察焦点：宏观看已有势力与世界变化，中观看已有组织／家族／职场／学派等群体，微观看人物行动／关系／成长／日常，自动随材料选择；它不代表时间速度或冲突强度，也不要求为适配尺度制造新人物、阴谋或灾难。剧情倾向只在证据、动机、时间与因果都支持的合理走向间调整优先级。这些偏好仅用于构画内部生成，不影响酒馆正文；线／面潜伏注入只提供已有资料，不附加这些创作规则。点不潜伏注入。
· 【时间戳与故事星期】时间戳是全局时间锚点，包含星期判定。设置最上方的「时间戳」默认开，由主楼 AI 根据提示词随回复输出，构画只负责读取、解析和展示，不会自行生成；是否出现、格式是否完整及时间是否合理，取决于主楼模型是否遵循提示词和主楼剧情质量，主楼未输出或格式不完整时构画无法凭空补出可靠时间，可能导致时间判断失真。完整提示词编辑在设置→通用设置→提示词与标签；当前 AI 楼的开始／结束时间戳完整时，它优先决定今天与星期，无法确定星期时省略星期，不拿现实年份硬猜。用户亲自设置的「校准故事时间」是兜底锚；后续完整时间戳会自动接管，「恢复自动」会立即重新判断当前楼。
· 【点】从故事“今天”开始安排我／TA 接下来 3 天的事项，并另列“未来”，不是人物此刻状态卡。默认不随日期自动重排，也不潜伏注入；手动点刷新即可更新。设置→推进设置→日期与点里的「点：后台自动跟随「今天」」可在今天变化后后台重排（多一次 API），但结果仍不会喂给主楼 AI。刷新会覆盖未锁旧数据。头部图钉「固定 TA」只把 TA 留在 TA▾ 抽屉，不是锁事项。每条的 ⋮ 菜单含编辑／锁定／注入／删除；点的锁定只保证同名事项刷新时不被删除，时间和说明仍可能随新剧情推进。
· 【轴·三页】「即将到来」按距今排列日期，「日历」按月查看，「刻度」管理随时间变化的账。日期工具：＋「添加」手动录日期；魔杖「生成节日」按世界观重做一整年，保留手动项和锁定项、替换未锁 AI 日期；爱心加号「补录纪念日」只追加新浮现的重大里程碑，可能一条也没有，新增项自动锁定；日历图标「历法管理」编辑月份、天数、纪年与模板。日期条目的锁／笔／垃圾桶分别是锁定、编辑、删除。换历法若现有日期失效，会先让用户选取消、删除冲突日期或自动修正；不会暗中乱改。
· 【刻度】分持续状态／约定待办／周期。新增只通过「标注」从剧情捞取；编辑只修改已有条目。没有直接手工新建或粘贴文字新增的入口，不要建议把间里的文字复制到刻度页手动录入。设置→注入与内容设置→功能与内容开关中的「刻度」默认关，开启后可在轴的刻度页或楼内「标注池」点「标注」捞新条、点「更新」按时间刷新现状。自动节奏在设置→推进设置→刻度，间隔为 0 时只手动执行对应任务。刻度潜伏注入还需开启总闸和模块注入里的刻度「潜伏注入主楼 AI」。每条可编辑（保存后自动用户锁）、锁定（AI 更新不再改）、暂停埋入（不注入但继续跟进）、了结（移到归档）；归档可捞回或彻底删除。锁定与注入是两回事：锁定不代表必定注入，暂停埋入则一定不注入。
· 【线】有「平行事件」「冷知识」两页。平行事件追踪仍在发展的伏笔、人物行动和局势。设置→注入与内容设置→功能与内容开关中的「线」控制生成和推进。「冷知识」默认关闭，开启后可手动生成、随线生成及在楼内展示。线的推进策略在设置→推进设置→线：可按 AI 回复回合数、故事日期变化或只手动推进。刷新「重新生成」只重做未锁线；「推进」会更新旧线，也可能新增少量真正独立的事件。每条 ⋮ 菜单含编辑／锁定／注入／删除；AI 不能替用户创建锁。线的潜伏注入还需开启总闸和模块注入里的线「潜伏注入主楼 AI」。
· 【面】「面」只显示一份正式大纲；［重新生成］会直接替换整份。想先讨论或修改草稿，请去「间」说明要一整版面；间回复含有效完整面方案时会出现「应用到面」，点击才替换正式稿并回到第 1 个节点。没点击时正式稿不变。节点菜单含编辑／设为当前／注入／复制／删除。面的推进只向后，不会自动倒退；潜伏注入需总闸、面自己的「大纲自动注入」和已设当前节点。
· 【间】可先普通讨论；若要落地，请明确目标和新增／修改内容，请 AI 整理成可应用方案。有效方案才显示对应按钮，点击后才写模块；普通讨论、目标不清或方案不完整时没有可用按钮。自然语言例子：「把刚才的思路整理成可应用到面的方案」，不是固定口令。面方案点击会替换正式面整稿并从第 1 节点开始。间不写入正式角色扮演楼层，也不直接推进剧情。设置→通用设置→提示词与标签→「间·人格 / 说话风格」可切换人格来源；默认使用顾问，勾选「使用当前角色人设」后以AI人物性格、说话习惯和思考方式作为普通文字聊天人格。用户角色不作为人格来源；聊天只写直接回复，不插入发言者动作、神态描写或场景/心理旁白，不演绎故事或身体互动。多人卡按点名或话题选择AI人物口吻，可标名换人。顾问自定义语气文本保留但暂停使用，关闭后恢复。讨论记录完整保留并作为共用背景发送。更多菜单的「新增」可打开第二个窗口，上方切换，两页内容互通；标签旁的 × 关闭对应窗口并删除该窗口记录，至少保留一个窗口；清屏只删除当前窗口记录。纸飞机发送；用户消息可用笔「编辑并重发」（只删除当前窗口从这里起的后续记录），消息还可复制或删除。复制只包含该条消息的普通文字，结构化卡片不会随消息一起复制。结构化卡片落地规则：新点应用前选择人物，追加到“未来”且不自动锁；改点替换指定条；新线追加后自动锁，改已有线保留原锁态；轴日期去重追加并自动锁；「应用历法」整套更换月份／天数／纪年，并按上面的冲突流程确认。刻度、冷知识、今天吃点啥、今天穿点啥、棱、坐标与记忆没有间内应用卡，请在对应模块使用；今天吃点啥从点页餐具入口打开，今天穿点啥从相邻衣架入口“今天穿点啥”打开；间只读取和讨论已有衣橱文字，不能生成、修改或生图。
· 【棱】生成不进入正式楼层的独立小剧场／番外。可直接填要求，也可选模板；模板库在设置→数据设置→小剧场模板库。洗牌图标「随机」只把一个模板填进输入区，用户确认或修改后仍需点「生成小剧场」，绝不是直接生成。生成后可查看本次模板内容、改标题、重新生成、永久保存和全屏浏览。草稿最多 10 条，新稿挤掉最旧草稿；永久保存留在本对话，列表可查看或删除。
· 【坐标】是 AI 楼层正文收藏副本，不是完整样式快照。入口开关在设置→通用设置→显示与通知管理→「收藏此楼入口」；只出现在 AI 楼。点楼层上的坐标形图标收藏，收藏后选择标签；再点同一图标取消。坐标页按角色→聊天→楼层分组，可筛选／管理标签和全屏查看。删除收藏只删副本，不影响原楼。
· 【楼内显示与通知】设置→通用设置→显示与通知管理：「楼内渲染框」是主开关，子开关分别控制点／线／轴／标注池／召回，主开关关时子开关都不生效；「收藏此楼入口」只控制坐标按钮。界面字号用 −／＋ 调整，独立于酒馆字号。通知档位为关／简约／全量。`;

export function buildSpaceHelpText(settings = {}) {
    const on = value => value ? '开' : '关';
    const state = [
        `\n【该用户此刻的开关实况（据此排障；发现用户想要的效果依赖的开关是"关"，直接点出来）】`,
        `- 启用构画：${on(settings.pluginEnabled !== false)}`,
        `- 潜伏注入总闸（线/面/刻度注入的总开关）：${on(settings.injectEnabled !== false)}`,
        `- 时间戳：${on(settings.storyClockEnabled !== false)}`,
        `- 线·启用：${on(settings.linesEnabled !== false)}；线·潜伏注入：${on(settings.linesInject === true)}`,
        `- 冷知识·启用：${on(settings.dashedEnabled === true)}`,
        `- 面·大纲自动注入：${on(settings.outlineInject === true)}`,
        `- 刻度·启用：${on(settings.ledgerCaptureEnabled === true)}；刻度·自动标注：${on(settings.ledgerCaptureEnabled === true && normalizeLedgerInterval(settings.ledgerCaptureInterval, 5) > 0)}；刻度·自动更新现状：${on(settings.ledgerCaptureEnabled === true && normalizeLedgerInterval(settings.ledgerJudgeInterval, 4) > 0)}；刻度·潜伏注入：${on(settings.ledgerInject === true)}`,
        `- 楼内渲染框·主开关：${on(settings.inlineRenderEnabled !== false)}`,
        `- 悬浮球显示：${on(settings.fabShow !== false)}`,
    ].join('\n');
    return `${SPACE_HELP_FACTS}\n${state}`;
}
