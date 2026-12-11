# management-interface Specification

## Purpose
围绕用户常用的测速、定时刷新、整套机场配置切换、覆写脚本和出口 IP 组织终端管理体验，让交互界面和脚本调用得到相同的状态与结果；同时保持离线管理、连接日志查看及任务重连的可用性。

## Requirements

### Requirement: Action-oriented overview
总览 SHALL 按状态与出口、节点测速/选择、订阅刷新与配额、整套配置切换的顺序组织信息；SHALL 展示后台与核心、当前配置、模式/TUN、当前节点与延迟、出口结果及时间、上下行速度、配额与到期、刷新状态和待处理问题；SHALL 将检测出口、进入节点、刷新当前配置和切换配置作为主要动作，将其他入口降为次要动作。

#### Scenario: Inspect daily state
- **WHEN** 用户打开正常运行实例的 TUI
- **THEN** 无需浏览配置键值列表即可识别正在使用的机场、核心和后台状态、最近刷新是否成功、配额是否已知以及出口信息是否过期

#### Scenario: Wide overview hierarchy
- **WHEN** 用户在 120×36 的终端打开总览
- **THEN** 品牌最多占一行，核心和后台状态、模式/TUN、当前节点和延迟、出口 IP 和国家或地区、上下行速度、订阅已用/总量/到期及异常同屏可见，四项主要动作可直接到达；不可得字段显示原因而不伪造数值

#### Scenario: Compact overview keeps primary work
- **WHEN** 用户在 80×24 或 60×18 的终端打开总览
- **THEN** 品牌缩短或隐藏，状态、出口、网速、节点、订阅和配置动作按优先级可达；未能同屏显示的字段可通过可见入口或滚动查看，不为装饰裁掉关键数据

### Requirement: Whole-profile workspace
配置页 SHALL 提供整套机场配置列表、订阅链接添加、切换、刷新、计划编辑及每配置覆写入口，区分已选、运行中、未启用和恢复待处理，不默认展示多机场聚合操作。添加订阅成功 SHALL 只保存新配置并提供明确的使用入口，SHALL NOT 自动切换当前配置；本次 TUI 添加流程限订阅链接。

#### Scenario: One airport for one purpose
- **WHEN** 用户在配置页选择另一个机场
- **THEN** 明确展示将启用的配置及其覆写，操作完成后总览与节点页同步到该配置

#### Scenario: Add a subscription without switching
- **WHEN** 用户输入订阅名称和链接并明确提交，后台校验及导入成功
- **THEN** 列表出现新配置并提供“使用此配置”入口，原运行配置和运行状态不变，界面不自动提交使用操作

#### Scenario: Subscription import fails
- **WHEN** 添加订阅时下载或校验失败
- **THEN** 界面保留可修正的输入并显示实际失败原因，旧配置保持原状，不把失败条目显示成可用配置

### Requirement: Node testing and explicit selection
节点页 SHALL 支持搜索、按延迟排序、定位当前选择、单节点及组测速。测速 SHALL 不自动切换节点；可手动选择的策略组 SHALL 与自动选择组区分，节点变更 SHALL 绑定当前配置版本。默认使用每行一个节点的紧凑列表，展示名称、当前使用标记、延迟和测速状态。

#### Scenario: Test then select
- **WHEN** 用户对节点测速后主动选择可手动选择组中的一个节点
- **THEN** 经后台核对配置身份后切换并读回结果，保存该配置的显式选择；失败保持原选择并提示原因

#### Scenario: Browse many nodes
- **WHEN** 用户在宽屏查看包含 10 至 50 个节点的策略组
- **THEN** 列表逐行呈现节点、当前使用标记、延迟和测速状态；更多字段可进入详情，焦点和当前使用节点有不同标识

### Requirement: Accessible override workflow
用户 SHALL 能从配置详情导入或选择脚本、查看绑定摘要、启停、预览和应用，不必手工编辑 TOML。编辑器草稿 SHALL 不被当作已保存绑定，脚本执行提示 SHALL 描述实际影响。

