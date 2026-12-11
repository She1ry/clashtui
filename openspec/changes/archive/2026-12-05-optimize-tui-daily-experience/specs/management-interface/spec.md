# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
