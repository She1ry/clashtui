# Spec Delta

## ADDED Requirements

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
