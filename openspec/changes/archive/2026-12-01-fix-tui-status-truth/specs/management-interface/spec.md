# Spec Delta

## ADDED Requirements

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
