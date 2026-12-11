# Spec Delta

## MODIFIED Requirements

### Requirement: Independent Linux services
系统 SHALL 分别管理后台和 Mihomo 核心，优先使用检测到的 systemd/OpenRC 服务后端；没有受支持的服务管理器时 SHALL 提供由环境现有启动入口调用的托管启动命令。两种方式均 SHALL 固定实例路径与运行用户，且 Mihomo SHALL 不被设置为随 TUI 或管理后台关闭的附属进程。

#### Scenario: Manager restart leaves core running
- **WHEN** 单独停止或升级管理服务
- **THEN** Mihomo 服务保持运行，核心没有收到停止、重启或重载请求

#### Scenario: Missing service privileges
- **WHEN** 无交互后台缺少执行所请求服务操作的权限
- **THEN** 返回需要管理员配置权限的明确结果，不等待密码、不自动安装提权 helper，也不伪报成功

#### Scenario: No-init environment starts resident processes
- **WHEN** 没有 systemd/OpenRC 的环境启动其已配置入口
- **THEN** 托管启动命令启动并监督管理后台与 Mihomo；关闭 TUI 不会停止它们，环境重启再次调用入口后会恢复常驻

## ADDED Requirements

### Requirement: Instance records persist the selected service mode
新建实例 SHALL 使用 schema-v3 `instance.json`，并 SHALL 将 `backend` 记录为 `systemd`、`openrc` 或 `external`。读取器 SHALL 继续接受 schema-v2 的 systemd/OpenRC 实例；不得把 `external` 实例路由到原生服务命令。

#### Scenario: New external instance
- **WHEN** setup detects neither active systemd nor OpenRC
- **THEN** it writes a schema-v3 instance with `backend: external` and displays the foreground startup command

#### Scenario: Existing native instance
- **WHEN** this build reads an existing schema-v2 systemd/OpenRC instance
- **THEN** it continues to use the recorded native backend without rewriting the instance record

### Requirement: TUN and ports are validated in the installed environment
系统 SHALL 在当前 Linux 网络环境检测端口占用和 TUN 所需能力。TUN SHALL 默认关闭；容器模式 SHALL 只对当前环境应用网络设置，不得要求或自动配置宿主机端口映射、网络命名空间或路由。

#### Scenario: Port is already occupied
- **WHEN** 用户配置的监听端口已被其他进程占用
- **THEN** 设置显示冲突端口并允许改选或退出，不结束占用进程、不覆盖其配置

#### Scenario: TUN is enabled without container permissions
- **WHEN** 用户在容器内启用 TUN，但 `/dev/net/tun` 或所需网络管理能力不可用
- **THEN** 系统说明运行环境需要提供的能力，保留原运行配置并明确报告 TUN 未启用

#### Scenario: TUN is enabled in the current environment
- **WHEN** 用户明确启用 TUN 且当前环境的设备与权限检查通过
- **THEN** 系统校验候选后仅在当前安装环境应用 TUN 设置，并如实报告是否需要重启核心
