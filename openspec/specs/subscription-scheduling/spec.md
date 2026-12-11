# subscription-scheduling Specification

## Purpose
使每套机场配置具有独立、可查看和可修改的订阅刷新计划，由管理后台持续执行并保存结果；在网络失败、客户端退出、后台重启和用户同时修改配置时，保持有界重试和一致的配置发布行为。

## Requirements

### Requirement: Per-profile refresh policy
每个远程配置 SHALL 可独立开启、关闭和设置刷新间隔，并展示最后成功时间与下次到期时间。新导入的远程配置 SHALL 默认每六小时刷新，可在保存前修改或关闭；本地文件导入 SHALL 默认不自动刷新。

#### Scenario: Independent intervals
- **WHEN** 用户为机场一设置六小时刷新、机场二设置一天刷新
- **THEN** 后台分别维护计划，关闭机场二的计划不影响机场一

### Requirement: Refresh policy is synchronized with user YAML
每个远程 profile 的计划启用状态和刷新间隔 SHALL 以用户 YAML 为配置来源；后台保留最后尝试、最后成功、下次到期和退避等运行时状态。CLI/TUI 修改 SHALL 写回 YAML，外部有效编辑 SHALL 更新后台计划而不隐式发起下载。

#### Scenario: TUI changes an interval
- **WHEN** 用户在 TUI 修改远程 profile 的计划启用状态或间隔并保存
- **THEN** 相同 profile 的 YAML 字段被原子更新，后台计划使用新值继续计算

#### Scenario: YAML changes an interval
- **WHEN** 管理后台观察到 YAML 中一个有效计划间隔发生变化
- **THEN** TUI 显示新间隔，后台更新后续到期安排，但不因此立即下载订阅

#### Scenario: Invalid interval
- **WHEN** YAML 中计划间隔超出系统支持范围或类型不符
- **THEN** 系统报告 profile 与字段错误，保持上一份有效计划和当前运行配置

### Requirement: Refresh through the common transaction
定时与手动刷新 SHALL 使用相同的下载、校验和发布规则。刷新当前配置 SHALL 成功后应用普通可重载变更；刷新未启用配置 SHALL 只更新该配置缓存。核心停止时 SHALL 不自动启动核心。

#### Scenario: Scheduled inactive refresh
- **WHEN** 机场一正在使用，而机场二的刷新计划到期
- **THEN** 仅刷新机场二，不切换机场、不重载机场一，也不执行机场一的脚本

#### Scenario: Scheduled refresh while core is stopped
- **WHEN** 当前选择配置的计划到期，但用户已停止 Mihomo
- **THEN** 更新并校验缓存，显示等待下次启动，不启动服务

### Requirement: Persisted due time and bounded catch-up
后台 SHALL 持久保存计划及成功时间，重启后重新计算到期状态。错过多个周期 SHALL 合并为一次刷新；系统时间变化 SHALL 不造成密集补跑。关闭界面 SHALL 不停止调度。

#### Scenario: Restart after a day offline
- **WHEN** 六小时周期的配置在后台停止一天后重新启动
- **THEN** 至多补跑一次该配置刷新，然后根据实际完成时间安排下次计划

### Requirement: Explicit download routing
每配置 SHALL 支持 direct、proxy、auto 下载策略，且不隐式继承进程的代理环境变量。auto SHALL 仅在代理传输失败或超时等网络问题后回退直连，不对 HTTP 拒绝、无效配置或脚本失败回退。

#### Scenario: Proxy timeout
- **WHEN** auto 模式的代理下载发生网络超时
- **THEN** 在任务总时限内尝试直连并记录使用的路径，不修改持久下载策略

#### Scenario: Invalid subscription document
- **WHEN** 代理已返回成功响应，但正文无法通过配置校验
- **THEN** 报告校验失败，不再通过直连重复下载以掩盖内容错误

### Requirement: Retry without losing working configuration
刷新失败 SHALL 保留已知可用配置、个人设置和必要缓存，记录原因并有界退避；失败 SHALL 不被显示为零节点、空订阅或刷新成功。禁用计划 SHALL 终止未开始的自动重试。

#### Scenario: Upstream outage
- **WHEN** 当前机场连续返回网络错误
- **THEN** 当前代理继续使用原配置，界面显示最近失败、最后成功和下次重试时间，不循环立即重试

### Requirement: Coalesced refresh and stale-result rejection
同一配置的并发自动与手动刷新 SHALL 合并或明确排队；旧源、旧计划或已删除配置的迟到结果 SHALL 不覆盖新状态。准备结果与执行提交之间 SHALL 重新核对配置身份和版本。

#### Scenario: Manual refresh while scheduled fetch runs
- **WHEN** 同一配置的自动刷新正在执行，用户又手动刷新
- **THEN** 关联现有操作或明确返回已排队，不同时发布两个版本

#### Scenario: Source changed during download
- **WHEN** 旧 URL 的下载尚未结束，用户已保存新的订阅 URL
- **THEN** 旧结果被丢弃或标记过期，不覆盖新源对应的缓存、错误或计划

### Requirement: No automatic disruptive maintenance
订阅计划 SHALL 不升级内核、不自动更换脚本、不切换机场，不自动执行需要重启的配置变更。需要重启的候选 SHALL 保存为待处理并展示原因，保持正在使用的版本。

#### Scenario: Refresh requires core restart
- **WHEN** 定时刷新产生无法仅靠重载生效的候选
- **THEN** 显示待重启，不自动重启 Mihomo，也不把候选标成已生效

### Requirement: Distinct native-provider and profile schedules
系统 SHALL 区分完整订阅刷新和 Mihomo 原生 provider 刷新，保留原生 interval 的含义，不为相同运行资源无条件重复建立两套下载计划。用户 SHALL 能看到各自作用范围。

#### Scenario: Profile contains native provider interval
- **WHEN** 完整配置含有自带定时更新的 URL provider
- **THEN** 其原生更新继续由 Mihomo 管理，后台完整订阅计划不改写该 interval 或并发覆盖其运行缓存

### Requirement: Observable schedule outcomes
每次自动刷新 SHALL 有操作 ID 和独立的获取、校验、应用结果。下载成功但未应用 SHALL 明确显示原因；敏感源地址 SHALL 不进入普通结果或日志。

#### Scenario: Valid fetch waiting for restart
- **WHEN** 新源获取和校验成功，但有效配置等待用户重启确认
- **THEN** 展示获取成功与应用待处理两个状态，不显示为运行中配置已更新