#### Scenario: Replace script from TUI
- **WHEN** 用户从配置详情选取新的本地脚本并应用
- **THEN** 后台导入、校验和协调应用，界面展示已生效或待处理的实际结果

### Requirement: Responsive workspace layout
界面 SHALL 在 120×36 基线使用左侧导航、内容区和上下文动作区，在 80×24 使用顶部紧凑导航，在 60×18 使用可打开的导航选择器和可滚动单栏。宽屏配置列表与详情 SHALL 可并排，节点 SHALL 默认使用紧凑行列表；紧凑和单栏布局 SHALL 保持行列表或列表/详情往返。缩放 SHALL 保留页面、焦点对象、视口和草稿；低于最小尺寸 SHALL 安全提示而不提交或重置状态。

#### Scenario: Wide workspace
- **WHEN** 用户在 120×36 终端查看配置或节点
- **THEN** 左侧导航保持可见，配置列表与详情可并排，节点默认逐行显示，主要动作及当前配置身份保持可见

#### Scenario: Compact workspace
- **WHEN** 用户在 80×24 终端浏览任一主页面
- **THEN** 导航收为单行顶部入口，页面优先保留主要内容和当前上下文动作，不因装饰区或换行 footer 挤出正文

#### Scenario: Narrow workspace
- **WHEN** 终端缩放到 60×18
- **THEN** 节点使用列表，配置列表和详情可往返，导航可按需打开，关键操作不依赖横向滚动或不可见按钮

#### Scenario: Resize during editing
- **WHEN** 用户编辑脚本绑定或刷新间隔时改变终端尺寸
- **THEN** 草稿、原焦点、视口和对象身份被保留，不提交修改、启动检测或切换机场

### Requirement: Consistent visual status semantics
界面 SHALL 使用统一的标题、正文、次要信息、焦点、成功、警告、错误和未知样式；状态 SHALL 同时有文字或可替代标记，不能只靠颜色区分。旧数据、未检测和待处理 SHALL 不显示为最新成功，且 SHALL 不要求专用图标字体。

#### Scenario: Stale egress sample
- **WHEN** 最近 IP 检测已过期或当前配置已经变化
- **THEN** 出口卡显示过期标记及检测时间，不沿用新鲜成功样式

#### Scenario: Terminal without enhanced colors or fonts
- **WHEN** 终端仅支持基础颜色或不支持装饰图标
- **THEN** 当前选择、未知、警告、错误和可用操作仍可通过文字及基础字符识别

### Requirement: Focus and active selection are distinct
界面 SHALL 分别标识键盘焦点、已选草稿与核心正在使用的配置/节点。移动、搜索、分页或查看详情 SHALL 不直接应用选择；排序和异步更新 SHALL 尽量按稳定对象身份保留焦点。

#### Scenario: Browse unselected proxy
- **WHEN** 用户将焦点移动到另一个节点但未执行选择动作
- **THEN** 原节点继续标为正在使用，新节点仅显示焦点，不发送切换请求

#### Scenario: Reorder after latency results
- **WHEN** 测速结果使排序位置发生变化
- **THEN** 焦点仍关联原对象，当前使用标记不变；对象消失时明确提示而不把原位置的新对象视为已选

### Requirement: Contextual actions and command search
每个可执行动作 SHALL 有可见、可聚焦的控件作为主入口；常用动作直接显示，其余可通过可聚焦的“更多”菜单到达。Enter SHALL 执行焦点动作，Esc SHALL 返回或取消，Tab/Shift+Tab SHALL 切换区域，方向键与 j/k SHALL 在当前区域移动。快捷键、更多菜单和全局命令搜索 SHALL 复用同一动作注册与状态，且仅作为不同入口。禁用控件 SHALL 保持可见并说明原因；浏览、搜索和聚焦 SHALL 不执行任务或触发网络。

