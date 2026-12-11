# Spec Delta

## MODIFIED Requirements

### Requirement: Action-oriented overview
总览 SHALL 按“状态与出口、节点测速/选择、订阅刷新与配额、整套配置切换”的顺序组织信息；SHALL 显示后台与核心、当前配置、模式/TUN、出口结果及时间、流量与配额、刷新状态和待处理问题；SHALL 将检测出口、进入节点、刷新当前配置和切换配置作为主要动作，将其他入口降为次要动作。

#### Scenario: Inspect daily state
- **WHEN** 用户打开正常运行实例的 TUI
- **THEN** 无需浏览配置键值列表即可识别正在使用的机场、核心和后台状态、最近刷新是否成功、配额是否已知以及出口信息是否过期

#### Scenario: Wide overview hierarchy
- **WHEN** 用户在 120×36 的终端打开 Overview
- **THEN** 可见 ClashTui 品牌区、实时状态条和分组卡片，四项优先任务均可直接到达，次要信息不与阻塞问题争夺同一视觉层级

#### Scenario: Compact overview keeps primary work
- **WHEN** 用户在 80×24 或 60×18 的终端打开 Overview
- **THEN** 品牌区缩短或隐藏，状态、出口、节点、订阅和配置动作仍按优先级可达，不为保留装饰而裁掉关键数据

### Requirement: Responsive workspace layout
界面 SHALL 在 120×36 基线使用左侧导航、内容区和上下文动作区，在 80×24 使用顶部紧凑导航，在 60×18 使用可打开的导航选择器和可滚动单栏。宽屏配置列表与详情 SHALL 可并排，节点 SHALL 可使用多列卡片；紧凑和单栏布局 SHALL 转为行列表或列表/详情往返。缩放 SHALL 保留页面、焦点对象、视口和草稿；低于最小尺寸 SHALL 安全提示而不提交或重置状态。

#### Scenario: Wide workspace
- **WHEN** 用户在 120×36 终端查看配置或节点
- **THEN** 左侧 rail 保持可见，配置列表与详情可并排，节点可用多列卡片，主要动作及当前配置身份保持可见

#### Scenario: Compact workspace
- **WHEN** 用户在 80×24 终端浏览任一主页面
- **THEN** 导航收为单行顶部入口，页面优先保留主要内容和当前上下文动作，不因装饰区或换行 footer 挤出正文

#### Scenario: Narrow workspace
- **WHEN** 终端缩放到 60×18
- **THEN** 节点转为列表，配置列表和详情可往返，导航可按需打开，关键操作不依赖横向滚动或不可见按钮

#### Scenario: Resize during editing
- **WHEN** 用户编辑脚本绑定或刷新间隔时改变终端尺寸
- **THEN** 草稿、原焦点、视口和对象身份被保留，不提交修改、启动检测或切换机场

### Requirement: Contextual actions and command search
每个可执行动作 SHALL 有可见、可聚焦的控件作为主入口；Enter SHALL 执行焦点动作，Esc SHALL 返回或取消，Tab/Shift+Tab SHALL 切换区域，方向键与 j/k SHALL 在当前区域移动。快捷键和全局命令搜索 SHALL 复用同一动作注册与状态，且仅作为加速入口。禁用控件 SHALL 保持可见并说明原因；浏览、搜索和聚焦 SHALL 不执行任务或触发网络。

#### Scenario: Search daily action
- **WHEN** 用户打开命令搜索并查找测速、刷新订阅、更换脚本或检测出口
- **THEN** 可找到当前上下文适用的同一动作入口，只有明确执行后才提交对应任务

#### Scenario: Unavailable action
- **WHEN** 核心停止导致节点测速不可用
- **THEN** 页面控件、动作栏和搜索结果一致显示不可用原因，配置与计划管理入口仍可进入

#### Scenario: Shortcut is unavailable in a terminal
- **WHEN** 终端拦截组合快捷键或用户不记得动作字母键
- **THEN** 用户仍能仅用可见导航、Tab、方向键、Enter 和 Esc 到达并执行同一动作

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

## ADDED Requirements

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
默认界面 SHALL 使用英文产品文案并继承终端背景。品牌与分区 SHALL 使用蓝紫语义，焦点 SHALL 使用青色，当前生效选择 SHALL 使用蓝色，成功/处理中或警告/失败 SHALL 分别使用绿/黄/红并带文字或普通字符标记；上传与下载 SHALL 使用稳定且不同的颜色。界面 SHALL 在基础 ANSI、无色和普通字体环境保留含义，不要求鼠标、Nerd Font 或 TrueColor。

#### Scenario: Desktop SSH with basic colors
- **WHEN** 用户通过仅支持基础 ANSI 色的桌面 SSH 终端打开 TUI
- **THEN** 品牌、焦点、当前选择、状态和上传/下载仍可区分，布局不依赖不可用的装饰字形

#### Scenario: No-color fallback
- **WHEN** `NO_COLOR` 生效或终端不提供颜色
- **THEN** 所有状态、焦点、当前选择和禁用原因仍可由英文标签、普通字符和位置识别
