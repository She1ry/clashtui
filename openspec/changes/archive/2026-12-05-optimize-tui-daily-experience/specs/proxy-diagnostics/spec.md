# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
