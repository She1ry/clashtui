## 1. 建立安全基线与统一视觉基础

- [x] 1.1 记录当前七页路由、数字键、全局字母快捷键、动作请求和三档布局的回归基线，并为 TUI fixture 增加冻结时钟、固定数据与逐请求记录器；验证现有 TUI 测试通过，fixture 只连接临时 loopback 假后台，任何生产 socket、真实配置目录、公网请求或真实 Mihomo 访问都会使测试失败。
- [x] 1.2 在 `ui.ts` 及专用模块中建立 `brand`、`sectionTitle`、`focus`、`active`、`text`、`muted`、`success`、`warning`、`danger`、`upload`、`download`、`border`、`disabled` 语义 token，并实现旧 `theme.yaml` 映射、基础 ANSI 默认值、`NO_COLOR`/`TERM=dumb` 降级；验证旧主题无需重写、页面不直接硬编码颜色、无色帧仍能区分焦点/当前值/状态。
- [x] 1.3 将三档阈值和行列预算提取为纯布局函数，定义 `AppFrame` 的全局横幅、品牌/状态、导航、内容、动作/反馈五个区域以及低于 60×18 的安全尺寸状态；验证 120×36、80×24、60×18 和低于下限的单元测试不会产生负尺寸、越界行或隐式业务动作。
- [x] 1.4 实现项目自有布局与内容原语 `AppFrame`、三种 Navigation、`StatusStrip`、`CardGrid`、`SplitPane`、`SectionCard`、`DataRow`、`StatusBadge`、`Metric`、`MiniChart`、`Table`、`ViewportList/Grid` 和 `EmptyState`；验证组件在基础 ANSI、宽字符、空数据、长英文和三档尺寸下保持 cell 宽度与裁剪边界。
- [x] 1.5 实现 `Button`/`ButtonGroup`、`TextField`、`SelectField`、`ToggleField`、`FormActions`、`InlineFeedback`、`GlobalBanner`、`ProgressBadge`、`DetailsDialog`、`ConfirmDialog` 和 `CommandPalette`，明确 focus/active/disabled/loading/error 状态；验证每种控件均有可见英文标签、禁用原因和无色标记，组件本身不导入 IPC client、controller 或状态写入器。
- [x] 1.6 合并现有两套动作描述为一个 `ActionRegistry`，加入稳定 ID、label、scope、accelerator、enabled/disabledReason、risk、target、invocation key 和反馈落点；验证 Button、footer、帮助、命令搜索与快捷键从同一注册项投影，且不存在只有隐藏快捷键才能执行的动作。
- [x] 1.7 建立唯一 `FocusController` 的 scope stack、区域循环、稳定对象焦点和 modal trap，并统一 Tab/Shift+Tab、方向键、j/k、Enter、Esc、数字页签、`?`、`q` 与 Ctrl+K 的所有权；验证排序、刷新和 resize 后按对象恢复焦点，dialog 关闭回到触发控件，普通字符和 Enter 不穿透表单或 modal。
- [x] 1.8 更新 `docs/UI-CONVENTIONS.md` 中的 token、组件边界、焦点模型、动作真相来源、三档布局和不依赖鼠标/Nerd Font/TrueColor 的规则；验证文档示例与组件 API/测试名称一致，并明确 `@inkjs/ui` 不作为运行时依赖。

## 2. 用真实 Ink 组件完成三页固定数据原型

- [x] 2.1 用新原语实现固定数据 Overview：宽屏 ClashTui wordmark、实时状态条、五组卡片、全局阻塞横幅和 `Check exit IP`、`Open Proxies`、`Refresh profile`、`Switch profile` 四个主要动作；验证 120×36、80×24、60×18 完整帧的信息顺序、行列预算以及 compact/narrow 对品牌的缩短或隐藏。
- [x] 2.2 用新原语实现固定数据 Proxies：基础控制、当前组、宽屏卡片/紧凑行列表、焦点与当前选择分离、testing/stale/error/disabled 状态和 `Test current group` 等可见动作；验证浏览、滚动、聚焦与切组不会触发 fixture 请求，任何自动结果都不会改变当前节点。
- [x] 2.3 用新原语实现固定数据 Profiles：宽屏列表/详情、紧凑列表/详情往返、quota/refresh/activation/override 状态、影响摘要和显式 Save/Use 控件；验证 draft/saved/applied/pending restart 可区分，Esc/Cancel 不产生保存请求，危险确认默认聚焦 Cancel。
- [x] 2.4 为三个原型补齐组件输入测试与规范化完整帧 golden，覆盖正常、焦点与 active 区分、执行中、失败/旧快照、全局阻塞、禁用原因和无色模式；验证测试比较最终 cell grid 和控件身份，而不只断言少量字符串或行宽。
- [x] 2.5 在 `packages/clashtui/scripts/` 增加真实 PTY 预览流水线，从同一次 Ink 稳定帧输出 `.ansi`、规范化 `.txt`、`.svg` 和 `.png`，固定 TERM、locale、时钟、动画和数据；验证 ANSI→cell/SVG 转换保留受支持的 SGR 和宽字符，ImageMagick 缺失时明确失败且不成为 npm 运行时依赖，普通测试不会自动改写 golden。
- [x] 2.6 生成 Overview、Proxies、Profiles 各 120×36、80×24、60×18 的九组基线预览，并在 `docs/UI-REDESIGN-REVIEW.md` 列出层次、裁剪、焦点/active、控件可达性、状态和终端兼容检查项；验证产物全部来自实际 Ink fixture、文件尺寸/页面标签可追溯，且预览生成期间假后台请求记录为空。