#### Scenario: Search daily action
- **WHEN** 用户打开命令搜索并查找测速、刷新订阅、更换脚本或检测出口
- **THEN** 可找到当前上下文适用的同一动作入口，只有明确执行后才提交对应任务

#### Scenario: Unavailable action
- **WHEN** 核心停止导致节点测速不可用
- **THEN** 页面控件、动作栏、更多菜单和搜索结果一致显示不可用原因，配置与计划管理入口仍可进入

#### Scenario: Shortcut is unavailable in a terminal
- **WHEN** 终端拦截组合快捷键或用户不记得动作字母键
- **THEN** 用户仍能仅用可见导航、Tab、方向键、Enter 和 Esc 到达并执行同一动作

#### Scenario: Reach overflow actions without shortcuts
- **WHEN** 页面动作超过直接显示区域，用户用键盘聚焦并打开“更多”
- **THEN** 可查看并执行其余动作及其禁用原因，Esc 返回触发位置；按钮、快捷键和搜索执行同一动作且不重复提交

### Requirement: Modal focus and draft lifecycle
脚本选择、计划编辑、预览和确认弹层 SHALL 独占其输入焦点，明确草稿与已保存状态。关闭弹层 SHALL 返回触发位置并保留后台任务语义；按键 SHALL 不穿透到背景切页、选择节点或再次提交。

#### Scenario: Typing in profile dialog
- **WHEN** 用户在弹层输入含数字或字母的配置值并按 Tab/Enter
- **THEN** 按键仅作用于该弹层，背景页面不切换或执行快捷操作

#### Scenario: Dismiss script draft
- **WHEN** 用户在尚未应用脚本草稿时退出弹层
- **THEN** 按草稿丢弃规则返回原焦点，已保存绑定不变，关闭弹层不取消已接受的其他后台任务

### Requirement: Stable bounded list presentation
节点、配置、连接、日志与活动列表 SHALL 只渲染受限视口并提供滚动位置提示；过滤或结果刷新 SHALL 保持可判断的对象身份。长中文、组合字符和 emoji 名称 SHALL 不破坏列宽、选择标记或动作区。

#### Scenario: Large proxy catalog
- **WHEN** 当前配置有大量节点并连续滚动或过滤
- **THEN** 界面保持可操作，焦点项在视口内，渲染和观察缓冲不随全部数据无限增长

#### Scenario: Long multilingual node name
- **WHEN** 节点名包含长中文或多码点字符
- **THEN** 名称按终端显示宽度换行或截断，详情可查看完整值，不挤掉当前使用标记与主要动作

### Requirement: Consistent asynchronous page feedback
页面 SHALL 分别表达首次加载、空数据、执行中、成功、失败、离线、旧快照、待重启和恢复待处理。动作进度与结果 SHALL 优先显示在触发控件或所属卡片旁；跨页面阻塞状态 SHALL 使用持续可见的全局横幅；详情 SHALL 可滚动并可复制，完整历史 SHALL 进入 Activity。普通成功可短暂显示，失败 SHALL 保留到重试、恢复或用户关闭；重复触发 SHALL 关联原任务而不重提。

#### Scenario: Failed refresh retains visible content
- **WHEN** 页面已有快照但再次读取失败
- **THEN** 保留旧内容并在所属区域显示过期和错误摘要，不用空列表暗示没有节点或配置，并可打开完整详情

#### Scenario: Repeated action while waiting
- **WHEN** 用户在刷新或应用尚未返回时再次触发同一动作
- **THEN** 界面打开或关联原任务状态并说明正在处理，不发送重复的业务操作

#### Scenario: Global recovery state
- **WHEN** 实例进入 `recovery_required`、daemon 离线或存在必须处理的待重启状态
- **THEN** 所有页面持续显示可识别的全局横幅，相关动作解释其限制，关闭错误详情不把该状态标成已解决

