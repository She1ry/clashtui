# Design

## Context

动机与用户确认的产品范围见 [proposal.md](proposal.md)，行为要求见 `specs/management-interface/spec.md` 与 `specs/proxy-diagnostics/spec.md`。

当前实现已经具备可复用的业务和终端基础，但“能渲染、能按键”与完整工作台之间仍有明显断层：

| 已观察到的现状 | 对设计的影响 |
| --- | --- |
| `ui.ts` 只有语义颜色、显示宽度、简单圆角 `Card` 和列表视口 | 保留宽字符和有界视口工具，重建视觉原语，不能继续让每页自行拼文本 |
| `shell.ts` 已按尺寸分 wide/compact/single，但外壳主要是标题、导航和裁剪容器 | 复用行预算思想，改为明确的状态条、导航、全局横幅、页面和动作区 |
| `run.ts` 维护一张包含大量字母键的动作表，并用单个全局 `task`/notice 表示异步工作 | 动作元数据可复用，但需要统一焦点图、风险策略和按动作/对象隔离的反馈状态 |
| `actions.ts` 有另一个轻量 `ActionRegistry`，生产入口并未直接以它作为唯一动作模型 | 合并为一个生产使用的动作注册表，消除组件、帮助、命令搜索和输入路由的重复投影 |
| Overview、Profiles、Proxies 等页面多为一个通用 Card 内的键值行；当前渲染测试主要断言文字与行宽 | 先用真实生产组件做视觉原型和完整帧审阅，再接真实数据；现有断言只能作为回归的一部分 |
| 节点测试的正确 provider 路径是 Mihomo group delay；逐节点 `/proxies/<name>/delay` 对 provider 节点不可用 | 页面自动行为必须是一轮“当前组测速”，不能声称只探测可见 provider 节点 |
| `/v1/app/profiles/:id/use` 当前把 `requiresRestart` 固定为 false，TUI 提交前没有可靠影响摘要 | 增加只读 activation plan，并在提交时按 revision/generation 复核，避免客户端猜测 |
| 已有 `theme.yaml` 解析器、Ink 8 / React 19、PTY 生命周期和三档 fixture | 不更换技术栈；提供旧主题到新语义 token 的兼容映射，并扩展现有 PTY 工具 |

目标环境是不固定品牌的桌面 SSH 终端（包括 Termius、XTerminal 等），不是移动端。设计不能依赖鼠标、Nerd Font、TrueColor、终端专有按键或用户记住动作字母；同时必须保留 `NO_COLOR`、普通字符、宽字符和信号退出恢复。

## Goals / Non-Goals

**Goals:**

- 建立一套可在七页复用的视觉、布局、焦点、控件、动作和反馈体系，使页面看起来属于同一个产品。
- 让可见控件成为交互真相来源，键盘加速键、帮助和命令搜索只消费同一动作描述。
- 在 120×36、80×24、60×18 三档真实终端帧中保持明确的信息层次和关键动作可达性。
- 在不绕过 daemon/IPC 的前提下实现配置切换影响预览和进入 Proxies 的当前组自动测速。
- 将人工视觉审阅设为真实门槛：三张核心页面未获用户明确批准前，不接入生产入口或继续扩展其余页面。

**Non-Goals:**

- 不新增 Rules、Web GUI、鼠标模式、移动端专用导航、主题商店、多语言系统或另一套 TUI 框架。
- 不加入后台周期测速、自动选择最快节点、自动切换配置或新的公网探测。
- 不重写 daemon、发布事务、节点选择或订阅刷新业务；只增加 UI 所需的只读计划和现有操作结果字段。
- 不在本 change 中运行生产迁移、重启真实服务、连接真实 Mihomo 或修改用户代理状态。
- 不把 PNG 像素差异作为跨机器 CI 真相；实际 ANSI cell frame 是规范化回归输入，PNG 是人工审阅产物。

## Decisions

### 1. 固定产品信息架构与三档外壳

页面顺序固定为 `Overview → Proxies → Profiles → Connections → Logs → Activity → System`，路由 ID 与数字键 1–7 使用同一表。布局变化只改变呈现方式，不创建另一套路由或页面状态。

外壳由五个语义区域组成：全局问题横幅、品牌/实时状态、导航、页面内容、上下文动作与局部反馈。每个区域占用明确的行预算；页面拿到实际 `contentRows` 和 `contentColumns`，不得通过额外 sibling 把 footer 推出屏幕。

