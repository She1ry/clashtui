# proxy-diagnostics Specification

## Purpose
为用户常用的节点测速、出口 IP 查看和故障检查提供可比较、可追溯的结果，区分控制器存活、代理可用和实际目标出口；检测失败、缓存过期及配置切换都能被清楚表达，避免错误状态触发自动切换或网络修改。

## Requirements

### Requirement: Explicit latency tests
系统 SHALL 支持对当前配置的单节点、当前组或明确选择的节点集合执行延迟测试，展示测试目标、超时、进度及成功/超时/失败数量；延迟 SHALL 用毫秒表示，不标为带宽或下载速度。

#### Scenario: Test a group
- **WHEN** 用户对当前策略组发起测速
- **THEN** 展示各节点延迟和未成功原因，允许按结果排序，测速本身不切换节点

### Requirement: Bounded and cancellable test work
手动以及进入页面触发的延迟测试 SHALL 使用共同的有界并发、队列和总时限。手动任务 SHALL 允许显式取消；离开 Proxies SHALL 阻止尚未提交的页面自动轮次。已经被控制器接受或在途的组测速 SHALL 可在界面关闭后收敛并查询结果；任何取消 SHALL 保留已完成结果，且不得改变配置或节点选择。

#### Scenario: Cancel batch test
- **WHEN** 用户在批量测速过程中取消
- **THEN** 不再启动剩余请求，终止可取消的在途请求，保留已完成结果与取消状态

#### Scenario: Leave during automatic round
- **WHEN** 用户在页面自动测速尚未提交或已经被控制器接受时离开 Proxies
- **THEN** 尚未提交的轮次不再启动，已接受的组请求按原操作收敛，结果仍归属于发起时的配置版本且不会切换节点

### Requirement: Source-aware node identity
测速与选择 SHALL 区分全局节点、provider 节点和分组，重名歧义 SHALL 被明确表达，不把不同来源的节点无条件视为同一个节点。

#### Scenario: Duplicate node names
- **WHEN** 两个 provider 内有同名节点且无法确定请求测的是哪一个
- **THEN** 展示来源或不支持该次精确测试的原因，不把一个来源的延迟作为另一个来源的已验证结果

### Requirement: Failed samples and stale results are distinct
超时、失败和未测试 SHALL 不被当作零毫秒或正常样本。结果 SHALL 带配置 ID、配置版本、测试目标及时间；切换机场或节点后旧结果 SHALL 不能冒充当前检测结果。

#### Scenario: Switch profile during test
- **WHEN** 机场一的测速在切换机场二后才返回
- **THEN** 结果归档到机场一，机场二不显示为刚完成相同测速

### Requirement: Probe actual proxy egress
出口 IP 检测 SHALL 经当前托管实例的实际 HTTP/mixed 代理入口发送请求，校验返回值并展示来源、目标、时间和配置身份。检测失败 SHALL 不回退直连后将直连结果标成代理出口。国家或地区 SHALL 来自能关联该实测 IP 的数据源，并标明来源及定位为近似值；不可得或无法关联时 SHALL 显示不可得及原因，不依据节点名推断。

#### Scenario: Working controller but broken proxy
- **WHEN** 控制器可达，而经代理的出口探测失败
- **THEN** 分别显示控制器正常和出口检测失败，旧 IP 如被保留必须标注过期

#### Scenario: Rule-dependent egress
- **WHEN** Rule 模式对不同检测目标选择不同出口
- **THEN** 每个结果归属于实际目标和检测路径，不声称某一个结果代表所有网站的固定出口

#### Scenario: Country or region is not reported
- **WHEN** 出口 IP 已验证，但数据源不提供或无法关联国家或地区
- **THEN** 显示实测 IP 与地区不可得的原因，不从节点名称猜测地区，也不将 IP 检测成功伪装为地区查询成功

#### Scenario: Source results disagree
- **WHEN** 出口检测来源返回不同的有效 IP
- **THEN** 保留各来源和目标的结果并显示不一致，不将某个 IP 的地区归给另一个 IP 或宣称唯一出口

### Requirement: Honest direct comparison
用户显式请求直连对照时，检测 SHALL 绕过代理环境变量并区分该对照与代理检测。存在 TUN 或其他透明路由时 SHALL 说明该对照仍可能受系统路由影响，不宣称已证明物理直连。

#### Scenario: TUN enabled during comparison
- **WHEN** TUN 已开启且用户请求代理与直连对照
- **THEN** 分别展示测量方式，并标明未使用显式代理的请求仍可能经过 TUN

### Requirement: Read-only default diagnosis
默认诊断 SHALL 检查后台、核心服务、实例关联、配置状态、上次操作和恢复状态，不修改配置、不运行脚本、不重启服务、不访问公网。网络检测 SHALL 单独由用户触发。