### Requirement: Durable activity and reconnection
界面 SHALL 展示已接受操作的 ID、对象、进度、开始/结束时间与结果，并能重连查看。断线或请求超时 SHALL 显示结果待核对，不自动重放修改，也不把关闭弹窗等同于取消后台任务。

#### Scenario: Reopen after SSH loss
- **WHEN** 用户在刷新过程中失去 SSH 并重新进入工具
- **THEN** 可查看原操作当前状态或终态，不需要重复触发刷新来判断结果

### Requirement: Offline and degraded management
核心已停止、控制器不可达或实例恢复待处理时，TUI SHALL 保持可用的配置、计划、脚本、操作记录和诊断入口。不可执行动作 SHALL 说明原因，不自动启动核心或更改网络。

#### Scenario: Core stopped
- **WHEN** 核心停止但管理后台可达
- **THEN** 仍可管理未启用配置和刷新计划，总览明确显示核心停止，节点运行态不伪装为正常

### Requirement: Consistent scriptable CLI
托管 CLI SHALL 提供状态、配置、刷新计划、覆写、节点测试/选择、出口检测、诊断、操作查询及内核维护入口。结构化模式 SHALL 输出单个版本化 JSON 结果，具有稳定错误码和操作 ID，不混入动画或普通进度文本。CLI SHALL 只访问托管实例，并 SHALL NOT 回退到旧配置或数据库写路径。

#### Scenario: JSON refresh caller
- **WHEN** 脚本请求刷新并选择结构化输出
- **THEN** 得到可查询的操作 ID 和实际状态，等待模式下得到终态；传输不确定不被冒充为业务失败或成功

#### Scenario: No configured instance
- **WHEN** 脚本调用需要托管实例的命令但未选择实例
- **THEN** CLI 返回稳定的设置必需错误，不初始化旧配置、不创建数据库文件

### Requirement: Preserve monitoring and terminal behavior
现有连接查看/关闭、日志过滤及有限缓冲能力 SHALL 经共同后台继续提供。TUI SHALL 保留键盘导航、上下文帮助、终端缩放及退出恢复，并在窄终端下保持主要操作可达。

#### Scenario: Small terminal and exit
- **WHEN** 用户在 60×18 终端浏览配置、节点和操作记录后正常退出或收到终止信号
- **THEN** 内容可滚动且关键动作可达，光标、终端模式和备用屏幕被恢复

### Requirement: Fixed seven-page navigation
TUI SHALL 使用 `Overview → Proxies → Profiles → Connections → Logs → Activity → System` 的固定顺序。数字键 1–7 SHALL 与该顺序一致，因此 2 SHALL 打开 Proxies，3 SHALL 打开 Profiles。宽屏、紧凑和单栏模式 SHALL 使用同一页面身份与顺序，布局变化不得改变当前路由。

#### Scenario: Navigate by rail and number
- **WHEN** 用户从 Overview 聚焦左侧 rail 的 Proxies 或按数字键 2
- **THEN** 两种入口都打开同一个 Proxies 页面并保留各页面自己的焦点与视口

#### Scenario: Resize after page order change
- **WHEN** 用户在 Profiles 页面从宽屏缩放到单栏
- **THEN** 当前页面仍为 Profiles，导航选择器将它显示为第三项，页面不会退回 Overview 或打开 Proxies

### Requirement: Risk-tiered action submission
界面 SHALL 按影响分级提交动作：节点选择、模式切换、订阅刷新和出口检测 SHALL 直接执行并就地反馈；仅需 reload 的配置切换 SHALL 直接执行；涉及端口、TUN 或 restart 的配置切换 SHALL 先展示影响并确认；服务停止/重启、core 更新/回滚和删除 SHALL 始终确认且默认聚焦 Cancel。

#### Scenario: Select a node directly
- **WHEN** 用户在可手动选择的策略组中聚焦节点并按 Enter
- **THEN** 界面直接提交选择、显示原操作的进度与读回结果，不再弹出无额外信息的确认层

