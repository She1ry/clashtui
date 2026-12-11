# Spec Delta

## Purpose

围绕用户常用的测速、定时刷新、整套机场配置切换、覆写脚本和出口 IP 组织终端管理体验，让交互界面和脚本调用得到相同的状态与结果；同时保持离线管理、连接日志查看及任务重连的可用性。

## ADDED Requirements

### Requirement: Action-oriented overview
总览 SHALL 显示后台与核心状态、当前配置、模式/TUN、最近出口检测及其时间、订阅刷新状态和待处理问题，并提供进入测速、刷新、切换配置和覆写管理的直接入口。

#### Scenario: Inspect daily state
- **WHEN** 用户打开正常运行实例的 TUI
- **THEN** 无需浏览配置键值列表即可识别正在使用的机场、最近刷新是否成功，以及出口信息是否过期

### Requirement: Whole-profile workspace
配置页 SHALL 提供整套机场配置列表、切换、刷新、计划编辑及每配置覆写入口，区分已选、运行中、未启用和恢复待处理，不默认展示多机场聚合操作。

#### Scenario: One airport for one purpose
- **WHEN** 用户在配置页选择另一个机场
- **THEN** 明确展示将启用的配置及其覆写，操作完成后总览与节点页同步到该配置

### Requirement: Node testing and explicit selection
节点页 SHALL 支持搜索、按延迟排序、定位当前选择、单节点及组测速。测速 SHALL 不自动切换节点；可手动选择的策略组 SHALL 与自动选择组区分，节点变更 SHALL 绑定当前配置版本。

#### Scenario: Test then select
- **WHEN** 用户对节点测速后主动选择可手动选择组中的一个节点
- **THEN** 经后台核对配置身份后切换并读回结果，保存该配置的显式选择；失败保持原选择并提示原因

### Requirement: Accessible override workflow
用户 SHALL 能从配置详情导入或选择脚本、查看绑定摘要、启停、预览和应用，不必手工编辑 TOML。编辑器草稿 SHALL 不被当作已保存绑定，脚本执行提示 SHALL 描述实际影响。

#### Scenario: Replace script from TUI
- **WHEN** 用户从配置详情选取新的本地脚本并应用
- **THEN** 后台导入、校验和协调应用，界面展示已生效或待处理的实际结果

### Requirement: Responsive workspace layout
界面 SHALL 在宽屏提供导航、内容与上下文动作区，在 80×24 保留主要内容，在 60×18 使用可滚动单栏和可收起导航。缩放 SHALL 保留当前页面、焦点对象与编辑草稿；低于最小尺寸 SHALL 安全提示调整尺寸而不重置状态。

#### Scenario: Wide workspace
- **WHEN** 用户在至少 120 列的终端查看配置或节点
- **THEN** 配置列表与详情可并排，节点可用多列卡片，主要动作及当前配置身份保持可见

#### Scenario: Narrow workspace
- **WHEN** 终端缩放到 60×18
- **THEN** 节点转为列表，配置列表和详情可往返，关键操作不依赖横向滚动或不可见按钮

#### Scenario: Resize during editing
- **WHEN** 用户编辑脚本绑定或刷新间隔时改变终端尺寸
- **THEN** 草稿、原焦点和对象身份被保留，不提交修改或切换机场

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
主视图 SHALL 提供随页面变化的底部快捷动作与上下文帮助，并支持全局命令搜索直达常用操作。搜索、按钮和快捷键 SHALL 使用同一操作入口，禁用动作 SHALL 说明原因，浏览命令 SHALL 不执行操作或触发网络检测。

#### Scenario: Search daily action
- **WHEN** 用户打开命令搜索并查找测速、刷新订阅、更换脚本或检测出口
- **THEN** 可找到当前上下文适用的入口，只有明确执行后才提交对应任务

#### Scenario: Unavailable action
- **WHEN** 核心停止导致节点测速不可用
- **THEN** 动作栏或搜索结果显示不可用原因，配置与计划管理入口仍可进入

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
页面 SHALL 分别表达首次加载、空数据、执行中、成功、失败、离线和保留旧数据等状态。耗时操作 SHALL 有阶段、已用时间或可查询结果；同一动作在等待时 SHALL 不因重复确认而产生重复任务。

#### Scenario: Failed refresh retains visible content
- **WHEN** 页面已有快照但再次读取失败
- **THEN** 保留旧内容并显示过期和错误提示，不用空列表暗示没有节点或配置

#### Scenario: Repeated action while waiting
- **WHEN** 用户在刷新或应用尚未返回时再次触发同一动作
- **THEN** 界面关联原任务或说明正在处理，不发送重复的业务操作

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
CLI SHALL 提供状态、配置、刷新计划、覆写、节点测试/选择、出口检测、诊断、操作查询及内核维护入口。结构化模式 SHALL 输出单个版本化 JSON 结果，具有稳定错误码和操作 ID，不混入动画或普通进度文本。

#### Scenario: JSON refresh caller
- **WHEN** 脚本请求刷新并选择结构化输出
- **THEN** 得到可查询的操作 ID 和实际状态，等待模式下得到终态；传输不确定不被冒充为业务失败或成功

### Requirement: Preserve monitoring and terminal behavior
现有连接查看/关闭、日志过滤及有限缓冲能力 SHALL 经共同后台继续提供。TUI SHALL 保留键盘导航、上下文帮助、终端缩放及退出恢复，并在窄终端下保持主要操作可达。

#### Scenario: Small terminal and exit
- **WHEN** 用户在 60×18 终端浏览配置、节点和操作记录后正常退出或收到终止信号
- **THEN** 内容可滚动且关键动作可达，光标、终端模式和备用屏幕被恢复

### Requirement: Compatibility entry points forward to shared operations
保留的 `mihomo-cli` 兼容入口 SHALL 仅转发到 TypeScript CLI。状态、诊断、测速、机场切换和覆写操作 SHALL 不再使用另一套 Shell 解析、直接写盘或控制器写入逻辑。

#### Scenario: Legacy speed command
- **WHEN** 用户使用保留的 `mihomo-cli speed` 入口
- **THEN** 转发至共同延迟测试用例并说明其单位是毫秒，不在 Shell 内重复实现 HTTP 与节点处理