| 基线 | 导航与品牌 | 页面布局 |
| --- | --- | --- |
| 120×36 | 约 18–20 列左侧 rail；Overview 显示 5–6 行 `ClashTui` ASCII wordmark 和顶部状态条 | Overview 为两列卡片网格；Profiles 为列表/详情双栏；Proxies 为 2–3 列等高卡片 |
| 80×24 | 单行顶部导航；品牌缩为单行标题 | 卡片按优先级堆叠；Profiles 详情全宽；Proxies 为紧凑行列表 |
| 60×18 | 顶部只显示当前页与可聚焦的 Menu 控件，Enter 打开导航选择器；隐藏装饰品牌 | 单栏、受限视口和列表/详情往返；主要动作保留，次要动作进入 More/命令搜索 |

低于 60×18 时显示安全尺寸提示、当前路由和退出入口；不卸载页面状态，不提交草稿或触发自动检测。阈值由纯布局函数决定，resize 只更新布局与视口。

Overview 宽屏卡片结构为：

1. `General`：daemon/core、模式、TUN、健康与全局阻塞状态。
2. `Traffic & Core`：连接数、上传/下载速率、core 版本与运行状态。
3. `Profile & Quota`：当前配置、配额/到期、最近与下次刷新。
4. `Proxy & Egress`：当前组/节点、最近延迟、出口 IP 与检测时间。
5. `Issues & Activity`：只列仍需处理的问题和最近关键操作，宽屏跨整行。

主要动作依次为 `Check exit IP`、`Open Proxies`、`Refresh profile`、`Switch profile`。覆写、计划和高级设置留在 Profiles/System 或 More 中，避免首屏再次成为全部命令的平铺列表。

选择这个结构是因为用户的实际优先级已经明确，且 Mihari 的价值在“状态条 + 分组卡片 + 清晰 rail”，不是复制其页面数量或业务功能。继续沿用一个通用 Card 包住所有文本不能形成相同层次。

### 2. 使用项目自有 Ink 组件系统，不引入另一套 UI 框架

保留 Ink 8 / React 19，新增一组项目自有的无业务组件：

- 布局：`AppFrame`、`NavigationRail`、`TopNavigation`、`NavigationDialog`、`StatusStrip`、`CardGrid`、`SplitPane`。
- 内容：`SectionCard`、`DataRow`、`StatusBadge`、`Metric`、`MiniChart`、`Table`、`ViewportList`、`ViewportGrid`、`EmptyState`。
- 控件：`Button`、`ButtonGroup`、`TextField`、`SelectField`、`ToggleField`、`FormActions`。
- 反馈：`InlineFeedback`、`GlobalBanner`、`ProgressBadge`、`DetailsDialog`、`ConfirmDialog`、`CommandPalette`。

组件只接收数据、焦点和动作描述，不直接导入 IPC client、状态写入器或 controller。页面适配器负责把 view model 变成组件 props，动作处理器只调用共同 IPC workflow。

不采用 `@inkjs/ui`：它会引入另一套焦点、主题和组件状态约定，而本 change 需要精确控制三档行预算、稳定对象焦点和 Mihari 风格的卡片/按钮。项目自有组件可以直接复用现有显示宽度、PTY 生命周期和 Ink 8 兼容性，且不增加运行时依赖。该取舍的成本是需要更多组件测试，但这些测试正是本次缺失的验收面。

### 3. 语义主题以基础 ANSI 为默认，旧 theme.yaml 通过适配层继续工作

新增统一 token：`brand`、`sectionTitle`、`focus`、`active`、`text`、`muted`、`success`、`warning`、`danger`、`upload`、`download`、`border`、`disabled`。默认值优先使用终端基础/明亮 ANSI 名称，不设置整屏背景；`surface` 背景仅在终端支持且不会吞掉文字对比度时使用。

`theme.yaml` 解析继续接受现有结构：tabbar/highlight 映射至 brand/focus，section title/border/text/muted 映射至对应 token，缺失的新 token 回退默认值。可选新增 `semantic` 段作为显式覆盖，但旧文件无需迁移或重写。`NO_COLOR` 或 `TERM=dumb` 时移除颜色和背景，只保留文字、粗体、`>` 焦点、`●`/`*` 当前值及普通字符降级；`●` 不可用时使用 `*`。

页面不得直接写颜色；上传和下载分别使用固定的 `upload`/`download` token。焦点与当前生效选择永远使用不同 token 和标记，避免“光标移动即切换”的错觉。

