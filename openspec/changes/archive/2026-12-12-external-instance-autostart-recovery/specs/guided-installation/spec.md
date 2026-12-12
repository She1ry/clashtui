# Spec Delta

## MODIFIED Requirements

### Requirement: First-run wizard creates a fresh managed instance
首次设置 SHALL 用交互式步骤收集必要选项，复用托管实例的数据模型、核心验证和检测到的服务运行方式。默认实例位于 `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`；完成后，直接运行 `clashtui` SHALL 打开该实例的托管 TUI。

#### Scenario: Fresh supported host
- **WHEN** 用户在通过预检的 Linux 环境确认新建实例
- **THEN** 系统创建 schema-v3 实例，在首次启动核心前初始化运行配置，安装经可信摘要与候选配置预检的 Mihomo 核心，并按检测到的后端注册原生服务，或在外部模式启动并确认管理后台与 Mihomo 均可用

#### Scenario: First profile is not configured
- **WHEN** 用户完成实例与核心设置但尚未添加订阅
- **THEN** 系统保留空配置并打开 TUI 提供添加配置的下一步，不生成示例订阅或伪造运行状态

#### Scenario: External setup has not started its launcher
- **WHEN** 用户确认没有 systemd/OpenRC 环境的设置计划
- **THEN** 设置在当前会话启动并监督管理后台与 Mihomo，等待两者就绪后打开 TUI，且不修改环境的重启启动入口

#### Scenario: External startup fails
- **WHEN** 外部启动器无法启动管理后台或 Mihomo
- **THEN** 设置报告失败阶段与诊断日志位置，不声称服务已运行或实例可直接使用，并提供重试步骤