#### Scenario: Profile switch requires only reload
- **WHEN** 目标配置已验证且切换只需 reload
- **THEN** 用户执行 Use 后直接提交切换并获得结果，不显示重复确认

#### Scenario: Profile switch requires disruptive change
- **WHEN** 目标配置会改变端口或 TUN，或者必须 restart 才能生效
- **THEN** 界面在提交前列出具体影响并等待明确确认，Cancel 不修改保存或运行状态

#### Scenario: Destructive confirmation defaults safe
- **WHEN** 用户请求删除配置、停止或重启服务、更新或回滚 core
- **THEN** 确认层默认聚焦 Cancel，只有显式移动并确认后才提交操作

### Requirement: Explicit form submission
输入框、设置表单、计划和脚本绑定 SHALL 区分草稿、已保存与已生效状态。只有聚焦 Save 或使用等价的显式保存动作才 SHALL 提交；Esc 或 Cancel SHALL 不保存，关闭后 SHALL 恢复触发位置。表单中的普通字符、Enter、Tab 和 Esc SHALL 不穿透到页面导航或后台动作。

#### Scenario: Cancel edited settings
- **WHEN** 用户修改刷新间隔后按 Esc 或选择 Cancel
- **THEN** 已保存计划保持不变，重新打开表单可辨认未提交已被放弃，背景页面未执行任何快捷动作

#### Scenario: Save edited settings
- **WHEN** 用户修改设置并明确激活 Save
- **THEN** 界面提交一次保存操作，保持表单或详情中的进度可见，并在终态区分已保存、已应用或待重启

### Requirement: Portable default visual language
默认界面 SHALL 使用中文产品文案，必要技术术语可保留英文，并继承终端背景。品牌与分区 SHALL 使用蓝青语义，焦点 SHALL 使用青色，当前生效选择 SHALL 使用蓝色，成功/处理中或警告/失败 SHALL 分别使用绿/黄/红并带文字或普通字符标记；上传与下载 SHALL 使用稳定且不同的颜色。上述语义颜色 SHALL 实际作用于文本内容本身以及边框和焦点框；仅边框着色而不改变正文、数值与状态文字的前景颜色 SHALL 不算满足本需求。界面 SHALL 在基础 ANSI、无色和普通字体环境保留含义，不要求鼠标、Nerd Font 或 TrueColor。用于人工验收的渲染预览 SHALL 保留实际渲染的前景颜色，无色或仅灰度的预览 SHALL 不能作为满足本需求的证据；验收基线 SHALL 覆盖全部七个主页面。

#### Scenario: Desktop SSH with basic colors
- **WHEN** 用户通过仅支持基础 ANSI 色的桌面 SSH 终端打开 TUI
- **THEN** 品牌、焦点、当前选择、状态和上传/下载仍可区分，布局不依赖不可用的装饰字形

#### Scenario: No-color fallback
- **WHEN** `NO_COLOR` 生效或终端不提供颜色
- **THEN** 所有状态、焦点、当前选择和禁用原因仍可由中文标签、普通字符和位置识别，且不输出任何彩色前景序列

#### Scenario: Semantic roles reach text content
- **WHEN** 用户在支持颜色的终端查看任一主页面
- **THEN** 分区标题、焦点、当前生效选择、成功、警告、错误以及上传与下载的文字本身呈现各自的语义颜色，而不只是其所在的边框或焦点框着色

#### Scenario: Unapplied palette is a defect, not a style
- **WHEN** 界面声明了语义角色但某角色的前景颜色未出现在渲染帧的文本上
- **THEN** 该状态判定为配色未生效的缺陷，并因无法满足本需求而阻塞验收，不得以“刻意的单色设计”解释

#### Scenario: Review evidence preserves color
- **WHEN** 维护者生成人工验收预览
- **THEN** 预览产物保留每个文本片段实际渲染的前景颜色，使审核者能在产物上分辨语义角色；单色预览不得作为颜色相关的验收证据