### 4. 一个焦点控制器和一个动作注册表驱动所有入口

将当前 `run.ts` 私有 `TuiAction` 与 `actions.ts` 注册表合并为生产使用的 `ActionRegistry`。动作描述至少包含：

- 稳定 `id`、英文 `label`、作用域和可选加速键；
- `enabled` 与非空 `disabledReason`；
- `risk`：`immediate`、`impact-aware`、`destructive`、`explicit-save`；
- 目标对象 ID 和用于去重的 invocation key；
- 执行函数与局部反馈落点。

可见 Button、footer、帮助、命令搜索和快捷键都读取该描述；只有 `registry.invoke(id)` 能执行动作。footer 只显示当前焦点区域最相关的少量动作，不再拼接整套 `SHORTCUT_HINT`。数字页签、`?`、`q`、Ctrl+K、方向键、j/k 等保留为加速键；旧的 `s/S/i/v/a/x/L/u` 只有在仍对应清晰可见控件时才可保留，否则从全局输入路由移除并在迁移文档列明。

焦点控制器维护 `scope stack + region + stable target id`：

- Tab/Shift+Tab 在 rail/header/content/action bar 等区域间循环；方向键或 j/k 只在当前区域移动。
- 页面列表和卡片用对象 ID 保存焦点，排序/刷新后重新解析位置。
- Dialog 入栈后独占输入；关闭恢复触发控件 ID。不能再打开第二个编辑 dialog；帮助/详情是否可叠加由同一 stack 明确决定。
- 60×18 导航选择器也是普通 modal scope，普通字符和 Enter 不穿透页面。

这比继续增加 `useInput` 分支更容易证明“一个按键只有一个所有者”，也让组件、PTY 和命令搜索使用同一套动作状态。

### 5. 动作运行态按 invocation key 隔离，不再由单个全局 task 表示

新增 UI action runtime map，键由 `action id + target identity` 组成；值记录本地阶段、开始时间、operation ID、最近摘要、错误和是否可取消。它只负责展示与关联，daemon operation 仍是持久真相。

- 相同 invocation key 正在等待时，再次执行打开原详情或聚焦原反馈，不提交新 operation。
- 互不冲突的只读动作可并行显示；业务写入仍服从 daemon 的全局提交闸门。
- 普通成功使用短时完成态后淡出；失败保留，直到重试、对应状态恢复或用户关闭。
- daemon 离线、`recovery_required` 和必须处理的待重启由 snapshot 分类为全局 banner，不塞入任意一个页面 notice。
- DetailsDialog 展示有界原文并提供显式 `Copy`/`c`。复制采用有长度上限的 OSC 52 适配器，只在用户动作时发送；不假定终端确认成功，失败或未知时保留可滚动正文并提示可能含敏感诊断内容。

Activity 从 daemon 操作记录重建持久状态；关闭详情只改变 UI，不调用 cancel。只有操作处于可取消阶段且用户激活 Cancel action 时才发取消请求。

### 6. 风险策略在动作层统一执行

`immediate` 动作直接执行：节点选择、模式切换、订阅刷新、出口检测和只需 reload 的配置切换。`destructive` 动作必须打开默认焦点为 Cancel 的确认层：删除配置、停止/重启服务、core 更新/回滚以及关闭全部连接。`explicit-save` 表单只有 Save 可提交，Esc/Cancel 只丢弃或保留本地草稿。

配置切换是 `impact-aware`，不能由前端名称或当前 TUN 开关猜测。增加只读接口：

`GET /v1/app/profiles/:id/activation-plan`

返回有界、无敏感正文的摘要：`profileId`、`targetGenerationId`、`expectedRevision`、`coreState`、`effect`（`reload`、`restart`、`pending_start`、`blocked`、`unknown`）、稳定 reason code 与用户可读摘要。计划读取已保存 generation/manifest、当前活动 generation 和可核对运行态，不下载、不运行脚本、不写状态。不能证明仅 reload 时使用 `unknown`，不能乐观降级为 reload。

`POST /v1/app/profiles/:id/use` 增加 `expectedRevision`、`targetGenerationId` 和显式 `allowRestart`。后台在提交前重新分类影响并核对计划身份；版本变化返回 conflict 让 TUI 重新计划。新 TUI 对 reload 传 false，对已确认 restart 传 true。为兼容同版本之前的 CLI 调用，缺少 `allowRestart` 的旧请求暂按既有 CLI 策略处理，但新 TUI 必须在握手能力缺失时禁用 Use 并提示 daemon 升级，不能回退为盲目提交。

