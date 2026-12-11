# guided-installation Specification

## Purpose

为全新 Linux 机器提供可核对的安装与首次设置流程，让用户能从预览版发布包开始，完成受管理的 Mihomo 实例、核心与服务配置。

## Requirements

### Requirement: Bootstrap installs the selected release package
安装入口 SHALL 检查 Node.js 22+、npm、Linux 架构和 systemd，并只安装其明确选择的 GitHub Release 包。安装包 SHALL 在安装前通过对应 SHA-256 校验，且应用包 SHALL 安装到当前用户可写的 prefix。

#### Scenario: Install the selected preview
- **WHEN** 用户启动一个指向预览版 tag 的安装入口
- **THEN** 安装器显示该 tag 与预览状态，校验匹配的 tarball 后安装它，不静默改装稳定版或其他版本

#### Scenario: Package checksum mismatch
- **WHEN** tarball 的 SHA-256 与发布校验文件不符
- **THEN** 安装器拒绝安装，保留当前已安装包并报告校验失败

### Requirement: Unsupported hosts fail before mutation
自动设置 SHALL 仅支持 Ubuntu/Debian、systemd、amd64/arm64 与 Node.js 22+。检测失败 SHALL 在下载核心、创建实例或注册服务前报告具体缺项并退出。

#### Scenario: Unsupported distribution or architecture
- **WHEN** 主机不满足受支持的发行版、架构、systemd 或 Node.js 要求
- **THEN** 安装器报告检测到的环境和缺失要求，不修改系统、实例数据或服务

#### Scenario: Existing proxy conflict
- **WHEN** 目标服务名或端口由其他实例占用且无法确认属于本次设置
- **THEN** 安装器列出冲突并提供改选端口或退出，不停止服务、不结束进程、不覆盖其配置

### Requirement: First-run wizard creates a fresh managed instance
首次设置 SHALL 用交互式步骤收集必要选项，复用托管实例的数据模型、核心验证和服务后端。默认实例位于 `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`；完成后，直接运行 `clashtui` SHALL 打开该实例的托管 TUI。

#### Scenario: Fresh supported host
- **WHEN** 用户在通过预检的主机确认新建实例
- **THEN** 系统创建 schema-v2 实例，安装经可信摘要与候选配置预检的 Mihomo 核心，注册独立的 manager 与 core 服务，并显示每一步的真实结果

#### Scenario: First profile is not configured
- **WHEN** 用户完成实例、核心和服务设置但尚未添加订阅
- **THEN** 系统保留空配置并进入可用的托管界面，提供添加配置的下一步，不生成示例订阅或伪造运行状态

### Requirement: Privileged changes are reviewed and confirmed
设置 SHALL 在任何系统级变更前显示目标实例、核心版本、服务名、运行用户、端口与所需 sudo 操作，并等待用户确认。安装器 SHALL 以普通用户运行，只对列明的服务操作请求 sudo。

#### Scenario: Confirm initial setup plan
- **WHEN** 安装器已完成只读预检并生成设置计划
- **THEN** 用户确认前不创建服务、不启动核心、不改系统代理、TUN 或 shell 环境

#### Scenario: Decline privileged operation
- **WHEN** 用户拒绝某项 sudo 操作
- **THEN** 设置停止在该步骤，已完成的用户级安装和实例文件保留，结果明确标示未完成的步骤

### Requirement: Legacy data is neither imported nor deleted
新版本 SHALL 使用全新的受管理实例，不读取旧版数据库、旧配置树或 sing-box 记录。检测到这些文件时 SHALL 明示不支持导入并使用独立目标；任何安装、升级或卸载步骤 SHALL NOT 自动删除它们。

#### Scenario: Legacy files are present
- **WHEN** 首次设置发现旧版配置或数据库
- **THEN** 向用户说明其不会被导入，选择独立的新实例路径继续，旧文件字节保持不变

#### Scenario: Uninstall the application
- **WHEN** 用户卸载应用或取消首次设置
- **THEN** 系统服务仅按明确选择注销，实例和旧文件均不会被隐式删除

### Requirement: Interrupted setup resumes from verified steps
设置 SHALL 保留可识别的完成状态。重新运行时 SHALL 复用已验证的包、核心与实例，只重试缺失步骤，不重置已有实例或覆盖有效配置。

#### Scenario: Resume after core installation
- **WHEN** 用户在核心验证后、服务注册前退出并重新运行设置
- **THEN** 安装器复用已验证核心与实例，只继续未完成的服务步骤