#### Scenario: Acceptance covers every main page
- **WHEN** 视觉验收基线生成完成
- **THEN** 总览、节点、配置、连接、日志、活动、系统七页均在支持的尺寸档位上具有保留颜色的预览，且每页至少一个彩色帧包含语义颜色

#### Scenario: Chinese labels fit the terminal
- **WHEN** 界面展示中文标签以及含中文、组合字符或 emoji 的节点和配置名
- **THEN** 按终端单元格宽度排版、截断或滚动，焦点、当前值标记和主要动作保持可辨

### Requirement: Status display matches its source
界面 SHALL 只把数据源实际给出的值判定为已知。可用数据 SHALL NOT 被渲染为 `unknown`；仍在加载 SHALL NOT 被渲染为否定结论（`none`、`unknown`、`offline`）；数据源明确不提供某项 SHALL 显示为"不可得"并与"未知"区分。每个状态展示 SHALL 可追溯到唯一来源，切换影响计划 SHALL NOT 被当作运行状态来源。

#### Scenario: Available core state is shown as available
- **WHEN** daemon 的只读状态已返回核心状态与版本
- **THEN** Overview 与 System 显示该状态与版本，不出现 `unknown`

#### Scenario: First frame is not a false negative
- **WHEN** 用户刚启动 TUI，只读状态已到达而切换影响计划尚未返回
- **THEN** 核心状态、模式与当前配置显示真实值，或显示明确的加载中标记，不显示 `unknown` / `none`

#### Scenario: Unavailable value is distinct from unknown
- **WHEN** 数据源无法提供内核版本（控制器不可达或版本不可读）
- **THEN** 界面显示"不可得"并说明原因，与"未知"的展示不同

#### Scenario: Old daemon without the field
- **WHEN** TUI 连接的是不返回核心版本字段的旧 daemon
- **THEN** 界面显示"不可得"而不是 `unknown`，其余功能正常工作

### Requirement: Failure feedback states the real reason
动作反馈 SHALL 与判定结果一致：判定为失败或警告时 SHALL 展示该判定的具体原因（如未确认、状态名或错误码），SHALL NOT 复用成功文案；判定为成功时 SHALL NOT 使用失败措辞。已保存但尚未生效的结果 SHALL 归类为警告并说明需要完成的动作，而不是报告为失败。

#### Scenario: Non-applied switch is a warning with a next step
- **WHEN** 配置切换已保存但需要重启或启动内核才生效
- **THEN** 反馈显示警告语气、真实状态与"需要重启/启动内核"的下一步，不显示 `fail:` 前缀

#### Scenario: Unverified change reports why
- **WHEN** daemon 返回 `verified: false`、`state: failed` 或失败的 `outcome`
- **THEN** 反馈显示该原因，且不出现该动作的成功文案

#### Scenario: Confirmed change reads as success
- **WHEN** 动作被 daemon 确认生效
- **THEN** 反馈使用成功语气与该动作的成功文案，不出现失败或警告措辞

### Requirement: Page-specific observation cadence
总览处于活动状态时 SHALL 每 5 秒刷新本地运行状态与网速；连接页处于活动状态时 SHALL 每 60 秒刷新连接列表并提供手动刷新；日志跟随时 SHALL 每 5 秒读取新日志。离开页面 SHALL 停止该页面专用的周期读取。以上本地读取 SHALL NOT 触发周期公网出口检测。

#### Scenario: Overview refreshes while visible
- **WHEN** 用户停留总览 15 秒且后台可达
- **THEN** 首次读取后按 5 秒节奏更新本地状态和速度，不重复触发启动时的出口检测

#### Scenario: Connection refresh preserves identity
- **WHEN** 连接页 60 秒刷新完成且选中连接仍存在
- **THEN** 焦点保持在相同连接 ID，目标、规则和代理链按新快照更新；连接消失时明确提示，不对替代行自动执行关闭

#### Scenario: Read fails after a successful snapshot
- **WHEN** 定时或手动读取失败且存在上次成功快照
- **THEN** 界面保留旧内容、标明已过期和失败原因，不把旧速度或旧连接伪装成当前值