影响分类提取为 profile switch 与 refresh 共用的纯函数，不能继续由 `/use` 调用点写死 `requiresRestart: false`。真正发布仍走现有 `ProfileService`/publish transaction，不增加第二条写入路径。

### 7. Proxies 页面每次访问只启动一轮当前组测速

进入 Proxies 建立一个带 visit ID 的自动测速 session。catalog 和当前组加载成功后，session 对当前组提交一次 `POST /v1/app/proxies/test`，优先使用 `noWait` 获得 operation ID，使界面立即显示组级与可见节点的 Testing 状态。普通重渲染、轮询、滚动和进入后切组都不创建第二个 session；手动 `Test current group` 是用户明确的新动作。

Mihomo provider 节点只能通过 group delay 正确测试，因此后台测试当前组全部可测试成员，页面立即更新可见卡片/行并缓存同组其余结果。界面文案使用 `Testing current group`，不声称只探测可见节点。结果必须带实际 active profile ID、generation、group 和时间；当前路由现有的 `generationId: null` 必须补成测试发起时的真实身份。

离开页面时：尚未提交的 session 被丢弃；已经被 daemon/controller 接受的组测试不被伪装成已取消，可继续收敛到 Activity。当前 TUI 会停止页面轮询，重新进入时先关联同 profile/generation/group 的 queued/running operation，找不到才开启本次新轮次。配置变化使旧 session 失效，迟到结果只留在原操作和原配置缓存。

测速状态与节点选择完全分离；任何完成顺序、排序变化或失败都不调用 select。手动取消仍遵循已有可取消阶段和有界结果语义。

### 8. 七页都由同一原语重构，但先完成三个核心页面

第一阶段只构建真实生产组件的固定数据原型：

- Overview：品牌、状态条、五组卡片、全局 banner 和四个主要动作。
- Proxies：Basic controls、当前组、卡片/行响应式切换、焦点/当前选择、testing/stale/error 状态和动作条。
- Profiles：宽屏列表/详情、紧凑往返、配额/刷新/计划/覆写状态和显式 Save/Use 控件。

原型组件必须就是随后生产入口使用的组件，不允许在 `docs/` 另做 HTML mock。用户明确审核三档预览并记录批准后，第二阶段才接 IPC view model、activation plan、自动组测速和真实 action runtime；第三阶段用相同原语重做 Connections、Logs、Activity、System。这样把视觉判断放在大量接线之前，同时避免原型被丢弃后实现再次退回旧布局。

其余页面的职责保持：Connections 使用表格/详情及单条与全部关闭的风险差异；Logs 使用过滤、暂停/跟随、旧快照与清空视图；Activity 使用操作列表/详情/取消；System 按实例、core、服务、网络与设置分组，危险动作统一确认。

### 9. 实际 Ink 帧是验收源，PNG 只从该帧派生

扩展固定数据 fixture，使其能通过参数选择页面、状态、尺寸和冻结时间。预览流程在 PTY 中运行真实 `AppFrame` 与页面组件，等待稳定帧后保存：

1. 原始 `.ansi`：含实际 Ink SGR 与光标控制，作为色彩和终端行为证据。
2. 规范化 `.txt`：按最终 cell grid 去除控制序列，作为 CI 全帧 golden 和行/列预算输入。
3. `.svg`/`.png`：由同一 ANSI cell grid 转换，仅供人工查看，不重新排版组件。

预览脚本放在 `packages/clashtui/scripts/`，固定 `TERM=xterm-256color`、时钟、动画帧、locale 和数据。ANSI 到 SVG 使用项目内的有限 SGR/cell-grid 转换器；本机已提供 ImageMagick `convert`，脚本用它把 SVG 栅格化为 PNG并在缺失时明确失败。ImageMagick 是开发验收工具，不进入 npm 运行产物；CI 以 `.ansi`/`.txt` 和组件/PTY 测试为真相，不做跨字体像素 diff。

核心原型至少生成 3 页 × 3 尺寸，并覆盖正常、焦点与当前值区分、执行中、失败/旧快照、全局阻塞中的代表状态。最终七页都保留至少一张代表帧。产物和人工检查表放入 `docs/ui-previews/redesign-tui-experience/` 与 `docs/UI-REDESIGN-REVIEW.md`；审核记录只能引用用户明确的批准，实施代理不得自行填写“approved”。

