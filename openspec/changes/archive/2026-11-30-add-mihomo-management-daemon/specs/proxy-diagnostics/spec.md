# Spec Delta

## Purpose

为用户常用的节点测速、出口 IP 查看和故障检查提供可比较、可追溯的结果，区分控制器存活、代理可用和实际目标出口；检测失败、缓存过期及配置切换都能被清楚表达，避免错误状态触发自动切换或网络修改。

## ADDED Requirements

### Requirement: Explicit latency tests
系统 SHALL 支持对当前配置的单节点、当前组或明确选择的节点集合执行延迟测试，展示测试目标、超时、进度及成功/超时/失败数量；延迟 SHALL 用毫秒表示，不标为带宽或下载速度。

#### Scenario: Test a group
- **WHEN** 用户对当前策略组发起测速
- **THEN** 展示各节点延迟和未成功原因，允许按结果排序，测速本身不切换节点

### Requirement: Bounded and cancellable test work
手动延迟测试 SHALL 使用有界并发和总时限，允许显式取消。已被后台接受的测试 SHALL 可在界面关闭后完成并查询结果；取消 SHALL 不改变配置或节点选择。

#### Scenario: Cancel batch test
- **WHEN** 用户在批量测速过程中取消
- **THEN** 不再启动剩余请求，终止可取消的在途请求，保留已完成结果与取消状态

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
出口 IP 检测 SHALL 经当前托管实例的实际 HTTP/mixed 代理入口发送请求，校验返回值并展示来源、目标、时间和配置身份。检测失败 SHALL 不回退直连后将直连结果标成代理出口。

#### Scenario: Working controller but broken proxy
- **WHEN** 控制器可达，而经代理的出口探测失败
- **THEN** 分别显示控制器正常和出口检测失败，旧 IP 如被保留必须标注过期

#### Scenario: Rule-dependent egress
- **WHEN** Rule 模式对不同检测目标选择不同出口
- **THEN** 每个结果归属于实际目标和检测路径，不声称某一个结果代表所有网站的固定出口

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
公网检测 SHALL 有请求大小、时间、重试和缓存限制；连续请求 SHALL 可复用仍有效的同一配置结果，并明确标注缓存。无观察者且无手动任务时 SHALL 不持续探测公网或测速。

#### Scenario: No open interface
- **WHEN** 用户关闭所有界面且没有已接受的检测任务
- **THEN** 后台不继续刷新出口 IP 或执行节点测速

#### Scenario: Providers disagree
- **WHEN** 两个出口检测来源返回不同有效 IP
- **THEN** 保留各来源的结果并显示不一致，不凭节点名称或国家标签猜测哪一个一定正确