#### Scenario: Log follow and pause
- **WHEN** 日志处于跟随状态而用户向上查看历史
- **THEN** 跟随暂停并保持视口；用户可恢复跟随，恢复后每 5 秒更新

### Requirement: Operational page information priorities
连接页 SHALL 优先显示目标域名或 IP、命中规则和代理节点，并保留累计流量及详情；活动页 SHALL 默认按时间倒序显示保留范围内全部状态的任务并突出进行中和失败，历史分页 SHALL 可访问；系统页 SHALL 优先显示核心状态、代理模式、TUN 和端口。

#### Scenario: Inspect a connection
- **WHEN** 后台提供连接目标、规则和代理链
- **THEN** 用户在连接列表可识别目标、命中规则和使用的代理节点，并能进入详情查看完整链路及累计上下行流量

#### Scenario: Inspect activity
- **WHEN** 活动记录中同时有进行中、失败和成功任务
- **THEN** 默认按时间倒序显示全部任务，用文字及状态样式突出进行中与失败，详情提供真实结果或失败原因

#### Scenario: Activity history exceeds one page
- **WHEN** 已保留的任务记录超过单次查询上限
- **THEN** 界面明确提示还有历史并提供可见的分页入口，保持视口和缓冲有界，不把首批记录伪称为全部已保留历史

#### Scenario: Inspect system state
- **WHEN** 用户打开系统页
- **THEN** 核心状态、模式、TUN 和端口先于次要诊断、版本管理信息呈现；不可得字段明确标示

### Requirement: Single connection closure
用户 SHALL 能对聚焦的单条连接直接执行关闭并获得结果；关闭全部连接 SHALL 先确认，且确认默认聚焦取消。

#### Scenario: Close the selected connection
- **WHEN** 用户明确执行关闭聚焦连接
- **THEN** 只提交该连接的关闭操作并显示成功或失败，不先显示确认弹层

#### Scenario: Confirm close all
- **WHEN** 用户执行关闭全部连接
- **THEN** 界面显示影响并打开默认聚焦取消的确认层，未经明确确认不提交关闭

### Requirement: Staged visual review of actual terminal components
生产将复用的总览、节点、配置组件 SHALL 先以固定隔离数据在 120×36、80×24 和 60×18 生成保留颜色的真实终端预览。用户明确批准这些预览后，SHALL 才接入生产数据并扩展其余四页。既有视觉基线 SHALL NOT 未经用户明确批准重写。

#### Scenario: Review before integration
- **WHEN** 三个页面的九个预览已生成但用户尚未明确批准
- **THEN** 可供用户查看真实渲染和代表状态，生产数据接线、其余四页扩展及视觉基线更新保持未完成

#### Scenario: Review after changes
- **WHEN** 用户对预览提出修改
- **THEN** 重新生成受影响的隔离预览并等待明确批准，不把先前版本的批准视为对新版本的批准

### Requirement: Single managed entry path
发布版 SHALL 只使用受管理的 CLI/TUI 与 daemon。没有实例时的首次运行 SHALL 进入设置向导；设置完成后，直接运行 `clashtui` SHALL 打开该实例 TUI。任何旧直写命令 SHALL 明确拒绝且不初始化旧配置。

#### Scenario: First launch without an instance
- **WHEN** 用户在新机器上直接运行 `clashtui` 且尚无托管实例
- **THEN** 进入环境检测与首次设置向导，不创建旧版配置目录或数据库

#### Scenario: Open the configured instance
- **WHEN** 已完成设置的用户直接运行 `clashtui`
- **THEN** 打开默认托管实例的 TUI，不要求手动指定旧版配置路径

#### Scenario: Invoke a retired direct-write command
- **WHEN** 用户运行一个已退役的旧直写 CLI/TUI 命令
- **THEN** CLI 显示该命令已移除及其新版等效入口，不读取或修改旧数据