完整帧 golden 的更新必须通过显式命令，并在测试输出中列出变更文件；普通 `npm test` 不自动重写。断言同时检查页面/控件身份、行列预算和无意业务请求，避免一个文本快照掩盖焦点或行为回归。

### 10. 测试分层覆盖视觉、输入、业务边界和终端恢复

- 纯函数：布局阈值、cell width、card/grid 分配、焦点解析、动作风险、反馈分类、主题降级、activation impact。
- 组件完整帧：三档 Overview/Proxies/Profiles 及七页代表状态；比较规范化全帧，不只 `assert.match` 若干字符串。
- 输入路由：Tab/Shift+Tab、方向键、j/k、Enter、Esc、数字页签、modal trap、command search、disabled reason、旧字母键迁移。
- 行为：直接动作只提交一次、危险确认默认 Cancel、Esc 不保存、重复动作关联原 operation、profile plan 冲突重取。
- 自动组测速：每次进入至多一次、重渲染/滚动/切组不新增、离页未提交不启动、接受后可收敛、旧 generation 不污染、永不 select。
- PTY：120×36、80×24、60×18 resize，基础 ANSI/`NO_COLOR`，宽字符，SIGINT/SIGTERM/正常退出，备用屏/光标/raw mode 恢复。
- 隔离：fixture 只连接临时 loopback 假后台，记录每个请求；任何真实配置路径、生产 socket、真实 controller 或公网请求都使测试失败。

## Risks / Trade-offs

- [强视觉组件增加代码量和维护面] → 以少量稳定原语和统一 token 约束页面，不允许页面复制焦点、按钮或状态样式。
- [完整帧 golden 容易被无审阅更新] → 默认只读，更新需显式命令；PNG 人工审阅与行为测试共同验收，不能只批准 snapshot 变更。
- [不同 SSH 终端的颜色和字宽存在差异] → 默认基础 ANSI、继承背景、普通字符/无色回退；PTY 覆盖三尺寸和宽字符，PNG 不作为跨机器像素真相。
- [ASCII 品牌占用小窗口空间] → 仅宽屏 Overview 显示完整 wordmark，80×24 缩成一行，60×18 完全隐藏。
- [进入 Proxies 会产生额外网络请求] → 每次访问仅当前组一轮、无周期、使用现有超时/有界测试、切组不自动追加，并在 UI 明示 `Testing current group`。
- [Mihomo 组测速会测试不可见 provider 节点] → 规格和文案明确当前组范围，缓存同组结果；不伪装成逐可见节点请求，也不改用错误的 provider 逐节点端点。
- [activation plan 与真正提交之间发生状态变化] → 计划返回 revision/generation，POST 重新分类并拒绝陈旧计划；未知影响按更高风险处理。
- [OSC 52 在某些终端无回执或可能携带敏感诊断] → 仅显式 Copy 才发送、有界长度、显示敏感提示；未知结果不宣称复制成功，正文继续可滚动查看。
- [同时保留旧 UI 和新 UI 会产生双实现漂移] → 只在 fixture 中并行构建新组件；生产切换一次完成，最终不发布长期双 UI 开关。

## Migration Plan

1. 在不改变生产入口的情况下建立语义 token、组件、焦点/动作控制器和固定数据 fixture。
2. 完成 Overview、Proxies、Profiles 的真实 Ink 原型，生成三档 ANSI/PNG 预览和检查表；停止实施并等待用户明确视觉批准。
3. 批准后增加 activation plan、动作 runtime 和页面自动组测速，先用假后台完成 IPC/冲突/结果身份测试，再把三个核心页面接入生产入口。
4. 使用同一原语迁移 Connections、Logs、Activity、System，删除生产 `run.ts` 中被取代的全局 task、重复 action 投影和隐藏快捷键分支。
5. 扩展全帧、组件、PTY、协议和隔离验收，更新 UI 约定、TUI 指南、快捷键迁移说明和 review 记录。
6. 最终切换不迁移用户业务数据；旧 `theme.yaml` 经适配层继续读取，新增 IPC 字段为向后兼容增量。发布前验证旧 CLI 请求策略和新 TUI capability 协商。

回滚使用上一版本 npm 包即可：本 change 不改变 profile/state/generation 格式，旧版本会忽略新增只读端点和响应字段。若新 UI 尚未完成视觉门槛，生产入口保持旧组件，不需要业务回滚。任何真实实例安装或服务重启仍是独立、需用户明确授权的操作。