## 3. 人工视觉批准门槛（后续任务的硬依赖）

- [x] 3.1 向用户展示九组 ANSI/PNG 预览并收集明确的批准或逐项修改意见；只有用户明确批准后才在 `docs/UI-REDESIGN-REVIEW.md` 记录日期、审阅范围和结论并勾选本任务，实施代理不得自行写入 approved，未批准时必须停止且不得开始第 4–8 组任务。

## 4. 在批准后补齐协议与生产交互运行时

- [x] 4.1 提取 profile switch/refresh 共用的 activation impact 纯分类器，返回 reload/restart/pending_start/blocked/unknown 和稳定 reason code；验证端口、TUN、core 状态、活动 generation 与未知输入的表驱动测试，无法证明 reload 时必须返回更高风险结果。
- [x] 4.2 实现只读 `GET /v1/app/profiles/:id/activation-plan` 及 capability 宣告，返回有界的 profile/generation/revision/core/effect/reasons 摘要；验证请求不下载订阅、不运行脚本、不写状态、不泄露配置正文或凭据，并覆盖不存在、无 generation、冲突与 unknown 情形。
- [x] 4.3 扩展 `POST /v1/app/profiles/:id/use` 接收 `expectedRevision`、`targetGenerationId`、显式 `allowRestart`，提交前重新分类并拒绝陈旧计划；验证 reload 直接路径、restart 明确确认、TOCTOU conflict 重取计划、新 TUI 在 capability 缺失时禁用 Use，以及旧 CLI 省略字段时保持既有兼容策略。
- [x] 4.4 修正组测速操作身份，使接受结果和状态始终携带发起时的 active profile ID、真实 generation、group、时间与 operation ID，并支持 no-wait 查询/重连；验证配置切换后的迟到结果只归属旧身份，取消保留已完成结果，接口不提供或调用自动选节点路径。
- [x] 4.5 实现按 `action id + target identity` 隔离的 UI action runtime map，关联 daemon operation、局部进度、终态、错误和可取消状态；验证重复 invocation 聚焦原详情而不重提，互不冲突的只读任务可并行，普通成功可消退，失败持续到重试/恢复/关闭，daemon 离线/recovery/pending restart 进入全局横幅。
- [x] 4.6 实现有界 DetailsDialog 与显式 OSC 52 Copy 适配器，并把完整持久历史交给 Activity；验证只在用户激活 Copy 时发送、长度受限、未知/失败不虚报成功、敏感诊断有提示，关闭详情不取消操作或清除全局状态。
- [x] 4.7 将风险策略集中到 ActionRegistry：immediate、impact-aware、destructive、explicit-save，并将生产输入路由改为只调用 `registry.invoke`；验证节点/模式/刷新/出口直接执行，reload 切换直接执行，restart/端口/TUN 切换展示影响，删除/服务/core 动作确认且默认 Cancel，Esc 永不保存。
- [x] 4.8 迁移数字键为 1 Overview、2 Proxies、3 Profiles、4 Connections、5 Logs、6 Activity、7 System，退役或重映射无可见控件支撑的 `s/S/i/v/a/x/L/u` 等全局字母键；验证 rail/top/dialog/数字键共享同一路由表，并在 `docs/TUI-GUIDE.md` 记录 BREAKING 快捷键变化与可见替代路径。

## 5. 接入三个核心页面的真实 view model 与动作

- [x] 5.1 将生产入口切换到新 `AppFrame`、FocusController 和 ActionRegistry，保留旧页面实现仅供迁移期间的非生产对照；验证 resize 保留当前路由、对象焦点、视口和草稿，低于 60×18 只显示安全提示且不提交任何操作。
- [x] 5.2 接入 Overview 的 daemon/core、当前 profile、mode/TUN、traffic/connections、quota/refresh、proxy/egress、issues/activity view model 和四项主要动作；验证已有快照读取失败时保留并标记 stale，优先信息不因次要详情挤出三档帧，读取页面不额外触发公网请求。
- [x] 5.3 为每次 Proxies 访问建立 visit ID，在 catalog/当前组就绪后至多提交一次 no-wait 当前组 group delay，并优先更新可见节点、缓存同组其余结果；验证重渲染/滚动/停留/进入后切组不新增自动任务，离页前未提交则丢弃，已接受任务可进入 Activity，重进先关联同身份运行任务否则开新轮，任何完成顺序都不调用 select。
- [x] 5.4 接入 Profiles 的列表/详情、quota、refresh、schedule、script/override、activation plan、Save 与 Use 流程；验证 compact/narrow 往返不丢草稿，Save 只提交一次，reload 直接切换，restart 影响确认默认 Cancel，plan conflict 刷新后要求重新决策。
- [x] 5.5 删除生产 `run.ts` 中已被取代的单一全局 task/notice、重复 action 投影、巨型 `SHORTCUT_HINT` 和已退役按键分支，并确保页面组件不直连 controller/状态文件；验证静态依赖检查只有 workflow/IPC 层执行业务请求，帮助、footer、command search 与页面控件显示一致状态。
- [x] 5.6 为三个核心页面补齐假后台集成、完整帧和 PTY 行为测试，并更新 `docs/TUI-GUIDE.md` 的日常路径、动作风险与自动当前组测速说明；验证测试覆盖三档尺寸、错误/离线/旧数据、重复动作和 profile/generation 隔离，且全套请求日志中没有生产地址或未声明副作用。

