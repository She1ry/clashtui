# Spec Delta

## ADDED Requirements

### Requirement: Portable resident launcher
系统 SHALL 为没有受支持服务管理器的实例提供可由当前环境启动入口调用的前台常驻启动方式。该方式 SHALL 按固定实例路径避免重复后台，保持管理后台与 Mihomo 在 TUI/CLI 退出后运行，并在收到环境停止信号时有序处理子进程。

#### Scenario: Environment starts the instance
- **WHEN** 容器或其他 Linux 环境的启动入口调用该实例的常驻启动方式
- **THEN** 管理后台和 Mihomo 在当前用户与实例目录下启动，且可由 TUI/CLI 连接

#### Scenario: TUI exits
- **WHEN** 用户关闭 TUI 或结束一个 CLI 客户端
- **THEN** 已启动的后台和 Mihomo 继续运行，已接受的操作继续收敛

#### Scenario: Environment stops the instance
- **WHEN** 环境向前台常驻启动方式发送 `SIGTERM`
- **THEN** 启动器协调停止其拥有的进程并保留事务、配置与诊断结果，不触及其他实例或进程

#### Scenario: Startup entry runs twice
- **WHEN** 环境重复调用同一实例的启动入口
- **THEN** 系统发现已有实例所有者，不启动第二个管理后台或第二个 Mihomo 进程