#### Scenario: Diagnose configuration mismatch
- **WHEN** 已保存设置和可核对的运行态字段不一致
- **THEN** 报告不一致及证据范围，不自动修复或用少量匹配字段证明全量一致

### Requirement: Bounded probes and freshness
公网检测 SHALL 有请求大小、时间、重试和缓存限制；连续请求 SHALL 可复用仍有效的同一配置结果并明确标注缓存，但 TUI 每次启动要求的检测 SHALL 强制获取新结果。无观察者且无已接受检测任务时 SHALL 不继续探测公网或测速；页面自动组测速 SHALL 受每次访问一次的边界约束，不演变为后台周期任务。

#### Scenario: No open interface
- **WHEN** 用户关闭所有界面且没有已接受的检测任务
- **THEN** 后台不继续刷新出口 IP 或执行节点测速

#### Scenario: Providers disagree
- **WHEN** 两个出口检测来源返回不同有效 IP
- **THEN** 保留各来源的结果并显示不一致，不凭节点名称或国家标签猜测哪一个一定正确

#### Scenario: Rapid TUI restart bypasses cache
- **WHEN** 用户在缓存仍有效期间关闭并重新启动 TUI，且后台及代理均可用
- **THEN** 新会话为出口检测实际向外部数据源发起一次新的有界检测，不把缓存作为本次新检测结果

### Requirement: Page-entry current-group latency round
每次进入 Proxies 页面时，TUI SHALL 对进入时选中的当前组启动至多一轮自动延迟测试。该轮 SHALL 使用 Mihomo 的正确组测速语义并绑定发起时的配置 ID、generation 和策略组；页面 SHALL 优先在可见卡片或行中更新结果并缓存同组其余结果。停留页面或普通重渲染 SHALL 不周期重复，进入后切换组 SHALL 不隐式启动另一轮。手动测试当前组或重新测试 SHALL 保持独立可用，任何自动结果 SHALL 不触发节点选择。

#### Scenario: Enter Proxies with a selected group
- **WHEN** 用户进入 Proxies 且当前选择的策略组包含可测试节点
- **THEN** 系统为当前组启动一轮有界组测速，可见卡片或行就地显示测试中和终态，同组其余结果可在滚动进入视口时直接展示

#### Scenario: Stay on Proxies
- **WHEN** 页面自动轮次已经完成且用户继续停留在 Proxies
- **THEN** 系统保留带时间和配置版本的结果，不按定时器再次测速，也不因普通重新渲染启动新任务

#### Scenario: Change group after entry
- **WHEN** 用户在页面自动轮次开始后切换到另一个策略组
- **THEN** 新组显示已有缓存或未测试状态，不因浏览动作自动发起第二轮；用户仍可明确执行 Test current group

#### Scenario: Re-enter Proxies
- **WHEN** 用户离开后再次进入 Proxies
- **THEN** 新访问可为当时选中的当前组启动新一轮，旧结果在新结果到达前仍带原时间与新鲜度状态，且不会被当作节点选择指令

#### Scenario: Active profile changes during automatic round
- **WHEN** 页面自动测速执行期间活动配置发生变化
- **THEN** 迟到结果只归档到原配置和 generation，新配置不显示为刚完成相同测速，并停止为旧配置启动尚未开始的页面队列

### Requirement: One fresh proxy egress check on TUI startup
每次 TUI 启动且代理与后台支持该能力时，界面 SHALL 异步发起至多一次强制新鲜的代理出口检测；普通重渲染、页面切换和状态轮询 SHALL NOT 隐式再次发起。该检测 SHALL NOT 更改节点、配置或核心运行状态，默认诊断及普通只读状态查询仍不访问公网。

#### Scenario: Launch with an available proxy
- **WHEN** 用户启动 TUI 且能力协商及代理入口可用
- **THEN** 界面不等待公网检测即可响应，在后台发起一轮新检测，展示目标、来源、实际检测时间及所得 IP 和可用地区

#### Scenario: No usable proxy or old daemon
- **WHEN** 启动时代理不可用或后台不支持保证新鲜检测的能力
- **THEN** 界面显示未检测及实际原因或升级指引，其他可用页面仍可使用，不回退直连或将缓存称为本次检测

#### Scenario: Navigation does not trigger another check
- **WHEN** 用户在同一 TUI 会话中切换页面、重渲染或停留在总览
- **THEN** 不因这些动作自动开始另一轮出口检测，用户仍可显式发起新的检测

#### Scenario: Profile changes during startup check
- **WHEN** 启动检测在进行中，而活动配置或 generation 已变化
- **THEN** 迟到结果保留原检测身份并标明过期，不被显示为新配置刚测得的结果，也不自动重试或切换节点
