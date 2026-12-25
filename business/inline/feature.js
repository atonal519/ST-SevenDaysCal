import { icon } from '../../utils/icons.js';
// 楼内统一渲染窗口：宿主只注入内容 builder、快照与运行时依赖。
// 这里不保存业务数据；DOM 生命周期与观察器由本 feature 独占。

const BOX_SELECTOR = '.sp-inline-box';
const RENDER_DEPTH_FALLBACK = 6;

export function createInlineFeature(env = {}) {
    const getSettings = env.getSettings || (() => ({}));
    const pluginEnabled = env.pluginEnabled || (() => true);
    const extensionSettings = env.extensionSettings || {};
    const doc = env.documentRef || globalThis.document;
    const win = env.windowRef || globalThis.window;
    const tauri = win?.__TAURITAVERN__;
    const chatSurface = tauri?.api?.chatSurface;
    const managed = chatSurface?.isManagedOwnershipRequired?.() === true;
    const mountedFloors = new Map();
    const openByMessage = new WeakMap();
    let registration;
    let inlineObserver = null;
    let chatObserver = null;
    let refreshTimer = null;
    let chatMutationTimer = null;
    let chatRetryTimer = null;
    let initialized = false;
    let delegated = false;
    let pendingExpandScroll = null;
    const rootBinders = new Map();
    const getContext = env.getContext;
    const loadAlmanac = env.loadAlmanac;
    const almTodayAnchor = env.almTodayAnchor;
    const loadCalDesc = env.loadCalDesc;
    const almWeekdayRef = env.almWeekdayRef;
    const almDayOfYear = env.almDayOfYear;
    const almWeekdayFor = env.almWeekdayFor;
    const ALM_WEEKDAYS = env.ALM_WEEKDAYS;
    const escapeHtml = env.escapeHtml;
    const calMonthName = env.calMonthName;
    const getDateAnchor = env.getDateAnchor;
    const charStableKey = env.charStableKey;
    const readCacheRaw = env.readCacheRaw;
    const getCacheKey = env.getCacheKey;
    const parseCalendar = env.parseCalendar;
    const weatherGlyph = env.weatherGlyph;
    const calHasEra = env.calHasEra;
    const formatStoryClockHeadParts = env.formatStoryClockHeadParts;
    const storyClockEnabled = env.storyClockEnabled;
    const latestStoryClock = env.latestStoryClock;
    const readStore = env.readStore;
    const getLinesCacheKey = env.getLinesCacheKey;
    const parseLines = env.parseLines;
    const linesFeature = env.linesFeature;
    const snapshot = env.snapshot;
    const keyDesc = env.keyDesc;
    const createWeekdayConsumerContext = env.createWeekdayConsumerContext;
    const storyWeekdayRefPure = env.storyWeekdayRefPure;
    const ALM_CHAT_SCAN_LIMIT = env.ALM_CHAT_SCAN_LIMIT;
    const pointInlineRenderer = env.pointInlineRenderer;
    const axisInlineRenderer = env.axisInlineRenderer;
    const $ = env.$;
    const _buildLedgerBlockHtml = env._buildLedgerBlockHtml;

    // 轴块的历法渲染由 axisInlineRenderer 持有；最新楼读实时数据，历史楼使用快照。
    const _buildAlmanacBlockHtml = (...args) => axisInlineRenderer.buildAlmanacBlock(...args);
    // 点块委托给 pointInlineRenderer；最新楼读当前用户数据，历史楼读快照且只读。
    const _buildScheduleBlockHtml = (...args) => pointInlineRenderer.buildScheduleBlock(...args);

    // 日程条：某一天(dayKey='0'|'1'|…|'future') 的就地详情 HTML（点某格时填进 .sp-sch-sday）。
    // 每次都重读 raw（点 raw 会被重算/锁定改写），按天筛事件；空 → 「这天没有安排」。
    // dayKey='0'|'1'|…|'future'。rawArg=null 读 canonical user 活缓存（最新楼）；字符串=快照 raw（历史楼）。
    // readOnly=true 时 drawer 去掉注入/删除按钮（历史楼只读）。

    // 日程条点某格就地展开当天事件，再点同格收起。
    // 委托绑定到所属楼内容器，重建时随新容器绑定，只对 .sp-sch-strip-live 生效。
    function initScheduleStripDelegation(target = doc) {
        pointInlineRenderer?.bindScheduleStripDelegation({ $, target, inlineTapContext });
    }

    // 每个顶层子模块末尾提供收起按钮，委托绑定到所属容器。
    // 历史只读楼也允许执行这项纯显示操作。
    function initRegionCollapseDelegation(target = doc) {
        $(target).on('click.spinlineregioncollapse', '.sp-inline-box.sp-dash > .sp-dash-body > details.sp-dash-region > .sp-inline-region-collapse', function (e) {
            e.preventDefault();
            e.stopPropagation();
            const region = this.closest?.('details.sp-dash-region');
            if (!region) return;
            region.open = false;
            const summary = region.querySelector?.(':scope > summary');
            if (!summary?.focus) return;
            try { summary.focus({ preventScroll: true }); }
            catch { summary.focus(); }
        });
    }

    const requestFrame = callback => {
        if (typeof win?.requestAnimationFrame === 'function') return { type: 'window', id: win.requestAnimationFrame(callback) };
        if (typeof globalThis.requestAnimationFrame === 'function') return { type: 'global', id: globalThis.requestAnimationFrame(callback) };
        return { type: 'timer', id: setTimeout(callback, 0) };
    };
    const cancelFrame = frame => {
        if (!frame) return;
        if (frame.type === 'window') win?.cancelAnimationFrame?.(frame.id);
        else if (frame.type === 'global') globalThis.cancelAnimationFrame?.(frame.id);
        else clearTimeout(frame.id);
    };
    const cancelExpandScroll = () => {
        const pending = pendingExpandScroll;
        if (!pending) return;
        pendingExpandScroll = null;
        cancelFrame(pending.frame);
        for (const type of pending.intentEvents) pending.chat.removeEventListener?.(type, pending.cancelOnIntent, true);
    };
    const messageFor = node => {
        for (let current = node; current; current = current.getRootNode?.().host) {
            const message = current.closest?.('.mes');
            if (message) return message;
        }
        return null;
    };
    const expandScrollStillCurrent = pending => {
        if (pendingExpandScroll !== pending || !initialized) return false;
        if (!pluginEnabled() || getSettings().inlineRenderEnabled === false) return false;
        if (doc?.querySelector?.('#chat') !== pending.chat) return false;
        if ((getContext().chatId ?? null) !== pending.chatId) return false;
        if (pending.details.open !== true || pending.summary.parentElement !== pending.details) return false;
        if (pending.summary.isConnected === false || !pending.chat.contains?.(messageFor(pending.summary) || pending.summary)) return false;
        return true;
    };
    const runExpandScrollFrame = pending => {
        pending.frame = null;
        if (!expandScrollStillCurrent(pending)) { cancelExpandScroll(); return; }
        const currentTop = Number(pending.summary.getBoundingClientRect?.().top);
        const scrollTop = Number(pending.chat.scrollTop);
        const scrollHeight = Number(pending.chat.scrollHeight);
        const clientHeight = Number(pending.chat.clientHeight);
        if (![currentTop, scrollTop, scrollHeight, clientHeight].every(Number.isFinite)) { cancelExpandScroll(); return; }
        const delta = currentTop - pending.top;
        const maxScroll = Math.max(0, scrollHeight - clientHeight);
        const nextScroll = Math.min(maxScroll, Math.max(0, scrollTop + delta));
        if (Math.abs(delta) >= 0.5 && Math.abs(nextScroll - scrollTop) >= 0.5) {
            if (managed) getContext().scrollChatSurfaceTo?.({ top: nextScroll, behavior: 'instant' });
            else pending.chat.scrollTop = nextScroll;
        }
        pending.framesLeft -= 1;
        if (pending.framesLeft <= 0) cancelExpandScroll();
        else pending.frame = requestFrame(() => runExpandScrollFrame(pending));
    };
    const initExpandScrollDelegation = (target = doc) => {
        const selector = '.sp-inline-box.sp-dash > summary, .sp-inline-box.sp-dash > .sp-dash-body > details.sp-dash-region[data-seg] > summary, .sp-inline-box.sp-dash details.sp-alm-event > summary';
        $(target).on('click.spinlinescroll', selector, function (event) {
            cancelExpandScroll();
            if (event.defaultPrevented || event.isDefaultPrevented?.()) return;
            if (event.target?.closest?.('a, button, input, select, textarea, [contenteditable], [role="button"]')) return;
            const summary = this;
            const details = summary.parentElement;
            if (!details || details.open === true) return;
            const chat = doc?.querySelector?.('#chat');
            if (!chat?.contains?.(messageFor(summary) || summary)) return;
            const top = Number(summary.getBoundingClientRect?.().top);
            if (!Number.isFinite(top)) return;
            const pending = {
                summary,
                details,
                chat,
                chatId: getContext().chatId ?? null,
                top,
                framesLeft: 2,
                frame: null,
                intentEvents: ['wheel', 'touchmove', 'pointerdown', 'keydown'],
                cancelOnIntent: null,
            };
            pending.cancelOnIntent = () => { if (pendingExpandScroll === pending) cancelExpandScroll(); };
            for (const type of pending.intentEvents) chat.addEventListener?.(type, pending.cancelOnIntent, { capture: true, passive: type !== 'keydown' });
            pendingExpandScroll = pending;
            pending.frame = requestFrame(() => runExpandScrollFrame(pending));
        });
    };

    // 楼内块按轴、标注池、点、线顺序组合；最新楼读实时数据，历史楼读快照并只读。
    function dashAnchor(snap) {
        return (snap?.anchor && Number.isFinite(+snap.anchor.month) && Number.isFinite(+snap.anchor.day))
            ? { month: +snap.anchor.month, day: +snap.anchor.day, ...(Number.isInteger(+snap.anchor.year) ? { year: +snap.anchor.year } : {}), ...(typeof snap.anchor.eraLabel === 'string' && snap.anchor.eraLabel.trim() ? { eraLabel: snap.anchor.eraLabel.trim() } : {}) }
            : almTodayAnchor();
    }

    // 日期上下文来自锚点、历条目或点数据；没有日期和任何内容时不显示楼内块。
    function hasDateContext(snap) {
        if (snap) return !!((Array.isArray(snap.almanac) && snap.almanac.length) || snap.point || snap.anchor);
        let pinned = false;
        try { pinned = !!getDateAnchor(charStableKey(getContext())); } catch { pinned = false; }
        if (pinned) return true;
        try { if (loadAlmanac().length) return true; } catch { /* 忽略 */ }
        try { if (readCacheRaw(getCacheKey('user', ''))) return true; } catch { /* 忽略 */ }
        return false;
    }

    // 折叠态（整框收成一小条）的摘要内层：当前日期/星期/天气/时刻与真实模块计数。
    // 当前日期和天气是该楼的时间身份，只要拿得到日期就恒显——不受点/线/历子开关影响
    // （子开关只管展开面板里那几个区显不显，日期/天气来自剧情锚点+点数据，与显示开关无关）。
    // chips 则跟着子开关走：只给「开着且有内容」的区计数（关掉的区不该在摘要里冒计数）。
    // flat=true：整框只剩这一条（点线历都关但有日期）→ 用 <div> 包、无折叠箭头、不可展开。
    // 时间戳元数据由 story-clock 一次解析；日期/星期/时刻交显示层按该楼历法组装。
    // 无戳或关闭时回锚点；无法解析的旧自由文本保原显示，不猜未知星期。
    // 组窄条「今 …」那截：自定义历法只信通过当前月序/日数校验的结构化戳；
    // 越界或无精确日期时回退已确认锚点，不能把 raw/公历数字回退冒充成今天。
    function clockHeadParts(isLatest, a, anchorWd, floorClock = null, calendarOverride = undefined) {
        const renderCalendar = calendarOverride === undefined ? loadCalDesc() : calendarOverride;
        const format = (options = {}) => {
            const parts = formatStoryClockHeadParts({ anchor: a, anchorWeekday: anchorWd, calendar: renderCalendar, monthName: calMonthName, escapeHtml, ...options });
            const date = options.clockMeta?.valid ? options.clockMeta : a;
            const displayedEra = String(date?.eraLabel || (renderCalendar?.displayStyle === 'classical' ? renderCalendar?.era : '') || '').trim();
            if (calHasEra(renderCalendar) && renderCalendar.era !== displayedEra && !parts.todayHtml.includes(escapeHtml(renderCalendar.era))) parts.todayHtml += `<span class="sp-dash-sum-era">${escapeHtml(renderCalendar.era)}</span>`;
            return parts;
        };
        const fallback = format();
        if (!storyClockEnabled()) return fallback;
        let clk = floorClock;
        if (isLatest) {
            try { clk = latestStoryClock(); } catch { clk = null; }
        }
        const stamp = clk && (clk.end || clk.start);
        if (!stamp) return fallback;
        const tip = '时间戳·主楼 AI 每楼隐形打点读回';
        const clockMeta = clk?.endMeta?.valid ? clk.endMeta : (clk?.startMeta?.valid ? clk.startMeta : (clk?.endMeta || clk?.startMeta));
        const weekdayText = clockMeta?.weekdayIndex == null ? null : (ALM_WEEKDAYS[clockMeta.weekdayIndex] || '');
        return format({ clockMeta: clockMeta ? { ...clockMeta, ...(weekdayText ? { weekdayText } : {}) } : null, rawStamp: stamp, tip });
    }
    function dashSummaryHtml(snap, hasDate, almOn, schOn, linesOn, flat = false, isLatest = false, floorClock = null, calendarOverride = undefined, weekdayRefOverride = undefined, ledgerOn = false) {
        const renderCalendar = calendarOverride === undefined ? loadCalDesc() : calendarOverride;
        let head = '';
        if (hasDate) {
            const a = dashAnchor(snap);
            let wd = '';
            try {
                const meta = floorClock?.endMeta?.valid ? floorClock.endMeta : (floorClock?.startMeta?.valid ? floorClock.startMeta : null);
                const localRef = weekdayRefOverride !== undefined ? weekdayRefOverride : (meta?.weekdayIndex == null ? (!snap ? almWeekdayRef(renderCalendar) : null) : { refDoy: almDayOfYear(meta.month, meta.day, renderCalendar), refWd: meta.weekdayIndex });
                const wdIndex = almWeekdayFor(a.month, a.day, localRef, renderCalendar);
                if (wdIndex != null) wd = ALM_WEEKDAYS[wdIndex] || '';
            } catch { /* unknown */ }
            // 天气：从点当天格（days[0].weather）拿，与大头 masthead 同源；拿不到就不显。历史楼用快照点 raw。
            let wxHtml = '';
            try {
                const raw = snap ? (snap.point || '') : readCacheRaw(getCacheKey('user', ''));
                if (raw) {
                const wx = String(parseCalendar(raw, renderCalendar).days?.[0]?.weather || '').trim();
                    if (wx) wxHtml = `<span class="sp-dash-sum-wx">${weatherGlyph(wx)}</span>`;
                }
            } catch { /* 天气拿不到就不显 */ }
            const parts = clockHeadParts(isLatest, a, wd, floorClock, renderCalendar);
            head = `${parts.todayHtml}${wxHtml}${parts.timeHtml}`;
        }
        const chips = [];
        if (almOn) {
            const items = snap ? (snap.almanac || []) : loadAlmanac();
            chips.push(`<span class="sp-dash-sum-chip">轴${Array.isArray(items) ? items.length : 0}</span>`);
        }
        if (schOn) {
            let n = 0;
            try {
                const raw = snap ? (snap.point || '') : readCacheRaw(getCacheKey('user', ''));
                const { days, future } = parseCalendar(raw || '', renderCalendar);
                n = (days || []).reduce((s, d) => s + (d.events?.length || 0), 0) + (future?.events?.length || 0);
            } catch { n = 0; }
            chips.push(`<span class="sp-dash-sum-chip">点${n}</span>`);
        }
        if (linesOn) {
            let n = 0;
            try {
                const raw = snap ? (snap.line || '') : (readStore(getLinesCacheKey())?.raw || '');
                n = parseLines(raw).length;
            } catch { n = 0; }
            chips.push(`<span class="sp-dash-sum-chip">线${n}</span>`);
        }
        if (ledgerOn) chips.push('<span class="sp-dash-sum-chip">标注池</span>');
        const chipsHtml = chips.length ? `<span class="sp-dash-sum-chips">${chips.join('')}</span>` : '';
        // 时间戳已抬进 head 的「今 …」那截（见 clockHeadParts），此处不再单列一段。
        const inner = `${head}${chipsHtml}`;
        // 只有日期没有任何区 → 纯日期条：<div> 包、无箭头、不可折叠（点了也没东西展开）。
        if (flat) return `<div class="sp-dash-summary sp-dash-summary-flat">${inner}</div>`;
        return `<summary class="sp-dash-summary">${inner}${icon("chevron-down", "sp-dash-sum-caret")}</summary>`;
    }

    // 组合轴、标注池、点、线内容；只有日期或内容均为空时才不挂楼内块。
    function composeInlineBox(snap, isLatest, floorClock = null, floor = null, coldItems = null) {
        const readOnly = !isLatest;
        const fallbackRecord = readStore(keyDesc('caldesc-fallback', 'user', ''));
        const resolvedResult = isLatest ? { resolved: true, calendar: loadCalDesc() } : snapshot.resolveSnapshotCalendar(snap, { fallback: fallbackRecord, marker: !!fallbackRecord, current: loadCalDesc() });
        const resolvedCalendar = resolvedResult.calendar;
        if (!resolvedCalendar) return '<div class="sp-inline-box sp-dash sp-inline-box-ro"><div class="sp-dash-summary sp-dash-summary-flat">历法未知 / 日期未知</div></div>';
        // 轴渲染返回标题与全量事项；点、线和标注池返回内容或空字符串。
        const localWeekdayRef = isLatest ? undefined : createWeekdayConsumerContext({ snapshotRef: snap?.weekdayRef, floor, resolveLocal: f => storyWeekdayRefPure(getContext(), resolvedCalendar, ALM_CHAT_SCAN_LIMIT, f) }).weekdayRef;
        const alm        = _buildAlmanacBlockHtml(snap ? (snap.almanac || []) : null, snap ? snap.anchor : null, resolvedCalendar);
        const schInner   = _buildScheduleBlockHtml(snap ? (snap.point || '') : null, readOnly, resolvedCalendar, localWeekdayRef);
        const linesInner = linesFeature.inlineHtml(snap ? (snap.line || '') : null, readOnly, coldItems ?? snap?.cold);
        // 标注池：AI 楼实际打捞到的暗历条目（快照 pool 字段驱动；最新楼读活账，空则不出块）。
        const ledgerInner = _buildLedgerBlockHtml(snap ? (snap.pool || []) : null, readOnly, resolvedCalendar);

        // 日期上下文和各区内容共同决定折叠摘要与纯日期条。
        const hasDateData = hasDateContext(snap);
        if (!alm && !schInner && !linesInner && !ledgerInner && !hasDateData) return '';

        const collapseControl = label => `<button type="button" class="sp-inline-region-collapse" aria-label="收起${label}" title="收起${label}">${icon("chevron-up")}<span>收起</span></button>`;
        const moduleCount = [alm, schInner, linesInner, ledgerInner].filter(Boolean).length;
        const region = (cls, seg, label, inner) => inner
            ? `<details class="${cls} sp-dash-region" data-seg="${seg}"${moduleCount === 1 ? ' open' : ''}>${inner}${collapseControl(label)}</details>`
            : '';

        // 日期只留外层摘要，轴内每个事项按当前历法显示自己的日期范围。
        const top = alm ? region('sp-almanac-inline', 'almanac', '轴模块', `${alm.summary}${alm.itemsHtml}`) : '';
        const schRegion   = region('sp-schedule-inline', 'schedule', '点模块', schInner);
        const linesRegion = region('sp-lines-inline', 'lines', '线模块', linesInner);
        const ledgerRegion = region('sp-ledger-inline', 'ledger', '标注池模块', ledgerInner);

        // 段序：轴 → 标注池 → 点 → 线。标注池紧贴轴，点/线在其下。
        const body = `${top}${ledgerRegion}${schRegion}${linesRegion}`;
        // 没有可展开区域但有日期数据时显示纯日期条。
        if (!body) {
            const flatBar = dashSummaryHtml(snap, true, false, false, false, true, isLatest, floorClock, resolvedCalendar, localWeekdayRef);
            const cls = 'sp-inline-box sp-dash sp-dash-flat' + (readOnly ? ' sp-inline-box-ro' : '');
            return `<div class="${cls}">${flatBar}</div>`;
        }

        const summary = dashSummaryHtml(snap, hasDateData, !!alm, !!schInner, !!linesInner, false, isLatest, floorClock, resolvedCalendar, localWeekdayRef, !!ledgerInner);
        const cls = 'sp-inline-box sp-dash' + (readOnly ? ' sp-inline-box-ro' : '');
        // 面板默认折叠，摘要显示日期与当前存在的区域。
        return `<details class="${cls}">${summary}<div class="sp-dash-body">${body}</div></details>`;
    }

    // 用户楼「召回框」：外壳复用 .sp-inline-box/.sp-dash（与 AI 楼一摸一样形式），内含本回合召回注入回显（丰富版）。
    // snap：历史用户楼传快照（读 snap.recall [{id,事由,类型,起始锚,现状}]）；当前最后一楼若是用户楼则传 null → 读 injection controller echo。
    // 字段照召回闭环：类型胶囊(上色) + 事由 + 起始 + 推测应至状态(现状)。纯只读——召回是给用户核对「AI 这轮收到了啥」，无逐条操作。
    // 空召回 → 返回 ''（该用户楼不挂框；关注入/无召回的楼天然无此块）。
    // strip 委托（历/点的 per-day tap）共用：从被点元素回溯它所在的框，判断是否历史楼只读框，
    // 若是则取该楼快照，供 drawer 用快照数据渲染（历史楼 tap 展开看到的是那层楼当时的态，非活缓存）。
    // 返回 { readOnly, snap }：readOnly=false（当前最后一楼）时 snap=null，drawer 各 helper 退回读活缓存。
    function inlineTapContext(el) {
        const box = el.closest?.('.sp-inline-box-ro');
        if (!box) return { readOnly: false, snap: null, resolvedCalendar: loadCalDesc(), resolution: { resolved: true, source: 'live-current' } };
        const mesEl = messageFor(el);
        const mid = mesEl?.getAttribute('mesid');
        const snap = mid != null ? snapshot.readSnapshot(Number(mid)) : null;
        const fallback = readStore(keyDesc('caldesc-fallback', 'user', ''));
        const resolution = snapshot.resolveSnapshotCalendar(snap, { fallback, marker: !!fallback, current: loadCalDesc() });
        const localWeekdayRef = createWeekdayConsumerContext({ snapshotRef: snap?.weekdayRef, floor: mid == null ? null : Number(mid), resolveLocal: f => storyWeekdayRefPure(getContext(), resolution.calendar || loadCalDesc(), ALM_CHAT_SCAN_LIMIT, f) }).weekdayRef;
        return { readOnly: true, snap, resolvedCalendar: resolution.calendar, resolution, localWeekdayRef };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  楼内渲染窗口控制器（render_depth 深度窗 + IntersectionObserver 首次懒挂）
    // ═══════════════════════════════════════════════════════════════════════════
    //
    // 当前窗口由深度与视口共同决定；超窗只留 message.extra 快照，不挂 DOM，滑回再重建。
    //
    // 插件设置为正数时使用它；否则取酒馆助手的正数深度；两者都无效时回退 6 层 AI 楼。
    // inlineRenderDepth>0 时优先使用插件设置，否则读取酒馆助手深度。
    // 视口：IntersectionObserver 观察每层楼，首次进视口才 build DOM。
    // 已挂载的框保留到离开深度窗，避免离屏拆除改变聊天高度和滚动锚点。
    // 深度窗外的楼直接不观察、不挂，快照仍留在 extra 里。
    //
    // 深度按最近 N 个 AI 楼确定，但窗口覆盖其间用户楼；仅当前最后一个可见楼读活态出口，其余一律读各自快照。
    const renderedBoxes = new Map();
    let renderedChatId = Symbol('unbound-chat');

    const syncRenderedChat = () => {
        const chatId = getContext().chatId ?? null;
        if (chatId === renderedChatId) return;
        cancelExpandScroll();
        renderedBoxes.forEach(removeRenderedBox);
        renderedBoxes.clear();
        renderedChatId = chatId;
    };
    const renderedBoxKey = el => managed ? el : `${el.getAttribute('is_user') === 'true' ? 'user' : 'assistant'}:${el.getAttribute('mesid') ?? ''}`;
    const syncRenderedOpen = rendered => {
        if (!rendered?.node) return;
        if (typeof rendered.node.open === 'boolean') rendered.open = rendered.node.open;
        rendered.regions = Object.fromEntries([...rendered.node.querySelectorAll(':scope > .sp-dash-body > details.sp-dash-region[data-seg]')]
            .map(region => [region.getAttribute('data-seg'), region.open === true]));
        rendered.items = Object.fromEntries([...rendered.node.querySelectorAll('details.sp-alm-event[data-alm-id]')]
            .filter(item => item.getAttribute('data-alm-id')).map(item => [item.getAttribute('data-alm-id'), item.open === true]));
    };
    const releaseRenderedBox = rendered => {
        if (!rendered) return;
        syncRenderedOpen(rendered);
        rendered.unbindToggle?.();
        if ($ && rendered.surface) $(rendered.surface).off();
        delete rendered.unbindToggle;
        delete rendered.node;
        delete rendered.host;
        delete rendered.root;
        delete rendered.surface;
        delete rendered.html;
        delete rendered.isLatest;
    };
    const removeRenderedBox = rendered => {
        rendered?.host?.remove();
        releaseRenderedBox(rendered);
    };
    const getRoots = () => [...renderedBoxes.values()].map(rendered => rendered.root)
        .filter(root => root && root.host.isConnected !== false);
    const bindRoots = (key, bind) => {
        rootBinders.set(key, bind);
        for (const rendered of renderedBoxes.values()) if (rendered.surface) bind(rendered.surface);
    };

    const clearTimer = key => { if (key) clearTimeout(key); };
    const clearLegacy = () => {
        doc?.querySelectorAll?.('#chat .sp-lines-inline, #chat .sp-dashed-inline, #chat .sp-almanac-inline, #chat .sp-schedule-inline')
            ?.forEach(el => el.remove());
        env.removeLegacy?.();
    };
    const clear = () => {
        inlineObserver?.disconnect();
        inlineObserver = null;
        clearTimer(refreshTimer);
        refreshTimer = refreshInput = null;
        cancelExpandScroll();
        syncRenderedChat();
        if (managed) {
            for (const el of mountedFloors.keys()) unmount(el);
            return;
        }
        renderedBoxes.forEach(releaseRenderedBox);
        doc?.querySelectorAll?.('#chat ' + BOX_SELECTOR)?.forEach(el => el.remove());
        clearLegacy();
    };
    const computeRenderDepth = () => {
        const own = Number(getSettings().inlineRenderDepth);
        if (Number.isFinite(own) && own > 0) return Math.floor(own);
        let th = 0;
        try { th = Number(extensionSettings?.tavern_helper?.render?.depth) || 0; } catch {}
        return th > 0 ? Math.floor(th) : RENDER_DEPTH_FALLBACK;
    };
    const ignoreHidden = () => {
        try {
            const value = extensionSettings?.tavern_helper?.render?.depth_ignore_hidden;
            return value === undefined ? true : !!value;
        } catch { return true; }
    };
    const computeWindow = (messageFloors = null) => {
        const hidden = ignoreHidden();
        const chatFloors = messageFloors ? [...messageFloors] : [...(doc?.querySelectorAll?.('#chat .mes') || [])];
        const all = hidden ? chatFloors.filter(el => el.getAttribute('is_system') !== 'true') : chatFloors;
        const ai = all.filter(el => el.getAttribute('is_user') !== 'true');
        const users = all.filter(el => el.getAttribute('is_user') === 'true');
        const latestAiEl = ai.at(-1) || null;
        const latestUserEl = users.at(-1) || null;
        const currentEl = [...all].reverse().find(el => el.getAttribute('is_system') !== 'true') || null;
        const depth = computeRenderDepth();
        let floors = all;
        if (depth > 0 && ai.length > depth) {
            const start = all.indexOf(ai[ai.length - depth]);
            floors = start >= 0 ? all.slice(start) : all;
        }
        return { winSet: new Set(floors), latestAiEl, latestUserEl, currentEl, chatFloors, renderFloors: chatFloors.filter(el => el.getAttribute('is_system') !== 'true') };
    };
    const inViewport = el => {
        if (!el?.getBoundingClientRect) return true;
        const rect = el.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < (win?.innerHeight || doc?.documentElement?.clientHeight || 0);
    };
    const unmount = el => {
        if (pendingExpandScroll && (messageFor(pendingExpandScroll.summary) === el || el?.contains?.(pendingExpandScroll.summary))) cancelExpandScroll();
        if (managed) {
            const rendered = renderedBoxes.get(el);
            removeRenderedBox(rendered);
            const message = mountedFloors.get(el)?.message;
            if (message && rendered) openByMessage.set(message, { open: rendered.open, regions: rendered.regions, items: rendered.items });
            renderedBoxes.delete(el);
            return;
        }
        syncRenderedChat();
        releaseRenderedBox(renderedBoxes.get(renderedBoxKey(el)));
        el?.querySelectorAll?.(BOX_SELECTOR)?.forEach(box => box.remove());
    };
    const directBoxes = msg => [...(msg?.querySelectorAll?.(':scope > ' + BOX_SELECTOR) || [])];
    const mount = (el, isLatest, { freezeSnapshots = true } = {}) => {
        if (!pluginEnabled() || getSettings().inlineRenderEnabled === false || !el) return;
        syncRenderedChat();
        const msg = el.querySelector?.('.mes_text');
        if (!msg) return;
        const isUser = el.getAttribute('is_user') === 'true';
        const mid = el.getAttribute('mesid');
        const renderKey = renderedBoxKey(el);
        let snap = null, coldItems = null;
        if (isLatest) {
            const frozen = freezeSnapshots ? env.freezeSnapshot?.(mid) : env.readSnapshot?.(Number(mid));
            if (!isUser && Array.isArray(frozen?.cold)) coldItems = frozen.cold;
        }
        else {
            snap = mid != null ? env.readSnapshot?.(Number(mid)) : null;
            if (!snap) { unmount(el); return; }
        }
        const floor = Number(mid);
        const recall = !isLatest && snap ? env.resolveSnapshotCalendar?.(snap) : null;
        const floorCalendar = recall?.resolved === false ? recall : recall?.calendar;
        const floorClock = !isLatest && !isUser ? env.parseStoryClock?.(env.chatMessage?.(floor) || '', floorCalendar) : null;
        const html = isUser
            ? (recall && !recall.calendar ? '<div class="sp-inline-box sp-dash sp-inline-box-ro"><div class="sp-dash-summary sp-dash-summary-flat">历法未知 / 日期未知</div></div>' : env.buildUserRecall?.(snap, isLatest, recall?.calendar))
            : composeInlineBox(snap, isLatest, floorClock, floor, coldItems);
        const boxes = directBoxes(tauri ? msg.parentElement : msg);
        const rendered = renderedBoxes.get(renderKey);
        syncRenderedOpen(rendered);
        if (!html) { releaseRenderedBox(rendered); boxes.forEach(box => box.remove()); return; }
        // 宿主重绘可能留下多个同级框：统一收敛为一个。正文逐字相同才保留首个，保住展开态。
        const existing = boxes[0];
        if (rendered && rendered.host === existing && rendered.html === html && rendered.isLatest === isLatest) {
            boxes.slice(1).forEach(box => box.remove());
            return;
        }
        const reusable = existing && rendered?.host === existing ? rendered : null;
        if (reusable) boxes.slice(1).forEach(box => box.remove());
        else {
            releaseRenderedBox(rendered);
            boxes.forEach(box => box.remove());
        }
        const holder = doc.createElement('div');
        holder.innerHTML = html;
        const box = holder.firstElementChild;
        if (!box) return;
        const openState = rendered || (managed ? openByMessage.get(mountedFloors.get(el)?.message) : null);
        if (typeof box.open === 'boolean') box.open = openState?.open === true;
        box.querySelectorAll(':scope > .sp-dash-body > details.sp-dash-region[data-seg]').forEach(region => {
            const seg = region.getAttribute('data-seg');
            if (Object.hasOwn(openState?.regions || {}, seg)) region.open = openState.regions[seg] === true;
        });
        box.querySelectorAll('details.sp-alm-event[data-alm-id]').forEach(item => {
            const id = item.getAttribute('data-alm-id');
            if (id && Object.hasOwn(openState?.items || {}, id)) item.open = openState.items[id] === true;
        });
        let host, root, surface;
        if (reusable) {
            ({ host, root, surface } = reusable);
            reusable.unbindToggle?.();
            surface.replaceChildren(box);
        } else {
            host = doc.createElement('div');
            host.className = 'sp-inline-box sp-inline-host';
            host.setAttribute('data-sp-inline-host', '');
            root = host.attachShadow({ mode: 'open' });
            const baseline = doc.createElement('style');
            baseline.textContent = ':host{all:initial!important;display:block!important;min-width:0!important;color:inherit!important;-webkit-tap-highlight-color:transparent!important}.sp-inline-surface{display:contents}';
            root.appendChild(baseline);
            if (env.stylesheetUrl) {
                // 外链样式就绪后，同一份 CSS 会恢复内容可见，避免首帧显示默认字号。
                baseline.textContent += '.sp-inline-surface{visibility:hidden}';
                const stylesheet = doc.createElement('link');
                stylesheet.rel = 'stylesheet';
                stylesheet.href = env.stylesheetUrl;
                root.appendChild(stylesheet);
            }
            surface = doc.createElement('div');
            surface.className = 'sp-inline-surface';
            surface.appendChild(box);
            root.appendChild(surface);
        }
        const onToggle = () => {
            const current = renderedBoxes.get(renderKey);
            if (current?.node === box) current.open = box.open === true;
        };
        box.addEventListener('toggle', onToggle);
        renderedBoxes.set(renderKey, {
            node: box, host, root, surface, html, isLatest, open: box.open === true,
            regions: openState?.regions, items: openState?.items,
            unbindToggle: () => box.removeEventListener?.('toggle', onToggle),
        });
        if (!reusable) {
            if (tauri) msg.after(host);
            else msg.appendChild(host);
            if ($) {
                initScheduleStripDelegation(surface);
                initRegionCollapseDelegation(surface);
                initExpandScrollDelegation(surface);
            }
            for (const bind of rootBinders.values()) bind(surface);
        }
        env.syncTheme?.(root, box);
    };
    const currentMessage = (element, lease, chat) => {
        const floor = Number(element.getAttribute('mesid') ?? lease.mesid);
        const message = chat?.[floor];
        if (!lease.message) lease.message = message;
        return message && lease.message === message ? { floor, message } : null;
    };
    const getManagedFloors = () => {
        if (!managed) return null;
        const chat = getContext().chat;
        return [...mountedFloors].filter(([el, lease]) => !lease.signal.aborted && currentMessage(el, lease, chat))
            .map(([el]) => el);
    };
    const recomputeManaged = ({ element = null, freezeSnapshots = false } = {}) => {
        // The mounted projection can be scrolled away from the latest messages.
        const chat = getContext().chat || [];
        const depth = computeRenderDepth();
        const ignoreSystem = ignoreHidden();
        let latest = -1;
        let first = 0;
        let seen = 0;
        let depthStart = 0;
        for (let floor = chat.length - 1; floor >= 0; floor--) {
            const message = chat[floor];
            if (!message) continue;
            if (latest < 0 && !message.is_system) latest = floor;
            if (depth > 0 && !message.is_user && !(ignoreSystem && message.is_system)) {
                seen++;
                if (seen === depth) depthStart = floor;
                if (seen > depth) first = depthStart;
            }
            if (latest >= 0 && (depth === 0 || seen > depth)) break;
        }
        const enabled = pluginEnabled() && getSettings().inlineRenderEnabled !== false;
        const renderFloor = (lease, el) => {
            if (!lease || lease.signal.aborted) return;
            const source = currentMessage(el, lease, chat);
            if (!source) return;
            if (enabled && source.floor >= first && !source.message.is_system) {
                mount(el, source.floor === latest, { freezeSnapshots });
            } else unmount(el);
        };
        if (element) renderFloor(mountedFloors.get(element), element);
        else mountedFloors.forEach(renderFloor);
    };
    const registerChatSurface = () => {
        if (!managed || registration) return;
        const refreshCoordinate = element => {
            const lease = mountedFloors.get(element);
            if (lease && !lease.signal.aborted && currentMessage(element, lease, getContext().chat)) {
                env.coordinateChanged?.({ floors: [element] });
            }
        };
        registration = chatSurface.registerParticipant({
            id: 'st-sevendayscal/inline',
            protocolVersion: 1,
            didMount({ element, mesid, signal }) {
                const lease = { mesid, signal };
                mountedFloors.set(element, lease);
                recomputeManaged({ element });
                refreshCoordinate(element);
                return () => {
                    if (mountedFloors.get(element) !== lease) return;
                    unmount(element);
                    mountedFloors.delete(element);
                    env.coordinateUnmount?.(element);
                };
            },
            didCommitContent({ element }) {
                recomputeManaged({ element });
                refreshCoordinate(element);
            },
        });
    };
    const ensureInlineObserver = () => {
        if (inlineObserver || typeof globalThis.IntersectionObserver !== 'function') return;
        const observer = new globalThis.IntersectionObserver(entries => {
            if (inlineObserver !== observer || !pluginEnabled() || getSettings().inlineRenderEnabled === false) return;
            const current = computeWindow();
            for (const entry of entries) {
                const el = entry.target;
                const latest = el === current.currentEl;
                if (entry.isIntersecting && current.winSet.has(el)) mount(el, latest, { freezeSnapshots: false });
            }
        }, { root: null, rootMargin: '200px 0px', threshold: 0 });
        inlineObserver = observer;
    };
    const recompute = (shared = null) => {
        if (managed) { recomputeManaged({ freezeSnapshots: shared?.freezeSnapshots !== false }); return; }
        if (!pluginEnabled() || getSettings().inlineRenderEnabled === false) { clear(); return; }
        ensureInlineObserver();
        const current = shared?.window || computeWindow(shared?.floors);
        const floors = current.renderFloors;
        for (const el of floors) {
            const latest = el === current.currentEl;
            if (current.winSet.has(el)) {
                inlineObserver?.observe(el);
                if (latest || inViewport(el)) mount(el, latest, { freezeSnapshots: shared?.freezeSnapshots !== false });
            } else {
                inlineObserver?.unobserve(el);
                unmount(el);
            }
        }
    };
    let refreshInput = null;
    const refresh = (immediate = false, shared = null) => {
        if (!pluginEnabled()) { clear(); return; }
        clearTimer(refreshTimer);
        refreshTimer = null;
        if (immediate) recompute(shared);
        else {
            refreshInput = shared;
            refreshTimer = setTimeout(() => { refreshTimer = null; const input = refreshInput; refreshInput = null; recompute(input); }, 120);
        }
    };
    const bindChatObserver = () => {
        const chat = doc?.querySelector?.('#chat');
        if (!chat) {
            clearTimer(chatRetryTimer);
            chatRetryTimer = setTimeout(() => { chatRetryTimer = null; bindChatObserver(); }, 600);
            return;
        }
        if (chatObserver) return;
        chatObserver = new globalThis.MutationObserver(() => {
            clearTimer(chatMutationTimer);
            chatMutationTimer = setTimeout(() => {
                chatMutationTimer = null;
                const floors = [...(doc?.querySelectorAll?.('#chat .mes') || [])];
                const context = env.getContext?.() || {};
                const window = computeWindow(floors);
                env.coordinateChanged?.({ floors, context });
                if (!env.isStreaming?.()) refresh(true, { floors, context, window, freezeSnapshots: false });
            }, 400);
        });
        chatObserver.observe(chat, { childList: true, subtree: true });
    };
    const init = () => {
        if (initialized) return;
        initialized = true;
        if (managed) return;
        ensureInlineObserver();
        bindChatObserver();
        if (!delegated) {
            if ($) { initScheduleStripDelegation(); initRegionCollapseDelegation(); initExpandScrollDelegation(); }
            delegated = true;
        }
    };
    const destroy = () => {
        initialized = false;
        chatObserver?.disconnect?.();
        chatObserver = null;
        clearTimer(refreshTimer); clearTimer(chatMutationTimer); clearTimer(chatRetryTimer);
        refreshTimer = chatMutationTimer = chatRetryTimer = null;
        refreshInput = null;
        cancelExpandScroll();
        if ($) $(doc).off('.spschstrip').off('.spinlineregioncollapse').off('.spinlinescroll');
        delegated = false;
        clear();
        renderedBoxes.clear();
    };
    return { init, refresh, clear, destroy, computeWindow, mount, unmount, computeRenderDepth, bindRoots, getRoots, getManagedFloors, registerChatSurface };
}
