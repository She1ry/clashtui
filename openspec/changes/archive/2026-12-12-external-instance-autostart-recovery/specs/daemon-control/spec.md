# Spec Delta

## ADDED Requirements

### Requirement: Interactive TUI ensures external services
用户明确打开 external 实例的交互式 TUI 时，客户端 SHALL 确保实例的管理后台与 Mihomo 已启动并可用；只读命令 SHALL NOT 因状态查询而启动服务。

#### Scenario: TUI opens an inactive external instance
- **WHEN** 用户明确运行 `clashtui` 打开已设置的 external 实例，且该实例服务未运行
- **THEN** 客户端启动该实例的受管外部启动器，等待管理后台与 Mihomo 就绪后再打开 TUI

#### Scenario: TUI finds an orphan manager and stopped core
- **WHEN** 用户打开 external 实例时管理后台仍在线但 Mihomo 已停止，且启动器不再运行
- **THEN** 客户端通过受管启动器恢复成对服务，验证进程归属后关闭孤立管理后台并启动管理后台与 Mihomo

#### Scenario: Service startup fails
- **WHEN** TUI 启动或恢复服务失败
- **THEN** 客户端报告具体失败阶段和日志位置，不显示服务可用，也不启动重复进程

#### Scenario: Read-only command does not auto-start
- **WHEN** 用户运行 `status`、`help`、`version` 或默认 `doctor`
- **THEN** 命令仅报告当前状态，不启动或恢复管理后台或 Mihomo
