# Spec Delta

## MODIFIED Requirements

### Requirement: First-run wizard creates a fresh managed instance
首次设置 SHALL 用交互式步骤收集必要选项，复用托管实例的数据模型、核心验证和检测到的服务运行方式。默认实例位于 `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`；完成后，直接运行 `clashtui` SHALL 打开该实例的托管 TUI。

#### Scenario: Fresh supported host
- **WHEN** 用户在通过预检的 Linux 环境确认新建实例
- **THEN** 系统创建 schema-v3 实例，在首次启动核心前初始化运行配置，安装经可信摘要与候选配置预检的 Mihomo 核心，并按检测到的后端注册服务或显示外部启动步骤

#### Scenario: First profile is not configured
- **WHEN** 用户完成实例、核心和服务设置但尚未添加订阅
- **THEN** 系统保留空配置并提供添加配置的下一步，不生成示例订阅或伪造运行状态

#### Scenario: External setup has not started its launcher
- **WHEN** setup 在没有 systemd/OpenRC 的环境完成
- **THEN** 结果明确说明服务尚未启动或注册，给出带实例路径的 launcher 命令和另一个终端打开 TUI 的命令，并说明 launcher 必须保持运行、SSH 断开后的维持方式及重启后需要环境启动入口再次调用

## ADDED Requirements

### Requirement: Installer explains PATH availability
安装器 SHALL 在可执行文件目录不在当前 PATH 时提供当前 shell 的临时 PATH 命令，并说明如何让后续登录 shell 使用该目录；安装器 SHALL NOT 未经确认修改 shell profile。

#### Scenario: New SSH login does not inherit the current PATH
- **WHEN** 用户在新 shell 中无法找到刚安装的 `clashtui`
- **THEN** 安装说明提供完整可执行文件路径和持久 PATH 配置步骤，且不暗示之前 shell 中的 export 会跨会话保留