## 6. 用同一系统迁移其余四页

- [x] 6.1 重构 Connections 为响应式表格/详情与可见过滤动作，区分直接关闭单条连接和确认关闭全部连接；验证对象焦点在刷新/排序后稳定，close-all 默认 Cancel，旧快照和失败就地保留并可查看详情。
- [x] 6.2 重构 Logs 为有界日志视口、过滤、暂停/跟随、旧快照和仅清空本地视图的控件；验证高速更新不抢走焦点或滚动位置，搜索/浏览不发业务请求，清空视图不会删除 daemon 历史或运行状态。
- [x] 6.3 重构 Activity 为 operation 列表/详情、状态筛选、重连、显式 Copy 和仅在可取消阶段可用的 Cancel；验证关闭详情不取消、重进可关联运行操作、完整失败信息有界可滚动、持久终态不被普通页面成功提示覆盖。
- [x] 6.4 重构 System，按 instance、core、service、network、settings 分组并使用统一表单/确认控件；验证 stop/restart/update/rollback 始终确认且默认 Cancel，模式切换按 immediate 策略执行，设置草稿只有 Save 提交并正确表达 saved/applied/pending restart。
- [x] 6.5 完成七页共用导航、每页焦点/视口记忆、全局横幅和上下文动作栏；验证 rail、top navigation、60×18 selector、数字键和 command search 到达相同页面/动作，跨页后返回仍定位原对象，modal 输入不穿透后台页面。
- [x] 6.6 为 Connections、Logs、Activity、System 添加组件帧、输入、假后台集成测试并同步页面文档；验证每页至少覆盖正常、空、loading、stale/error、disabled/blocked 状态，所有危险/保存行为与统一风险规则一致。

## 7. 扩展真实终端视觉与行为验收

- [x] 7.1 为七页各保留至少一张代表性完整帧，并为 Overview/Proxies/Profiles 保留三档与关键状态矩阵；验证 golden 更新只能通过显式命令、命令列出每个变化文件，普通 test 不重写基线，审阅 diff 能看到整张 cell frame。
- [x] 7.2 建立输入与风险矩阵测试，覆盖 Tab/Shift+Tab、方向键、j/k、Enter、Esc、1–7、`?`、`q`、Ctrl+K、禁用原因、modal trap、重复 invocation 和 retired keys；验证每个按键在给定 scope 只有一个所有者，禁用/浏览动作不提交请求。
- [x] 7.3 扩展真实 PTY 测试到 120×36、80×24、60×18、运行中 resize、基础 ANSI、`NO_COLOR`、宽字符以及正常退出/SIGINT/SIGTERM；验证无越界或 footer 挤压，并恢复备用屏、光标和 raw mode。
- [x] 7.4 运行视觉/PTY fixture 的隔离审计，主动让测试在生产 socket、真实配置路径、controller 导入或公网访问时失败；验证所有测试只使用临时目录和 loopback 假后台，且不会修改 profile/state/generation、服务状态、TUN 或本机代理。
- [x] 7.5 完成 `docs/UI-REDESIGN-REVIEW.md` 的七页验收映射、终端兼容范围和已批准核心预览引用，不覆盖原始人工结论；验证每条修改规格至少映射到一个自动测试或明确人工检查，PNG 被标注为审阅产物而非跨机器 CI oracle。

## 8. 最终集成与规格闭环

- [x] 8.1 在隔离环境运行 format、lint、typecheck、unit、component、integration、full-frame、PTY、build 和 package 测试；验证命令全部成功、没有访问真实 Mihomo/公网/生产状态，失败重跑不靠改写 golden 掩盖差异。
- [x] 8.2 审计最终依赖与实现边界：无 `@inkjs/ui` 运行时依赖、无第二套生产动作/焦点系统、无页面直连 controller、无周期测速或自动选节点、无长期双 UI；验证静态搜索、依赖清单和请求记录均满足，并将结果写入验收文档。
- [x] 8.3 逐项对照 `management-interface` 与 `proxy-diagnostics` delta specs，记录每个 requirement/scenario 的代码、测试和预览证据并运行严格 OpenSpec 校验；验证所有任务和规格均有证据、用户视觉批准仍可追溯，未获单独授权时不安装、不重启服务、不迁移真实实例。
