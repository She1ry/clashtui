# guided-installation Specification

## Purpose

为全新 Linux 机器提供可核对的安装与首次设置流程，让用户能从预览版发布包开始，完成受管理的 Mihomo 实例、核心与服务配置。

## Requirements

### Requirement: Bootstrap installs the selected release package
安装入口 SHALL 检查 Linux、Node.js 22+、npm 和发布所支持的架构，不得只因发行版 ID 拒绝安装。未提供版本参数时，bootstrap SHALL 从 GitHub 最新稳定版资产获取程序包；`--tag` SHALL 允许高级用户固定到明确版本。安装包 SHALL 在安装前通过对应 SHA-256 校验，且 SHALL 安装到当前用户可写的 prefix。

#### Scenario: Install the latest stable release
- **WHEN** 用户运行默认安装入口且没有指定 `--tag`
- **THEN** 安装器获取最新稳定版的无版本别名资产，显示“最新稳定版”，校验 SHA-256 后安装，不要求用户选择 tag，也不自动选择预发布版

#### Scenario: Install a fixed release
- **WHEN** 用户通过 `--tag` 指定版本
- **THEN** 安装器获取该版本的带 tag 资产，显示确切 tag 与发布通道，校验 SHA-256 后只安装该版本

#### Scenario: Install the selected preview
- **WHEN** 用户通过 `--tag` 指定预览版 tag
- **THEN** 安装器显示该 tag 与预发布状态，校验匹配的 tarball 后安装它，不静默切换到稳定版或其他版本

#### Scenario: Package checksum mismatch
- **WHEN** tarball 的 SHA-256 与发布校验文件不符
- **THEN** 安装器拒绝安装，保留当前已安装包并报告校验失败

#### Scenario: Unlisted Linux distribution
- **WHEN** Linux 主机满足架构与运行时要求，但发行版 ID 未列入实测矩阵
- **THEN** 安装器继续能力预检，不因发行版名称单独拒绝；若缺少必要能力则说明具体缺项

### Requirement: Unsupported hosts fail before mutation
自动设置 SHALL 面向 Linux 的 `amd64` 和 `arm64`，不得要求特定发行版 ID。预检 SHALL 识别 Node.js 22+、npm、可用服务管理器或外部启动入口，并在下载核心、创建实例或注册服务前报告无法满足的条件。

#### Scenario: Unsupported distribution or architecture
- **WHEN** 主机不是 Linux、架构不受发布支持，或 Node.js/npm 不满足要求
- **THEN** 安装器报告检测到的环境和缺项，不修改系统、实例数据或服务

#### Scenario: No native service manager
- **WHEN** Linux 主机没有受支持的服务管理器，但用户可配置环境现有的启动入口
- **THEN** 设置提供可直接调用的常驻启动命令与配置说明，不要求嵌套容器、systemd 或额外镜像

#### Scenario: Existing proxy conflict
- **WHEN** 目标服务名或端口由其他实例占用且无法确认属于本次设置
- **THEN** 安装器列出冲突并提供改选端口或退出，不停止服务、不结束进程、不覆盖其配置

### Requirement: First-run wizard creates a fresh managed instance
首次设置 SHALL 用交互式步骤收集必要选项，复用托管实例的数据模型、核心验证和检测到的服务运行方式。默认实例位于 `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`；完成后，直接运行 `clashtui` SHALL 打开该实例的托管 TUI。

#### Scenario: Fresh supported host
- **WHEN** 用户在通过预检的 Linux 环境确认新建实例
- **THEN** 系统创建 schema-v3 实例，在首次启动核心前初始化运行配置，安装经可信摘要与候选配置预检的 Mihomo 核心，并按检测到的后端注册原生服务，或在外部模式启动并确认管理后台与 Mihomo 均可用

#### Scenario: First profile is not configured
- **WHEN** 用户完成实例、核心和服务设置但尚未添加订阅
- **THEN** 系统保留空配置并打开 TUI 提供添加配置的下一步，不生成示例订阅或伪造运行状态

#### Scenario: External setup has not started its launcher
- **WHEN** 用户确认没有 systemd/OpenRC 环境的设置计划
- **THEN** 设置在当前会话启动并监督管理后台与 Mihomo，等待两者就绪后打开 TUI，且不修改环境的重启启动入口

#### Scenario: External startup fails
- **WHEN** 外部启动器无法启动管理后台或 Mihomo
- **THEN** 设置报告失败阶段与诊断日志位置，不声称服务已运行或实例可直接使用，并提供重试步骤

### Requirement: Stable releases publish beginner-friendly install aliases
每个稳定版 SHALL 发布 `clashtui-bootstrap.sh`、`clashtui-node.tgz` 及各自 `.sha256` sidecar，供 GitHub latest-release URL 使用；预发布版 SHALL NOT 发布这些无版本别名。版本化资产仍 SHALL 保留用于固定版本下载和校验。

#### Scenario: Publish a stable release
- **WHEN** 发布 tag 被识别为稳定版
- **THEN** workflow 上传带 tag 的资产及校验文件，并上传从同一构建内容重新生成校验文件的无版本别名

#### Scenario: Publish a prerelease
- **WHEN** 发布 tag 含预发布后缀
- **THEN** workflow 只上传带 tag 的资产，latest-stable 别名保持不变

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

### Requirement: First-run Mihomo releases can use a configured GitHub mirror
首次设置 SHALL 使用 `CLASHTUI_GITHUB_MIRROR_BASE` 指定的 GitHub 反代基地址读取 Mihomo 发布信息并下载核心资产；未设置时 SHALL 使用官方 GitHub 地址。核心安装仍 SHALL 校验发布摘要、可执行版本身份和候选配置。

#### Scenario: Default release API
- **WHEN** 用户未设置 `CLASHTUI_GITHUB_MIRROR_BASE`
- **THEN** 首次设置从官方 GitHub API 读取发布信息并从发布资产地址下载核心

#### Scenario: GitHub mirror provides release metadata and core asset
- **WHEN** 用户将 `CLASHTUI_GITHUB_MIRROR_BASE` 设为可用的 HTTPS GitHub 反代基地址
- **THEN** 首次设置通过该反代读取发布信息并下载核心资产，核对返回的 SHA-256 和可执行版本身份后再安装

### Requirement: Installer explains PATH availability
安装器 SHALL 在可执行文件目录不在当前 PATH 时提供当前 shell 的临时 PATH 命令，并说明如何让后续登录 shell 使用该目录；安装器 SHALL NOT 未经确认修改 shell profile。

#### Scenario: New SSH login does not inherit the current PATH
- **WHEN** 用户在新 shell 中无法找到刚安装的 `clashtui`
- **THEN** 安装说明提供完整可执行文件路径和持久 PATH 配置步骤，且不暗示之前 shell 中的 export 会跨会话保留
