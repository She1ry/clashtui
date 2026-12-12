# Spec Delta

## MODIFIED Requirements

### Requirement: Independent Linux services
系统 SHALL 分别管理后台和 Mihomo 核心，优先使用检测到的 systemd/OpenRC 服务后端；没有受支持服务管理器时 SHALL 提供外部常驻启动器。首次设置确认或交互式 TUI 启动 SHALL 确保外部启动器和两个受管进程实际运行；重启恢复仍由环境的启动入口调用该启动器。两种方式均 SHALL 固定实例路径与运行用户，且 Mihomo SHALL 不随 TUI 或管理后台客户端关闭。

#### Scenario: Manager restart leaves core running
- **WHEN** 单独停止或升级管理服务且没有未完成的配置或内核事务
- **THEN** Mihomo 继续使用当前配置提供服务，其服务不被级联停止

#### Scenario: Missing service privileges
- **WHEN** 无交互后台缺少执行所请求服务操作的权限
- **THEN** 返回需要管理员配置权限的明确结果，不等待密码、不自动安装提权 helper，也不伪报成功

#### Scenario: No-init first-run and interactive starts resident processes
- **WHEN** 没有 systemd/OpenRC 的环境完成首次设置或交互式打开实例
- **THEN** ClashTui 启动外部启动器并监督管理后台与 Mihomo；关闭 TUI 不会停止它们，环境重启再次调用现有启动入口后会恢复常驻

#### Scenario: No-init environment starts resident processes
- **WHEN** 没有 systemd/OpenRC 的环境启动其已配置入口
- **THEN** 托管启动命令启动并监督管理后台与 Mihomo；关闭 TUI 不会停止它们，环境重启再次调用入口后会恢复常驻

#### Scenario: TUI starts an unlaunched external instance
- **WHEN** 用户打开已设置的 external 实例且没有有效启动器
- **THEN** TUI 启动该实例的外部启动器并等待管理后台与 Mihomo 就绪，不要求用户先执行另一个服务命令

#### Scenario: Launcher recovers an orphan manager
- **WHEN** 外部 `service run` 确认没有活跃启动器，管理后台锁仍被同实例的可验证进程持有，且没有该实例正在运行的 Mihomo
- **THEN** 启动器向该管理后台发送有序停止信号，等待锁释放，再以同一启动器启动并监督管理后台与 Mihomo

#### Scenario: Orphan ownership is uncertain
- **WHEN** 外部启动器无法通过活跃控制连接和进程参数验证管理后台属于目标实例，或发现目标实例的 Mihomo 仍在运行
- **THEN** 启动器拒绝回收该进程，不发送信号、不启动重复核心，并报告冲突进程信息与人工恢复步骤

#### Scenario: TUI exits
- **WHEN** 用户关闭 TUI 或结束一个 CLI 客户端
- **THEN** 已启动的后台和 Mihomo 继续运行，已接受的操作继续收敛

#### Scenario: Environment stops the instance
- **WHEN** 环境向前台常驻启动方式发送 `SIGTERM`
- **THEN** 启动器协调停止其拥有的进程并保留事务、配置与诊断结果，不触及其他实例或进程

#### Scenario: Startup entry runs twice
- **WHEN** 环境重复调用同一实例的启动入口
- **THEN** 系统发现已有有效启动器，不启动第二个管理后台或第二个 Mihomo 进程
