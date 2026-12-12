# managed-mihomo-installation Specification

## Purpose
为新机器和已有 Mihomo 实例提供可以核对的托管入口，迁入一致的目录、服务与恢复规则；核心安装、升级和卸载具有清楚的对象归属，并保证管理程序自身的维护不会连带中断已运行的代理服务。

## Requirements

### Requirement: Explicit setup entry points
首次设置 SHALL 提供一个用于新建托管实例的引导入口。已有可用的 v2 实例 SHALL 不被当作空实例重置；未完成设置 SHALL 能显示已完成步骤并继续处理缺失项。旧版数据不会被导入。

#### Scenario: Resume setup
- **WHEN** 用户在内核安装完成、订阅尚未导入时退出并重新设置
- **THEN** 复用已验证内核，不删除已保存数据或要求重新下载

#### Scenario: Old configuration is present
- **WHEN** 首次设置发现旧配置或数据库
- **THEN** 明示它们不会迁入，使用独立的新实例路径，不修改旧文件

### Requirement: Standard managed layout
新建实例 SHALL 使用版本化目录与独立服务模型，分别保存源配置、个人设置、脚本、运行配置、缓存和恢复材料。敏感文件 SHALL 限制访问，托管控制器 SHALL 仅监听回环地址并使用认证。

#### Scenario: Equivalent installations
- **WHEN** 用户完成新建托管实例设置
- **THEN** 实例可使用统一的刷新、覆写、服务和恢复操作，不依赖旧配置目录或旧数据格式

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

### Requirement: Instance records persist the selected service mode
新建实例 SHALL 使用 schema-v3 `instance.json`，并 SHALL 将 `backend` 记录为 `systemd`、`openrc` 或 `external`。读取器 SHALL 继续接受 schema-v2 的 systemd/OpenRC 实例；不得把 `external` 实例路由到原生服务命令。

#### Scenario: New external instance
- **WHEN** setup detects neither active systemd nor OpenRC
- **THEN** it writes a schema-v3 instance with `backend: external` and displays the foreground startup command

#### Scenario: Existing native instance
- **WHEN** this build reads an existing schema-v2 systemd/OpenRC instance
- **THEN** it continues to use the recorded native backend without rewriting the instance record

### Requirement: Verified manual core maintenance
核心安装 SHALL 仅能由用户明确启动的首次设置或核心维护操作触发。订阅定时刷新 SHALL 不升级核心。下载 SHALL 匹配平台与用户确认的 stable/alpha 通道，并经可信摘要、可执行版本身份和候选配置预检后才能替换。

#### Scenario: Install core through reviewed setup
- **WHEN** 用户在首次设置计划中确认安装指定 Mihomo 核心
- **THEN** 安装复用核心维护的摘要校验、身份检查和候选配置预检，失败时保留现有核心和配置

#### Scenario: Invalid release asset
- **WHEN** 摘要缺失或不匹配、架构错误、版本身份不符或预检失败
- **THEN** 拒绝安装，当前二进制、运行配置和已保存通道保持不变

#### Scenario: Failed core upgrade
- **WHEN** 新内核发布后启动或健康核对失败
- **THEN** 尝试恢复旧内核与对应已知可用配置，明确报告恢复结果并保留日志

### Requirement: System networking changes are explicit
设置、迁移和后台启动 SHALL 不隐式开启 TUN、改系统代理、改 shell 环境或杀死占用端口的其他进程。此类变更 SHALL 作为单独操作展示实际影响并核对目标实例。

#### Scenario: Occupied port during setup
- **WHEN** 所选端口被无法确认属于本实例的进程占用
- **THEN** 报告冲突或提供可选择的替代端口，不结束该进程或覆盖其配置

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

### Requirement: Owned removal and application upgrade
卸载 SHALL 区分注销管理服务、停止并注销 Mihomo 服务和清除业务数据；默认保留用户数据与迁移备份。程序包升级 SHALL 与内核版本分离，更新管理程序 SHALL 不隐式更新或重启 Mihomo。

#### Scenario: Remove manager only
- **WHEN** 用户只卸载管理服务或程序包
- **THEN** 保留 Mihomo 服务、内核、运行配置及用户订阅数据

#### Scenario: Purge managed data
- **WHEN** 用户明确选择清除列出的托管数据
- **THEN** 仅清除属于本实例且已列明的数据，不删除迁移源目录或其他代理软件资产

### Requirement: Runtime bootstrap exists before the first core start
新托管实例 SHALL 在首次启动 Mihomo 前初始化私有运行配置与 `runtime/current` 指针。无活动 profile 时，配置 SHALL 包含实例端点和非空 controller secret，且不得把密钥写入公开输出或 `instance.json`。

#### Scenario: First start with no profile
- **WHEN** 用户启动刚完成 setup、尚无订阅的实例
- **THEN** Mihomo 从 `runtime/current` 指向的有效配置启动，控制器只监听实例配置的回环端点，管理器可读取非空 secret

#### Scenario: Existing bootstrap is reused
- **WHEN** 用户重新运行 setup，且运行指针已指向有效配置
- **THEN** setup 保留该配置与指针，不轮换密钥、不覆盖 profile 生成配置

### Requirement: Invalid runtime pointer has an actionable diagnosis
托管启动 SHALL 验证 `runtime/current` 是指向实例内有效配置文件的符号链接；遇到普通文件、悬空链接或越界目标时 SHALL 先停止启动并给出修复说明，不得自行改写该路径。对于没有活动 profile generation 的普通文件，setup 可在确认前显示一个明确备份路径，并在用户确认后先保留原始字节，再创建 bootstrap 配置和指针；存在活动 generation 或遇到悬空链接、越界目标时 SHALL 阻止 setup 自动修复。

#### Scenario: Mihomo created a regular file at the reserved pointer path
- **WHEN** 启动器发现 `runtime/current` 是普通文件
- **THEN** 它说明该路径必须是符号链接，列出不覆盖原文件的修复步骤，并且不启动管理器或 Mihomo

#### Scenario: Setup recovers a regular file before any profile is active
- **WHEN** setup 发现 `runtime/current` 是普通文件，且 state 没有活动 profile generation
- **THEN** 确认计划显示唯一备份路径；确认后 setup 将原始文件完整保存在该路径，再创建带私有 controller secret 的 bootstrap 配置和符号链接，并在结果中报告备份路径

#### Scenario: Setup refuses an unsafe pointer or active runtime
- **WHEN** `runtime/current` 是悬空链接、指向实例外，或 state 有活动 generation 且该指针无效
- **THEN** setup 说明具体原因，不删除或改写现有文件，也不启动核心
