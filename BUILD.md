# 开发与维护

## 入口与构建

`index.js` 装配宿主接口与业务模块，`manifest.json` 加载同目录的单一 ESM 产物 `gouhua-app.js`。修改入口可达源码后执行 `npm run build`，同步清单中的 JS 缓存标识，一起交付源码与产物。版本以清单为准，更新内容见 [CHANGELOG.md](CHANGELOG.md)。

构建使用项目声明的 Rolldown 1.2.6。宿主模块保持外部导入，插件内动态模块保留首次调用初始化。CSS、图标与公告使用原资源路径。`diagnostics.local.json` 是运行时读取的本机配置，第三方许可证位于 `vendor/`。`node_modules` 用于本地开发。

## 模块位置

| 模块 | 主要目录 |
| --- | --- |
| 点、菜单、衣橱 | `business/point/`、`ui/point/` |
| 轴、历法、刻度 | `business/axis/`、`business/calendar/`、`business/ledger/` |
| 线与虚线 | `business/lines/` |
| 面 | `business/outline/` |
| 间 | `business/space/` |
| 棱 | `business/theater/` |
| 坐标 | `business/coordinate/` |
| 内置记忆、外部记忆读取 | `memory.js`、`business/memory/` |

主面板结构由 `ui/panel-template.js` 输出。入口按窗口、剧情、历法和设置分组绑定事件。API、世界书、历法管理、便携导入导出的交互分别位于 `ui/api-settings.js`、`ui/world-info-settings.js`、`ui/calendar-manager-events.js` 和 `ui/portable-chat.js`。导入覆盖检查与模块合并由 `runtime/portable-chat-data.js` 处理。

世界书的宿主读取及聊天选择保存在 `runtime/world-info-books.js`，激活、标题补充及「间」的追问选材在 `business/memory/world-info-context.js`。菜单和衣橱共用 `ui/point/recommendation-dialog.js` 的弹窗交互，各自管理生成和图片任务。楼内渲染位于 `business/inline/`，宿主适配与存储位于 `runtime/`，窗口和用户名遮罩位于 `ui/`。保存与生成约定见 [AGENTS.md](AGENTS.md)。

内容 API 选择共享预设时，编辑器和新请求都按 ID 读取最新保存的连接。千千结和构画共用模型、地址和密钥，构画的附加参数保存在预设的 `spAdditionalParams`。选择或编辑预设不会覆盖独立主配置。取消选择或找不到预设时使用主配置。机械任务和小剧场未指定有效连接时跟随内容 API。

棱的本机草稿按角色头像文件名或群组 ID 和聊天名区分。旧草稿只有聊天名，在同名旧草稿区保留，用户可以查看和永久保存。「间」取材只读取当前归属的草稿和本聊天的永久作品。

间的点修改卡随回复保存逐条校验值，编号、目标校验和替换共用点解析器；仅核对目标内容与日期归属，其他条目应用后可继续操作。旧卡缺少逐条资料时沿用原整份校验。

间发送时固定正式面原文的指纹，只有生成可应用面草稿时才随回复保存。模型按需取用正式面正文。缺少指纹的草稿仅供查看，应用时会核对正式面是否仍是发送时的版本。

线的手动和自动推进通常取最近最多 3 条清洗后仍有正文的可见 AI 回复。确认回退到近期正文时扩到最多 6 条。两种窗口均按聊天顺序带上每轮最近最多 3 条玩家输入，以及最后一条 AI 回复后最近一条待回复的玩家输入。

默认时间戳提示词允许按世界观补全缺失年份与星期，并持续沿用；用户自定义提示词仍逐字使用。全年节日提示目标为至少 12 个、通常 12–24 个，可补全架空节庆，生日及剧情纪念日按事实填写；补录纪念日沿原范围，不增加模型请求或自动补跑。

## 千千结取材

千千结可同步调用 `globalThis.STSevenDaysCal?.getAxisCalendar?.({ expectedChatId })`，传入当前 ST 或 TT 的宿主聊天 ID。`apiVersion` 仍为 1，调用方应检查方法是否存在。未传或不匹配、没有当前聊天、插件禁用、角色被排除、旧存储尚未迁回或读取失败时返回 `null`。

成功时返回 `{ chatId, calendar, anchor, source }`。由 `calendar.months` 按顺序读取当前生效的月名和天数。内置历法每年 365 天、二月 28 天，自定义月长按设置读取。`source` 为 `saved` 或 `default`。`anchor` 是当前聊天的有效日期 `{ year?, month, day, eraLabel? }`，没有时为 `null`。历法未填纪年时可使用 `anchor?.eraLabel`。返回值为独立副本，读取不扫描聊天，也不包含节庆、日程或人物数据。

`business/memory/qianqianjie.js` 通过公开只读接口取材，查询结合本次问题、近期正文及将至日期。支持扩充参数的千千结接口按最多 20 条完整摘要、8000 字符摘要预算读取，资料总包默认限 12000 字符。近期正文为空时，在同一配额内保留最近 3 条摘要。旧版接口沿用其现有配额。

人物档案、状态和本人经历按人物身份分区。历史状态结合后续进展读取，私下约定与想法按实际知情范围使用。历史截止楼读取使用对应楼层摘要。

## 验证

从插件根目录执行 `npm run build` 生成分发产物，执行 `node --test` 运行仓库内回归；本机进程隔离受限时，逐个执行 `node <测试文件>`。原生 QR 集成测试依赖酒馆安装目录下的 `quick-reply` 模块。窗口交互记录分别注明浏览器尺寸模拟与实机验证结果，界面隔离范围见 [Shadow DOM 状态](docs/shadow-dom.md)。

设置的「诊断管理 → 窗口排查」支持主动开始记录，复现后复制或导出文件。记录仅留本页内存，最多一分钟、128个事件；复制、导出、关窗或超时后停止监听。报告包含加载资源标识、浏览器、视口、焦点、定位分支及窗口几何和样式，不读取聊天、输入文字、API配置或存档。
