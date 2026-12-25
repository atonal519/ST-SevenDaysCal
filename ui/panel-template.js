import { icon } from '../utils/icons.js';
import { escapeAttr } from '../utils/dom.js';
import { QUICK_REPLY_SHORTCUTS } from '../runtime/quick-reply-shortcuts.js';

// 只生成结构。读取宿主状态、挂载 Shadow DOM 与绑定事件留在入口。
export function renderPanelTemplate({
    settings, hasCustomApi, showFab, themeTitle, themeIcon, clockStatus, emptyLines,
    linesMode, linesInterval, dashedKeepCount, outlineInterval,
    almanacInterval, captureInterval, judgeInterval,
}) {
    return `
            <div class="sp-backdrop"></div>
            <div class="sp-sheet">
                <aside class="sp-sidebar">
                    <nav class="sp-sidebar-tabs" aria-label="主视图">
                        <button class="sp-side-tab sp-view-btn sp-view-active" data-view="schedule">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('point', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">点</span>
                        </button>
                        <button class="sp-side-tab sp-view-btn" data-view="almanac">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('axis-x', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">轴</span>
                        </button>
                        <button class="sp-side-tab sp-view-btn" data-view="lines">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('line', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">线</span>
                        </button>
                        <button class="sp-side-tab sp-view-btn" data-view="outline">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('polygon', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">面</span>
                        </button>
                        <button class="sp-side-tab sp-view-btn" data-view="space">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('box', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">间</span>
                        </button>
                        <button class="sp-side-tab sp-view-btn" data-view="theater">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('prism', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">棱</span>
                        </button>
                        <button class="sp-side-tab sp-view-btn" data-view="anchor">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('map-pin', 'sp-tab-svg')}</span>
                            <span class="sp-tab-label">坐标</span>
                        </button>
                    </nav>
                    <div class="sp-sidebar-spacer"></div>
                    <nav class="sp-sidebar-tabs sp-sidebar-util" aria-label="工具">
                        <button class="sp-side-tab sp-settings-btn" aria-label="设置">
                            <span class="sp-tab-glyph" aria-hidden="true">${icon('settings')}</span>
                        </button>
                    </nav>
                </aside>

                <div class="sp-content-col">
                    <header class="sp-content-head">
                        <h1 class="sp-content-title" id="sp-content-title">点</h1>
                        <button class="sp-module-intro-btn" id="sp-module-intro-btn" title="这个模块是干嘛的？" aria-label="模块介绍">${icon("help-circle")}</button>
                        <div class="sp-sub-toggle-wrap" id="sp-sub-toggle-wrap">
                            <div class="sp-sub-toggle" id="sp-sub-toggle">
                                <button class="sp-view-btn sp-sub-btn sp-view-active" data-view="user">我</button>
                                <button class="sp-view-btn sp-sub-btn sp-ta-trigger sp-ta-default-label" data-view="char" id="sp-ta-trigger"><span class="sp-ta-label">TA</span><span class="sp-ta-caret-slot" aria-hidden="true">${icon("chevron-down", "sp-ta-caret")}</span></button>
                            </div>
                            <div class="sp-ta-drawer" id="sp-ta-drawer" style="display:none"></div>
                        </div>
                        <div class="sp-head-tools">
                            <button class="sp-icon-btn sp-theme-toggle-btn" title="${themeTitle}">${icon(themeIcon)}</button>
                            <button class="sp-icon-btn sp-fab-toggle-btn${showFab ? ' sp-btn-active' : ''}" title="悬浮按钮">${icon("circle-dot")}</button>
                            <button class="sp-icon-btn sp-close-btn"    title="关闭">${icon("x")}</button>
                        </div>
                        <div class="sp-module-intro-pop" id="sp-module-intro-pop" style="display:none"></div>
                    </header>

                    <!-- Settings overlay: covers content-col only, sidebar stays visible -->
                    <div id="sp-settings-overlay" class="sp-settings-overlay" style="display:none">
                        <div class="sp-settings-header">
                            <span class="sp-settings-title">${icon("settings")} 设置</span>
                            <button class="sp-icon-btn sp-settings-close-btn" title="关闭设置">${icon("x")}</button>
                        </div>
                        <div class="sp-settings-body">

                            <!-- ═══════════ 总开关 ═══════════ -->
                            <div class="sp-settings-total-row" id="sp-settings-total">
                                <div class="sp-settings-master-row">
                                    <label class="sp-mode-opt">
                                        <input type="checkbox" id="sp-plugin-enabled" ${settings.pluginEnabled !== false ? 'checked' : ''}>
                                        <span>启用构画</span>
                                    </label>
                                    <div id="sp-update-controls-slot"></div>
                                </div>
                                <div id="sp-update-feedback-slot"></div>
                                <label class="sp-mode-opt" id="sp-storyclock-section">
                                    <input type="checkbox" id="sp-storyclock-enabled" ${settings.storyClockEnabled !== false ? 'checked' : ''}>
                                    <span>时间戳</span>
                                </label>
                                <p class="sp-cfg-hint">全局时间锚点，包含星期判定。由主楼 AI 随回复输出，构画只读取、解析和展示，不会自行生成；是否出现、格式完整与时间合理取决于模型是否遵循提示词和主楼剧情质量，缺失或不完整时无法凭空补出可靠时间，可能让时间判断失真。</p>
                            </div>

                            <!-- ═══════════ 通用设置 ═══════════ -->
                            <details class="sp-settings-layer">
                                <summary class="sp-settings-layer-title">通用设置</summary>
                                <div class="sp-settings-layer-body">

                            <!-- 全局设置 1：API（默认折叠：首次配置后基本不再动，无需默认展开） -->
                            <details class="sp-settings-section">
                                <summary class="sp-settings-section-title">API</summary>
                                <div class="sp-settings-section-body">
                                    <div id="sp-api-status" class="sp-api-notice ${hasCustomApi ? 'sp-notice-ok' : 'sp-notice-warn'}">
                                        ${icon(hasCustomApi ? 'circle-check' : 'alert-triangle')}
                                        ${hasCustomApi
                                            ? '已配置独立 API，后台生成不影响聊天'
                                            : '未配置内容 API：可编辑主配置，或新增 API 后选择；小剧场和机械任务可单独选择预设'}
                                    </div>
                                    <label class="sp-cfg-group">内容 API</label>
                                    <div class="sp-api-purpose-row"><button type="button" id="sp-preset-box" class="sp-preset-box" title="选择内容 API 预设"><span id="sp-preset-label" class="sp-preset-label">主配置</span>${icon("chevron-down", "sp-preset-caret")}</button><button type="button" id="sp-api-edit-content" class="sp-api-edit sp-fetch-btn" aria-label="编辑内容 API">编辑</button></div>
                                    <div id="sp-preset-list" class="sp-preset-list" style="display:none"></div>
                                    <label class="sp-cfg-group">小剧场 API</label>
                                    <div class="sp-api-purpose-row"><button type="button" id="sp-theater-preset-box" class="sp-preset-box" title="选择小剧场 API 预设"><span id="sp-theater-preset-label" class="sp-preset-label">跟随内容 API</span>${icon("chevron-down", "sp-preset-caret")}</button><button type="button" id="sp-api-edit-theater" class="sp-api-edit sp-fetch-btn" aria-label="编辑小剧场 API">编辑</button></div>
                                    <div id="sp-theater-preset-list" class="sp-preset-list" style="display:none"></div>
                                    <label class="sp-cfg-group">机械任务 API</label>
                                    <div class="sp-api-purpose-row"><button type="button" id="sp-util-preset-box" class="sp-preset-box" title="选择机械任务预设"><span id="sp-util-preset-label" class="sp-preset-label">跟随内容 API</span>${icon("chevron-down", "sp-preset-caret")}</button><button type="button" id="sp-api-edit-utility" class="sp-api-edit sp-fetch-btn" aria-label="编辑机械任务 API">编辑</button></div>
                                    <div id="sp-util-preset-list" class="sp-preset-list" style="display:none"></div>
                                    <div class="sp-config-actions"><button type="button" id="sp-api-new" class="sp-dialog-button sp-dialog-button-secondary">${icon("plus")} 新增 API</button></div>
                                    <p id="sp-preset-hint" class="sp-cfg-hint sp-preset-hint" style="display:none"></p>
                                </div>
                            </details>

                            <!-- 全局设置 2：世界书 -->
                            <details class="sp-settings-section" id="sp-character-exclude-section">
                                <summary class="sp-settings-section-title">角色卡</summary>
                                <div class="sp-settings-section-body">
                                    <details class="sp-wi-exclude-drawer">
                                        <summary class="sp-wi-exclude-drawer-head">
                                            <span class="sp-wi-exclude-drawer-title">全局排除</span>
                                            <span id="sp-character-exclude-count" class="sp-wi-exclude-drawer-count"></span>
                                        </summary>
                                        <div class="sp-wi-exclude-drawer-body">
                                            <p class="sp-cfg-hint">勾选的角色卡会在其所有<strong>单人聊天</strong>里完全停用构画，只保留设置入口。旧的点、线、面、记忆等数据原样保留；取消勾选后恢复。群聊不受影响。</p>
                                            <input type="text" id="sp-character-exclude-search" class="sp-input sp-wi-exclude-search" placeholder="查找角色卡名或文件名…" autocomplete="off">
                                            <div id="sp-character-exclude-list" class="sp-wi-exclude-list">
                                                <span class="sp-cfg-hint">（打开设置时自动加载）</span>
                                            </div>
                                        </div>
                                    </details>
                                </div>
                            </details>

                            <details class="sp-settings-section" id="sp-wi-section">
                                <summary class="sp-settings-section-title">世界书</summary>
                                <div class="sp-settings-section-body" id="sp-wi-body">
                                    <p class="sp-cfg-hint">这里完整显示当前聊天关联来源里的所有条目。条目首次出现时会镜像酒馆开关，之后勾选状态按当前聊天独立保存；实际注入仍须通过酒馆 🔵常驻／🟢关键词等激活规则。构画取消勾选或整本排除只会进一步收窄，不会替酒馆激活条目。</p>
                                    <div id="sp-wi-list" class="sp-wi-list">
                                        <span class="sp-cfg-hint">（打开设置时自动加载）</span>
                                    </div>
                                    <hr class="sp-mem-divider">
                                    <details class="sp-wi-exclude-drawer">
                                        <summary class="sp-wi-exclude-drawer-head">
                                            <span class="sp-wi-exclude-drawer-title">全局排除</span>
                                            <span id="sp-wi-exclude-count" class="sp-wi-exclude-drawer-count"></span>
                                        </summary>
                                        <div class="sp-wi-exclude-drawer-body">
                                            <p class="sp-cfg-hint">勾选的世界书构画<strong>一律不读</strong>——优先级高于上面的挑选，即便某角色卡关联或全局启用了它也照样跳过。适合把「只给主楼 AI 读」的大部头设定书排除在点/线/轴/刻度判定之外。<strong>全局生效，对所有角色卡通用。</strong></p>
                                            <input type="text" id="sp-wi-exclude-search" class="sp-input sp-wi-exclude-search" placeholder="查找世界书名…" autocomplete="off">
                                            <div id="sp-wi-exclude-list" class="sp-wi-exclude-list">
                                                <span class="sp-cfg-hint">（展开时自动加载）</span>
                                            </div>
                                        </div>
                                    </details>
                                </div>
                            </details>

                            <!-- 全局设置 3：记忆 -->
                            <details class="sp-settings-section" id="sp-mem-section">
                                <summary class="sp-settings-section-title">记忆</summary>
                                <div class="sp-settings-section-body" id="sp-mem-body">
                                    <label class="sp-cfg-group">记忆源</label>
                                    <label class="sp-mode-opt sp-mem-source-toggle">
                                        <input type="checkbox" id="sp-mem-source-qqj">
                                        <span>使用千千结作为记忆源</span>
                                    </label>
                                    <div id="sp-mem-qqj-status" class="sp-cfg-hint" style="display:none"></div>
                                    <label class="sp-mode-opt sp-mem-source-toggle">
                                        <input type="checkbox" id="sp-mem-source-bbb">
                                        <span>使用柏宝书作为记忆源</span>
                                    </label>
                                    <div id="sp-mem-bbb-status" class="sp-cfg-hint" style="display:none"></div>
                                    <label class="sp-mode-opt sp-mem-source-toggle">
                                        <input type="checkbox" id="sp-mem-source-anima">
                                        <span>使用 Anima 作为记忆源</span>
                                    </label>
                                    <div id="sp-mem-anima-status" class="sp-cfg-hint" style="display:none"></div>
                                    <div id="sp-mem-anima-options" class="sp-mode-opt" style="display:none">
                                        <span>外置记忆召回条数</span>
                                        <input id="sp-mem-anima-recall" class="sp-input sp-interval-input" type="number" min="1" max="50" step="1" value="20">
                                    </div>
                                    <label class="sp-mode-opt sp-mem-source-toggle">
                                        <input type="checkbox" id="sp-mem-source-database">
                                        <span>使用数据库作为记忆源</span>
                                    </label>
                                    <div id="sp-mem-database-worldbook-options" class="sp-mode-opt" style="display:none">
                                        <span>数据库纪要所在世界书</span>
                                        <select id="sp-mem-database-worldbook" class="sp-input">
                                            <option value="">跟随角色主世界书（默认）</option>
                                        </select>
                                    </div>
                                    <div id="sp-mem-database-status" class="sp-cfg-hint" style="display:none"></div>

                                    <div id="sp-mem-internal">
                                    <hr class="sp-mem-divider">
                                    <label class="sp-cfg-group">自动记忆</label>
                                    <p class="sp-cfg-hint">对话时逐楼生成客观摘要，供点 / 线 / 面 / 间参考。随聊天存储（不占浏览器缓存），最新一楼不摘要防重 roll。</p>
                                    <label class="sp-mode-opt">
                                        <input type="checkbox" id="sp-mem-enabled">
                                        <span>自动记忆开启</span>
                                    </label>

                                    <div class="sp-mode-opt">
                                        <span>每</span>
                                        <input id="sp-mem-l0" class="sp-input sp-interval-input" type="number" min="1" max="30" value="5">
                                        <span>楼合成一段 L0 摘要</span>
                                    </div>

                                    <div class="sp-mode-opt">
                                        <span>每</span>
                                        <input id="sp-mem-l1" class="sp-input sp-interval-input" type="number" min="2" max="30" value="10">
                                        <span>段 L0 合成一章 L1</span>
                                    </div>

                                    <div class="sp-mode-opt">
                                        <span>跳过短楼（不足</span>
                                        <input id="sp-mem-skipshort" class="sp-input sp-interval-input" type="number" min="0" max="500" value="50">
                                        <span>字的 AI 回复）</span>
                                    </div>

                                    <hr class="sp-mem-divider">

                                    <div id="sp-mem-status" class="sp-mem-status">
                                        <span class="sp-cfg-hint">（打开设置时自动刷新）</span>
                                    </div>

                                    <div id="sp-mem-progress" class="sp-mem-progress" style="display:none">
                                        <div class="sp-mem-progress-label">正在处理: <span id="sp-mem-progress-count">0/0</span></div>
                                        <div class="sp-mem-progress-bar"><div id="sp-mem-progress-fill" class="sp-mem-progress-fill"></div></div>
                                        <button id="sp-mem-progress-abort" class="sp-abort-btn">${icon("player-stop")}中止</button>
                                    </div>

                                    <div class="sp-mem-actions">
                                        <button id="sp-mem-check" class="sp-mem-btn">检查完整性</button>
                                        <button id="sp-mem-fill" class="sp-mem-btn">补齐缺失</button>
                                        <button id="sp-mem-rebuild" class="sp-mem-btn sp-mem-btn-danger">推翻重构</button>
                                    </div>
                                    <p id="sp-mem-check-feedback" class="sp-cfg-hint" role="status" aria-live="polite"></p>
                                    </div>
                                </div>
                            </details>

                            <!-- 显示管理：收藏入口位置、Quick Reply快捷打开按钮和楼内只读展示均在此统一管理。 -->
                            <details class="sp-settings-section" id="sp-display-section">
                                <summary class="sp-settings-section-title">显示与通知管理</summary>
                                <div class="sp-settings-section-body">
                                    <label class="sp-cfg-group">显示</label>
                                    <label class="sp-mode-opt" style="margin-top:var(--sp-size-10)">
                                        <input type="checkbox" id="sp-adult-blur-enabled" ${settings.adultBlurEnabled !== false ? 'checked' : ''}>
                                        <span>默认模糊成人内容</span>
                                    </label>
                                    <label class="sp-mode-opt">
                                        <input type="checkbox" id="sp-user-name-blur-enabled" ${settings.userNameBlurEnabled === true ? 'checked' : ''}>
                                        <span>模糊user名字-感谢安利</span>
                                    </label>
                                    <div class="sp-cfg-group" style="margin-top:var(--sp-size-10)">收藏按钮位置（可多选）</div>
                                    <label class="sp-mode-opt">
                                        <input type="checkbox" id="sp-anchor-inline-btn" ${settings.anchorInlineBtn !== false ? 'checked' : ''}>
                                        <span>楼层原位置</span>
                                    </label>
                                    <label class="sp-mode-opt">
                                        <input type="checkbox" id="sp-anchor-menu-btn" ${settings.anchorMenuBtn === true ? 'checked' : ''}>
                                        <span>消息“…”菜单</span>
                                    </label>
                                    <p class="sp-cfg-hint">可同时开启或全部关闭；关闭入口不会删除已有收藏。</p>

                                    <hr class="sp-mem-divider sp-settings-display-divider">
                                    <div id="sp-qr-shortcuts-section">
                                        <label class="sp-cfg-group">Quick Reply 快捷入口</label>
                                        <p class="sp-cfg-hint">选择要显示的构画打开按钮。按钮只打开界面，不会自动生成内容。</p>
                                        <div id="sp-qr-shortcuts" class="sp-qr-shortcuts sp-mode-row">
                                            ${QUICK_REPLY_SHORTCUTS.map(item => `<label class="sp-mode-opt"><input type="checkbox" data-qr-shortcut="${item.key}" ${settings.quickReplyShortcutKeys.includes(item.key) ? 'checked' : ''}><span>${item.label}</span></label>`).join('')}
                                        </div>
                                        <p id="sp-qr-shortcuts-status" class="sp-cfg-hint" aria-live="polite"></p>
                                    </div>

                                    <hr class="sp-mem-divider sp-settings-display-divider">
                                    <label class="sp-mode-opt" style="margin-top:var(--sp-size-10)">
                                        <input type="checkbox" id="sp-inline-render-enabled" ${settings.inlineRenderEnabled !== false ? 'checked' : ''}>
                                        <span>楼内渲染框</span>
                                    </label>
                                    <div class="sp-inline-subtoggles">
                                        <span class="sp-subtoggle-label">AI 楼</span>
                                        <label class="sp-mode-opt sp-mode-opt-sub">
                                            <input type="checkbox" id="sp-schedule-inline-enabled" ${settings.scheduleInlineEnabled !== false ? 'checked' : ''}>
                                            <span>点</span>
                                        </label>
                                        <label class="sp-mode-opt sp-mode-opt-sub">
                                            <input type="checkbox" id="sp-lines-inline-enabled" ${settings.linesInlineEnabled !== false ? 'checked' : ''}>
                                            <span>线</span>
                                        </label>
                                        <label class="sp-mode-opt sp-mode-opt-sub">
                                            <input type="checkbox" id="sp-almanac-inline-enabled" ${settings.almanacInlineEnabled !== false ? 'checked' : ''}>
                                            <span>轴</span>
                                        </label>
                                        <label class="sp-mode-opt sp-mode-opt-sub">
                                            <input type="checkbox" id="sp-ledger-inline-enabled" ${settings.ledgerInlineEnabled !== false ? 'checked' : ''}>
                                            <span>标注池</span>
                                        </label>
                                        <span class="sp-subtoggle-label" style="margin-top:var(--sp-size-6)">用户楼</span>
                                        <label class="sp-mode-opt sp-mode-opt-sub">
                                            <input type="checkbox" id="sp-recall-inline-enabled" ${settings.recallInlineEnabled !== false ? 'checked' : ''}>
                                            <span>召回</span>
                                        </label>
                                    </div>

                                    <label class="sp-mode-opt" style="margin-top:var(--sp-size-12)">
                                        <span>最多往上渲染</span>
                                        <input id="sp-inline-render-depth" class="sp-input sp-interval-input" type="number" min="0" value="${escapeAttr(String(Number(settings.inlineRenderDepth) || 0))}">
                                        <span>层（0=跟随酒馆助手）</span>
                                    </label>

                                    <label class="sp-mode-opt" style="margin-top:var(--sp-size-12)">
                                        <span>界面字号</span>
                                        <!-- Keep the scale controls together when this setting row wraps in a narrow panel. -->
                                        <span class="sp-uiscale-controls">
                                            <button type="button" id="sp-uiscale-minus" class="sp-uiscale-btn">−</button>
                                            <span id="sp-uiscale-val" class="sp-uiscale-val">${Math.round((Number(settings.uiScale) || 1) * 100)}%</span>
                                            <button type="button" id="sp-uiscale-plus" class="sp-uiscale-btn">＋</button>
                                        </span>
                                    </label>
                                    <p class="sp-cfg-hint" style="margin-top:var(--sp-size-2)">整套面板字号按此百分比缩放，<b>独立于酒馆「字体缩放」</b>。每档 5%，范围 80%–130%，默认 100%。</p>

                                    <hr class="sp-mem-divider sp-settings-display-divider">
                                    <label class="sp-cfg-group">界面字体</label>
                                    <p class="sp-cfg-hint">当前默认字体：有爱圆体</p>
                                    <input id="sp-cfg-font-url" class="sp-input" type="url"
                                           placeholder="字体 CSS URL，如 https://fontsapi.zeoseven.com/xxx/main/result.css"
                                           value="${escapeAttr(settings.uiFontUrl ?? '')}">
                                    <div class="sp-mode-opt" style="margin-top:var(--sp-size-8); gap:var(--sp-size-8)">
                                        <button type="button" id="sp-font-apply" class="sp-fetch-btn">${icon("check")} 应用</button>
                                        <button type="button" id="sp-font-reset" class="sp-fetch-btn" title="恢复成构画自带的默认字体">${icon("rotate-2")} 恢复默认</button>
                                    </div>

                                    <hr class="sp-mem-divider sp-settings-display-divider">
                                    <label class="sp-cfg-group">通知提醒</label>
                                    <div class="sp-mode-row">
                                        <label class="sp-mode-opt">
                                            <input type="radio" name="sp-notify-mode" value="off" ${(settings.notifyMode || 'lite') === 'off' ? 'checked' : ''}>
                                            <span>关（全部静音）</span>
                                        </label>
                                        <label class="sp-mode-opt">
                                            <input type="radio" name="sp-notify-mode" value="lite" ${(settings.notifyMode || 'lite') === 'lite' ? 'checked' : ''}>
                                            <span>简约（仅手动生成 / 刷新时提示）</span>
                                        </label>
                                        <label class="sp-mode-opt">
                                            <input type="radio" name="sp-notify-mode" value="full" ${(settings.notifyMode || 'lite') === 'full' ? 'checked' : ''}>
                                            <span>全量（另在后台自动改动点 / 线 / 面 / 轴时提示）</span>
                                        </label>
                                    </div>
                                </div>
                            </details>

                            <!-- 通用：提示词与标签（所有用户可编辑文本集中于此） -->
                            <details class="sp-settings-section" id="sp-prompts-section">
                                <summary class="sp-settings-section-title">提示词与标签</summary>
                                <div class="sp-settings-section-body">
                                    <details class="sp-settings-subsection sp-prompt-jailbreak"><summary>破限提示词</summary>
                                        <div class="sp-prompt-body">
                                            <p class="sp-cfg-hint">白鳥系列文字模型请求共用；留空使用内置默认，恢复默认清空自定义。支持 <code>{{char}}</code> / <code>{{user}}</code> 占位符。</p>
                                            <textarea id="sp-jailbreak-prompt" class="sp-input sp-theater-cfg-textarea" placeholder="白鳥系列共用；留空使用内置默认。"></textarea>
                                            <div class="sp-config-actions"><button id="sp-jailbreak-prompt-load" class="sp-mem-btn" type="button">载入默认再改</button><button id="sp-jailbreak-prompt-reset" class="sp-mem-btn" type="button">恢复默认</button></div>
                                        </div>
                                    </details>
                                    <details class="sp-settings-subsection sp-prompt-menu-images"><summary>菜单 · 生图提示词</summary>
                                        <div class="sp-prompt-body">
                                            <p class="sp-cfg-hint">用于菜单中每道菜的成品构成描述；留空使用默认，已有菜单不自动重写。</p>
                                            <textarea id="sp-daily-menu-image-rules" class="sp-input sp-theater-cfg-textarea" placeholder="留空使用内置默认规则。"></textarea>
                                            <div class="sp-config-actions"><button id="sp-daily-menu-image-rules-load" class="sp-mem-btn" type="button">载入默认再改</button><button id="sp-daily-menu-image-rules-reset" class="sp-mem-btn" type="button">恢复默认</button></div>
                                        </div>
                                    </details>
                                    <details class="sp-settings-subsection sp-prompt-tags"><summary>标签清洗</summary>
                                        <div class="sp-prompt-body">
                                            <p class="sp-cfg-hint">白鳥系列插件全部共享</p>
                                            <div class="sp-mode-opt sp-tag-opt"><span>保留包裹符</span><input id="sp-mem-keeptags" class="sp-input sp-tag-input" type="text" placeholder="content" value=""></div>
                                            <div class="sp-mode-opt sp-tag-opt"><span>剔除包裹符</span><input id="sp-mem-extratags" class="sp-input sp-tag-input" type="text" placeholder="think,reasoning" value=""></div>
                                        </div>
                                    </details>
                                    <details class="sp-settings-subsection sp-prompt-storyclock"><summary>时间戳提示词</summary>
                                        <div class="sp-prompt-body">
                                            <p class="sp-cfg-hint" id="sp-storyclock-coordination">${clockStatus}</p>
                                            <p class="sp-cfg-hint"><strong>全部内容均可编辑</strong>；留空＝用内置完整默认（默认词随插件更新走）。删除 SDC 标签或机器合同可能导致时间戳无法识别，风险由你承担。务必让两端各带 date、weekday、time；旧无星期标记仍兼容读取，但不会从现实年份补星期。</p>
                                            <textarea id="sp-storyclock-prompt" class="sp-input sp-theater-cfg-textarea" placeholder="留空＝用内置完整默认强制词。"></textarea>
                                            <div class="sp-config-actions"><button id="sp-storyclock-prompt-load" class="sp-mem-btn" type="button">载入默认再改</button><button id="sp-storyclock-prompt-reset" class="sp-mem-btn" type="button">恢复默认</button></div>
                                        </div>
                                    </details>
                                    <details id="sp-space-section" class="sp-settings-subsection sp-prompt-space"><summary>间 · 人格 / 说话风格</summary>
                                        <div class="sp-prompt-body">
                                            <p class="sp-cfg-hint">「间」用于文字聊天，可在这里选择人格来源。</p>
                                            <label class="sp-mode-opt"><input type="checkbox" id="sp-space-use-character-persona"><span>使用当前角色人设</span></label>
                                            <p class="sp-cfg-hint">开启后以AI人物性格、说话习惯和思考方式作为聊天人格；只写直接回复，不插入动作、神态或场景旁白。多人卡按点名或话题选择口吻，可标名换人。关闭后使用默认顾问或下方自定义语气。</p>
                                            <div id="sp-space-persona-editor">
                                                <label class="sp-cfg-label">顾问人格 / 说话风格</label>
                                                <textarea id="sp-space-persona" class="sp-input sp-theater-cfg-textarea" placeholder="留空＝使用内置顾问语气；填写后替换顾问语气。支持 {{char}} / {{user}}。"></textarea>
                                                <p class="sp-cfg-hint">只作用于「间」的顾问模式，不影响面正式稿生成。</p>
                                            </div>
                                        </div>
                                    </details>
                                    <details id="sp-theater-section" class="sp-settings-subsection sp-prompt-theater-write"><summary>棱 · 写作提示词</summary>
                                        <div class="sp-prompt-body">
                                            <label class="sp-cfg-label">写作提示词（文风 + 范文）</label>
                                            <textarea id="sp-theater-style" class="sp-input sp-theater-cfg-textarea" placeholder="指定文体基调、节奏、感官描写要求，禁套路化开头结尾；也可直接贴 1-2 段你认可的文笔让 AI 模仿其笔触…"></textarea>
                                        </div>
                                    </details>
                                </div>
                            </details>

                                </div>
                            </details>

                            <!-- ═══════════ 注入与内容设置 ═══════════ -->
                            <details class="sp-settings-layer" id="sp-settings-content">
                                <summary class="sp-settings-layer-title">注入与内容设置</summary>
                                <div class="sp-settings-layer-body">
                                    <div class="sp-settings-section sp-settings-section-static" id="sp-inject-master-section">
                                        <div class="sp-settings-section-title">潜伏注入总开关</div>
                                        <div class="sp-settings-section-body">
                                            <label class="sp-mode-opt">
                                                <input type="checkbox" id="sp-inject-enabled" ${settings.injectEnabled !== false ? 'checked' : ''}>
                                                <span>允许潜伏注入主楼 AI（线 / 面 / 刻度）</span>
                                            </label>
                                            <p class="sp-cfg-hint">总闸：关闭则线 / 面 / 刻度一律不注入主楼 AI（不影响楼内展示、手动生成或间里的应用按钮）。各模块自身的注入开关仍需分别开启才生效；应用按钮仍须由你点击。</p>
                                        </div>
                                    </div>

                                    <details class="sp-settings-section" id="sp-module-injection-section">
                                        <summary class="sp-settings-section-title">模块注入</summary>
                                        <div class="sp-settings-section-body">
                                            <div class="sp-settings-subsection-static"><div class="sp-settings-subsection-title">线 · 潜伏注入</div>
                                                <label class="sp-mode-opt"><input type="checkbox" id="sp-lines-inject" ${settings.linesInject === true ? 'checked' : ''}><span>潜伏注入主楼 AI</span></label>
                                                <p class="sp-cfg-hint">活跃线隐形注入主楼 AI（聊天不显示），让伏笔作为暗流自然呈现。会改 AI 行为、略增 token，默认关。</p>
                                            </div>
                                            <div class="sp-settings-subsection-static"><div class="sp-settings-subsection-title">面 · 大纲注入</div>
                                                <label class="sp-mode-opt"><input type="checkbox" id="sp-outline-inject" ${settings.outlineInject === true ? 'checked' : ''}><span>大纲自动注入</span></label>
                                                <p class="sp-cfg-hint">沿大纲节点提供走向参考：每隔若干楼<b>独立判定</b>当前演到哪个节点，把「当前节点 + 下一步方向」隐形注入主楼 AI（聊天不显示）。游标<b>只进不退、无信号不动</b>，写再多跑题日常也不硬推。默认关，需先有一版面。</p>
                                            </div>
                                            <div class="sp-settings-subsection-static"><div class="sp-settings-subsection-title">刻度 · 潜伏注入</div>
                                                <label class="sp-mode-opt"><input type="checkbox" id="sp-ledger-inject" ${settings.ledgerInject === true ? 'checked' : ''}><span>潜伏注入主楼 AI</span></label>
                                                <p class="sp-cfg-hint">按剧情挑几条此刻最相关的账（伤情 / 约定 / 周期），隐形注入主楼 AI（聊天不显示），让它<b>记得</b>角色身上的账、随天数表现出该有的样子（不生硬点破）。会改 AI 行为、略增 token，默认关。开后楼内「线」块下方会多一个只读<b>标注打捞</b>框，可核对本回合实际注入了哪几条。</p>
                                            </div>
                                        </div>
                                    </details>

                                    <details class="sp-settings-section" id="sp-content-switches-section">
                                        <summary class="sp-settings-section-title">功能与内容开关</summary>
                                        <div class="sp-settings-section-body">
                                            <label class="sp-mode-opt"><input type="checkbox" id="sp-lines-enabled" ${settings.linesEnabled !== false ? 'checked' : ''}><span>线</span></label>
                                            <label class="sp-mode-opt"><input type="checkbox" id="sp-dashed-enabled" ${settings.dashedEnabled === true ? 'checked' : ''}><span>冷知识</span></label>
                                            <div class="sp-mode-opt sp-mode-opt-sub sp-dashed-keep-row">
                                                <input type="checkbox" id="sp-dashed-cleanup-enabled" ${settings.dashedCleanupEnabled !== false ? 'checked' : ''}>
                                                <label for="sp-dashed-cleanup-enabled">冷知识保存数量</label>
                                                <input id="sp-dashed-keep-count" class="sp-input sp-interval-input" type="number" min="2" step="1" value="${escapeAttr(String(dashedKeepCount))}" ${settings.dashedCleanupEnabled !== false ? '' : 'disabled'} aria-label="保留最近多少条未锁冷知识">
                                            </div>
                                            <label class="sp-mode-opt"><input type="checkbox" id="sp-ledger-capture-enabled" ${settings.ledgerCaptureEnabled === true ? 'checked' : ''}><span>刻度</span></label>
                                            <p class="sp-cfg-hint">线控制手动生成和推进、自动推进与潜伏注入。冷知识控制手动生成、随线生成与楼内显示。刻度控制手动和自动标注、更新与潜伏注入。</p>
                                        </div>
                                    </details>

                                    <details class="sp-settings-section" id="sp-adult-scale-section">
                                        <summary class="sp-settings-section-title">内容偏好设置</summary>
                                        <div class="sp-settings-section-body">
                                            <p class="sp-cfg-group">剧情推进幅度（构画共用）</p>
                                            <div class="sp-mode-row" id="sp-narrative-pace-row"><!-- populated when settings opens --></div>
                                            <p class="sp-cfg-hint">仅用于构画内部线、面及间内线创作的时间跨度与过渡取舍，不影响酒馆正文，不改变时间戳判定，不用于点卡片。</p>
                                            <hr class="sp-mem-divider">
                                            <p class="sp-cfg-group" id="sp-scale-hint">创作关注尺度（按角色保存）</p>
                                            <div class="sp-mode-row" id="sp-scale-row"><!-- populated when settings opens --></div>
                                            <p class="sp-cfg-hint">仅影响构画内部点、线、面及间内相关卡片生成；尺度决定观察焦点，不改变冲突强度或时间速度，不影响酒馆正文。</p>
                                            <hr class="sp-mem-divider">
                                            <p class="sp-cfg-group">剧情走向倾向（按角色保存）</p>
                                            <div class="sp-mode-row" id="sp-line-direction-row"><!-- populated when settings opens --></div>
                                            <p class="sp-cfg-hint">仅影响构画内部点、线、面及间内相关卡片生成；只在事实、动机、时间与因果均支持的合理走向中调整优先级，不影响酒馆正文；用户本轮明确要求优先。</p>
                                            <hr class="sp-mem-divider">
                                            <p class="sp-cfg-group">成人剧情模式（按角色保存）</p>
                                            <div class="sp-mode-row" id="sp-adult-row"><!-- populated when settings opens --></div>
                                        </div>
                                    </details>
                                </div>
                            </details>

                            <!-- ═══════════ 推进设置 ═══════════ -->
                            <details class="sp-settings-layer" id="sp-settings-pace">
                                <summary class="sp-settings-layer-title">推进设置</summary>
                                <div class="sp-settings-layer-body">
                                    <details class="sp-settings-section" id="sp-axis-section">
                                        <summary class="sp-settings-section-title">日期与点</summary>
                                        <div class="sp-settings-section-body">
                                            <label class="sp-mode-opt"><input type="checkbox" id="sp-almanac-autodetect" ${settings.almanacAutoDetect !== false ? 'checked' : ''}><span>读不到时间戳时，用 API 兜底判定日期</span></label>
                                            <label class="sp-mode-opt"><span>每</span><input id="sp-almanac-judge-interval" class="sp-input sp-interval-input" type="number" min="1" value="${escapeAttr(String(almanacInterval))}"><span>条 AI 回复兜底一次</span></label>
                                            <p class="sp-cfg-hint">有戳时每楼直接读、<b>不调 API</b>；只有漏打戳、或戳没写月日（如「谷雨」）时，才隔几楼调一次 API 从正文推算日期补上。<b>关掉＝只认戳、绝不为日期调 API</b>。</p>
                                            <label class="sp-mode-opt"><input type="checkbox" id="sp-schedule-autodetect" ${settings.scheduleAutoDetect === true ? 'checked' : ''}><span>点：后台自动跟随「今天」</span></label>
                                            <p class="sp-cfg-hint">开＝「今天」一推进就<b>自动在后台重排点</b>到今天（<b>每次多一趟 API</b>）。<b>关（默认）＝点原地不动、不后台调 API</b>；你想让点对齐今天时，去点面板<b>手动刷新一次</b>即可（刷新出来的点就从今天起排）。不常用点、想省 API 的就别开。</p>
                                        </div>
                                    </details>
                                    <details class="sp-settings-section" id="sp-pace-lines-section">
                                        <summary class="sp-settings-section-title">线</summary>
                                        <div class="sp-settings-section-body">
                                            <p class="sp-cfg-group">推进策略</p>
                                            <div class="sp-mode-row">
                                                <label class="sp-mode-opt"><input type="radio" name="sp-lines-mode" value="turns" ${linesMode === 'turns' ? 'checked' : ''}><span>回合制，每</span><input id="sp-lines-interval" class="sp-input sp-interval-input" type="number" min="1" value="${escapeAttr(String(linesInterval))}"><span>条 AI 回复推进一次</span></label>
                                                <label class="sp-mode-opt"><input type="radio" name="sp-lines-mode" value="days" ${linesMode === 'days' ? 'checked' : ''}><span>时间制，按游戏内日期变化推进</span></label>
                                                <label class="sp-mode-opt"><input type="radio" name="sp-lines-mode" value="manual" ${linesMode === 'manual' ? 'checked' : ''}><span>手动推进，由用户点击按钮触发</span></label>
                                            </div>
                                        </div>
                                    </details>
                                    <details class="sp-settings-section" id="sp-outline-section">
                                        <summary class="sp-settings-section-title">面</summary>
                                        <div class="sp-settings-section-body">
                                            <label class="sp-cfg-group">判定节奏</label>
                                            <label class="sp-mode-opt"><span>每</span><input id="sp-outline-judge-interval" class="sp-input sp-interval-input" type="number" min="1" value="${escapeAttr(String(outlineInterval))}"><span>条 AI 回复判定一次推进</span></label>
                                            <p class="sp-cfg-hint">楼数越大越省 token、越迟钝；越小越灵敏、开销越高（<b>每次判定 = 一次额外 API</b>）。默认 3。</p>
                                        </div>
                                    </details>
                                    <details class="sp-settings-section" id="sp-pace-ledger-section">
                                        <summary class="sp-settings-section-title">刻度</summary>
                                        <div class="sp-settings-section-body">
                                            <label class="sp-mode-opt"><span>每</span><input id="sp-ledger-capture-interval" class="sp-input sp-interval-input" type="number" min="0" max="30" value="${escapeAttr(String(captureInterval))}"><span>条 AI 回复标注一次</span></label>
                                            <label class="sp-mode-opt"><span>每</span><input id="sp-ledger-judge-interval" class="sp-input sp-interval-input" type="number" min="0" max="30" value="${escapeAttr(String(judgeInterval))}"><span>条 AI 回复更新一次现状</span></label>
                                            <p class="sp-cfg-hint">刻度开启时，间隔设为 0 只关闭对应自动任务，仍可手动标注或更新。默认每 5 条自动标注、每 4 条自动更新现状。依据前一条 AI 正文标注和更新，最新回复在下一条 AI 出现后纳入。</p>
                                            <p class="sp-cfg-group">首次历史溯源范围</p>
                                            <label class="sp-mode-opt"><input type="radio" name="sp-ledger-history-scope" value="recent" ${settings.ledgerHistoryScope !== 'all' && settings.ledgerHistoryScope !== 'custom' ? 'checked' : ''}><span>最近</span><input id="sp-ledger-history-limit" class="sp-input sp-interval-input" type="number" min="1" max="500" value="${escapeAttr(String(Math.max(1, Math.min(500, Number(settings.ledgerHistoryLimit) || 50))))}"><span>个有效历史角色回复（默认）</span></label>
                                            <label class="sp-mode-opt"><input type="radio" name="sp-ledger-history-scope" value="all" ${settings.ledgerHistoryScope === 'all' ? 'checked' : ''}><span>全部有效历史角色回复</span></label>
                                            <label class="sp-mode-opt"><input type="radio" name="sp-ledger-history-scope" value="custom" ${settings.ledgerHistoryScope === 'custom' ? 'checked' : ''}><span>自定真实楼号</span><input id="sp-ledger-history-start" class="sp-input sp-interval-input" type="number" min="0" value="${escapeAttr(String(Math.max(0, Number(settings.ledgerHistoryStartFloor) || 0)))}"><span>至</span><input id="sp-ledger-history-end" class="sp-input sp-interval-input" type="number" min="0" value="${escapeAttr(String(Math.max(0, Number(settings.ledgerHistoryEndFloor) || 0)))}"><span>楼</span></label>
                                            <p class="sp-cfg-hint">范围只用于首次从旧到新查当前候选的来源；包含已隐藏的角色回复，排除用户楼与明确系统提示，每批最多 6 个有效楼。它与上面的自动触发间隔是两回事。</p>
                                        </div>
                                    </details>
                                </div>
                            </details>

                            <!-- ═══════════ 数据设置 ═══════════ -->
                            <details class="sp-settings-layer" id="sp-settings-data">
                                <summary class="sp-settings-layer-title">数据设置</summary>
                                <div class="sp-settings-layer-body">
                                    <details class="sp-settings-section" id="sp-theater-template-section">
                                        <summary class="sp-settings-section-title">小剧场模板库</summary>
                                        <div class="sp-settings-section-body">
                                            <p class="sp-cfg-hint">存于专用世界书 <code>构画-棱-小剧场模板</code>，全局共享、不进聊天文件、绝不注入 AI。棱输入区可点选模板起草；缓存用量与清理见“存储管理”。</p>
                                            <div id="sp-theater-tpl-mgr" class="sp-theater-tpl-mgr"><div class="sp-theater-list-empty">（打开设置时自动加载）</div></div>
                                        </div>
                                    </details>
                                    <details class="sp-settings-section" id="sp-storage-section">
                                        <summary class="sp-settings-section-title">存储管理</summary>
                                        <div class="sp-settings-section-body">
                                            <p class="sp-cfg-hint">统管构画的数据占用，按存储位置分层。</p>
                                            <div id="sp-storage-mode-card" class="sp-storage-mode-card" hidden>
                                                <div class="sp-storage-group-head">旧构画数据需要迁回聊天</div>
                                                <div id="sp-storage-mode-status" class="sp-cfg-hint"></div>
                                                <div class="sp-mem-actions"><button id="sp-storage-return" class="sp-save-btn" type="button">迁回聊天</button></div>
                                            </div>
                                            <div class="sp-storage-mode-card">
                                                <div class="sp-storage-group-head">当前聊天 · 按模块备份与迁入</div>
                                                <p class="sp-cfg-hint">只处理你勾选的点、线、面、间、日历／历法或已保存小剧场。不会带走正文、记忆、刻度、设置、密钥、坐标收藏与本机草稿。</p>
                                                <div class="sp-mem-actions">
                                                    <button id="sp-storage-portable-export" class="sp-save-btn" type="button">${icon("file-export")} 导出数据</button>
                                                    <button id="sp-storage-portable-import" class="sp-mem-btn" type="button">${icon("file-import")} 导入数据</button>
                                                    <input id="sp-storage-portable-file" type="file" accept=".json,application/json" hidden>
                                                </div>
                                            </div>
                                            <div id="sp-storage-body"><div class="sp-cfg-hint">（打开设置时自动统计…）</div></div>
                                            <div class="sp-mem-actions"><button id="sp-storage-refresh" class="sp-mem-btn">刷新用量</button></div>
                                        </div>
                                    </details>
                                    <details class="sp-settings-section" id="sp-diagnostics-section">
                                        <summary class="sp-settings-section-title">诊断管理</summary>
                                        <div class="sp-settings-section-body">
                                            <div class="sp-diagnostics-block">
                                                <div class="sp-cfg-group">AI 输入</div>
                                                <p class="sp-cfg-hint"><strong>仅供本人排查。</strong>这里是最近一次实际发给 AI 的完整输入，可能包含最近聊天、上下文、世界书和提示词等敏感内容，不建议公开分享。</p>
                                                <details class="sp-diagnostics-preview sp-diagnostics-preview-empty" id="sp-diagnostics-ai-input-preview">
                                                    <summary class="sp-diagnostics-preview-title">查看最近 AI 输入</summary>
                                                    <pre class="sp-diagnostics-pre" id="sp-diagnostics-ai-input-pre" aria-live="polite">（尚未发送请求）</pre>
                                                    <div class="sp-diagnostics-actions" id="sp-diagnostics-ai-input-actions" hidden>
                                                        <button class="sp-diagnostics-copy-btn" id="sp-diagnostics-ai-input-copy" type="button" disabled>${icon("copy")} 复制 AI 输入</button>
                                                    </div>
                                                </details>
                                            </div>
                                            <hr class="sp-mem-divider">
                                            <div class="sp-diagnostics-block">
                                                <div class="sp-cfg-group">请求诊断</div>
                                                <p class="sp-cfg-hint"><strong>适合发给开发者。</strong>复制最近 30 条安全诊断日志；不含正文、提示词、API Key 或 URL。</p>
                                                <button id="sp-diagnostic-export" class="sp-save-btn" type="button">${icon("copy")} 复制最近诊断日志</button>
                                            </div>
                                            <div class="sp-diagnostics-block">
                                                <div class="sp-cfg-group">当前聊天诊断包</div>
                                                <p class="sp-cfg-hint">包含两楼 AI 输入与原始回复，可能含剧情。它不是完整可导入备份，也不会包含 API 密钥、地址或请求头。</p>
                                                <button id="sp-current-diagnostic-export" class="sp-save-btn" type="button">${icon("file-export")} 导出当前聊天诊断包</button>
                                            </div>
                                            <hr class="sp-mem-divider">
                                            <div class="sp-diagnostics-block">
                                                <div class="sp-cfg-group">窗口排查</div>
                                                <p class="sp-cfg-hint">开始记录后返回间复现，收起键盘再回来复制。仅记录界面信息，一分钟后自动停止。</p>
                                                <div class="sp-mem-actions">
                                                    <button id="sp-window-diagnostic-start" class="sp-save-btn" type="button"><span id="sp-window-diagnostic-start-label">开始记录</span></button>
                                                    <button id="sp-window-diagnostic-copy" class="sp-save-btn" type="button" title="复制窗口诊断" aria-label="复制窗口诊断" disabled>${icon("copy")} 复制结果</button>
                                                    <button id="sp-window-diagnostic-export" class="sp-save-btn" type="button" title="导出窗口诊断文件" aria-label="导出窗口诊断文件" disabled>${icon("file-export")} 导出文件</button>
                                                </div>
                                                <span id="sp-window-diagnostic-status" class="sp-cfg-hint" role="status" aria-live="polite">尚未开始记录。</span>
                                            </div>
                                        </div>
                                    </details>
                                </div>
                            </details>

                        </div><!-- /sp-settings-body -->
                        <div class="sp-settings-footer">
                            <button id="sp-cfg-save" class="sp-save-btn">${icon("device-floppy")} 保存</button>
                            <span id="sp-cfg-msg" class="sp-cfg-msg"></span>
                        </div>
                    </div><!-- /sp-settings-overlay -->

                    <div class="sp-main">
                        <div class="sp-body" id="sp-body">
                            <div class="sp-empty">${icon("calendar")}<p>还没有点</p><div class="sp-point-empty-actions"><button class="sp-gen-btn" id="sp-gen-schedule-now">生成点</button><span class="sp-point-tools"><button class="sp-panel-refresh sp-open-daily-menu" title="今天吃点啥" aria-label="今天吃点啥">${icon("tools-kitchen-2")}</button><button class="sp-panel-refresh sp-open-wardrobe" title="今天穿点啥" aria-label="今天穿点啥">${icon("hanger")}</button></span></div></div>
                        </div>

                        <div class="sp-outline-wrap" id="sp-outline-wrap" style="display:none">
                            <div class="sp-schedule-header sp-outline-header">
                                <span class="sp-outline-title">故事面</span>
                                <span class="sp-schedule-label" id="sp-outline-node-count">0 个节点</span>
                                <button class="sp-panel-refresh sp-refresh-outline" title="重新生成面" aria-label="重新生成面">${icon("refresh")}</button>
                            </div>
                            <div class="sp-jump-hint">想先讨论或调整面？去「间」说说想法：<button type="button" class="sp-jump-link" id="sp-open-space-discussion">去间讨论草稿 →</button></div>
                            <div class="sp-outline-failure-slot" id="sp-outline-failure-slot"></div>
                            <div class="sp-outline-beats" id="sp-outline-beats">
                                <div class="sp-empty">${icon("polygon")}<p>当前还没有面。可点［生成面］直接生成正式稿；也可去「间」讨论并生成草稿，满意后点［应用到面］。</p><button class="sp-gen-btn sp-outline-gen-btn" id="sp-gen-outline-now">生成面</button></div>
                            </div>
                        </div>

                        <div class="sp-lines-wrap" id="sp-lines-wrap" style="display:none">
                            <div class="sp-lines-toolbar" id="sp-lines-toolbar"></div>
                            <div class="sp-lines-list" id="sp-lines-list">
                                ${emptyLines}
                            </div>
                        </div>

                        <div class="sp-space-wrap" id="sp-space-wrap" style="display:none;flex-direction:column;flex:1;min-height:0">
                            <div class="sp-space-pages" id="sp-space-pages" role="tablist" aria-label="讨论窗口" hidden>
                                <span class="sp-space-page" data-space-page-slot="1" role="presentation">
                                    <button type="button" role="tab" data-space-page="1" aria-selected="true">窗口1</button>
                                    <button type="button" class="sp-icon-btn sp-space-page-close" data-space-close-page="1" title="关闭窗口1" aria-label="关闭窗口1">${icon("x")}</button>
                                </span>
                                <span class="sp-space-page" data-space-page-slot="2" role="presentation">
                                    <button type="button" role="tab" data-space-page="2" aria-selected="false" tabindex="-1">窗口2</button>
                                    <button type="button" class="sp-icon-btn sp-space-page-close" data-space-close-page="2" title="关闭窗口2" aria-label="关闭窗口2">${icon("x")}</button>
                                </span>
                            </div>
                            <div class="sp-space-failure-slot" id="sp-space-failure-slot"></div>
                            <div class="sp-chat-msgs" id="sp-space-msgs"></div>
                            <div class="sp-chat-input-row">
                                <div class="sp-action-menu sp-space-more-menu">
                                    <button type="button" id="sp-space-more" class="sp-icon-btn sp-action-menu-toggle" title="更多" aria-label="更多讨论操作" aria-expanded="false" aria-controls="sp-space-more-list">${icon("dots-vertical")}</button>
                                    <div class="sp-action-menu-list" id="sp-space-more-list" hidden>
                                        <button type="button" id="sp-space-add-page" class="sp-action-menu-item">${icon("plus")}新增</button>
                                        <button type="button" id="sp-space-clear" class="sp-action-menu-item">${icon("clear-all")}清屏</button>
                                    </div>
                                </div>
                                <textarea id="sp-space-input" class="sp-input sp-chat-input-ta" rows="1" placeholder="聊点什么？"></textarea>
                                <button id="sp-space-send" class="sp-icon-btn" title="发送">${icon("send")}</button>
                            </div>
                        </div>

                        <div class="sp-theater-wrap" id="sp-theater-wrap" style="display:none;flex-direction:column;flex:1;min-height:0">
                            <div class="sp-theater-failure-slot" id="sp-theater-failure-slot"></div>
                            <div class="sp-theater-body" id="sp-theater-body"></div>
                        </div>

                        <div class="sp-anchor-wrap" id="sp-anchor-wrap" style="display:none;flex-direction:column;flex:1;min-height:0">
                            <div class="sp-anchor-body" id="sp-anchor-body"></div>
                        </div>

                        <div class="sp-almanac-wrap" id="sp-almanac-wrap" style="display:none;flex-direction:column;flex:1;min-height:0"></div>
                    </div><!-- /sp-main -->

                </div><!-- /sp-content-col -->

                <div class="sp-resize-handle" id="sp-resize-handle">
                    ${icon("arrows-maximize")}
                </div>
            </div>`;
}
