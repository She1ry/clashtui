# Spec Delta

## ADDED Requirements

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
