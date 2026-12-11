# subscription-profiles Specification

## Purpose
将每个机场作为一套独立、可恢复的完整配置维护，使用户能够按用途切换机场，同时保留该配置自己的脚本、设置和缓存；刷新与切换具有一致的校验和结果表达，不把多个机场自动汇总成一个配置。

## Requirements

### Requirement: Whole-profile identity and isolation
系统 SHALL 用稳定 ID 标识配置，支持修改显示名称；每配置 SHALL 独立保存源、缓存、覆写绑定、使用设置及刷新计划。一次 SHALL 仅启用一套完整配置，不自动合并不同机场的节点、规则、DNS 或分组。

#### Scenario: Two profiles with different purposes
- **WHEN** 用户导入机场一和机场二，并分别设置不同覆写脚本和模式
- **THEN** 两套配置保持独立，切换时带入目标配置自己的设置，不继承前一机场的个人修改

#### Scenario: Rename profile
- **WHEN** 用户重命名已保存配置
- **THEN** 计划、脚本绑定和操作历史仍指向同一配置，不因名称变化丢失或串到其他配置

### Requirement: Validated complete-config import
系统 SHALL 接受远程完整 Mihomo YAML 和本地完整配置导入；导入 SHALL 在解析、必要文件获取和有效候选校验通过后才登记为可用。失败 SHALL 不留下看似可用的空配置，也不改变当前配置。

#### Scenario: Failed first fetch
- **WHEN** 新订阅返回错误、无效 YAML 或无法形成有效候选
- **THEN** 返回导入失败，不添加可选择的可用条目，不影响现有代理

### Requirement: Separate source and effective configuration
系统 SHALL 分开保存最近成功获取的原始源、个人覆写与生成的有效配置。订阅刷新 SHALL 不把用户设置写回原始源，也不覆盖个人脚本、mixin 或使用设置。

#### Scenario: Refresh preserves personal configuration
- **WHEN** 机场更新了规则和节点，而用户已为该配置绑定脚本并保存模式
- **THEN** 新源与既有个人设置重新生成候选，原始源可单独核对，个人设置保持原值

### Requirement: Isolated provider resources
各配置的本地 provider、规则及缓存 SHALL 隔离；准备新版本 SHALL 不覆盖运行中版本仍使用的文件。相同 provider 名称或相对路径 SHALL 不导致跨配置污染。

#### Scenario: Matching provider names
- **WHEN** 两个机场都包含名为 `main` 且路径相同的 provider
- **THEN** 各自读取本配置的资源，刷新其中一个不修改另一个的运行文件

### Requirement: Transactional active-profile switching
运行中切换配置 SHALL 经候选生成、预检、发布、运行态核对与持久提交。失败 SHALL 保持此前选择，并恢复可恢复的文件和运行态；恢复不确定 SHALL 明确进入恢复待处理状态。

#### Scenario: Rejected target configuration
- **WHEN** 切换到机场二时脚本执行或配置预检失败
- **THEN** 机场一的选择、配置和运行态保持不变

#### Scenario: Reload fails after publication
- **WHEN** 目标配置已发布但重载或状态提交失败
- **THEN** 执行恢复并报告磁盘、运行态和已选配置的分别结果，不把接口可达当成切换已被完整证明

### Requirement: Cached switching and stopped-core selection
切换 SHALL 能使用完整且有效的已有缓存，不强制先下载；缺少必要资源 SHALL 报错。Mihomo 已停止时，选择配置 SHALL 只保存并准备下次启动所需内容，不自动启动服务，界面明确显示尚未运行。

#### Scenario: Offline complete cache
- **WHEN** 网络不可用且目标配置及必要资源均有有效缓存
- **THEN** 允许从缓存校验并切换，标明缓存时间

#### Scenario: Select while stopped
- **WHEN** 用户在 Mihomo 已停止时选择机场二
- **THEN** 保存机场二作为下次启动选择，显示待启动，不发出启动请求或宣称运行态已切换

### Requirement: Persistent settings with explicit precedence
用户经管理工具保存的模式、LAN、TUN 和相应选项 SHALL 持久保存并按配置恢复；未修改项 SHALL 保留订阅含义。实例控制端口、认证和托管路径 SHALL 不受订阅或脚本覆盖，字段冲突 SHALL 在预览中明确呈现。

#### Scenario: Reload after mode change
- **WHEN** 用户保存机场一的 Global 模式后刷新订阅或重启核心
- **THEN** 机场一继续使用该模式，机场二的保存值不变

#### Scenario: Source attempts to change managed endpoint
- **WHEN** 订阅或脚本输出了其他控制器地址、密钥或托管文件路径
- **THEN** 有效配置遵循实例管理约束，预览指出该字段被管理设置覆盖或被拒绝

### Requirement: Accurate saved and applied states
系统 SHALL 区分已保存、已应用、待启动、待重启和恢复待处理，且 SHALL 不把运行态字段的有限匹配宣称为完整配置一致。停止状态或等待必要重启 SHALL 不显示为正在使用新配置。

#### Scenario: Restart-required scheduled candidate
- **WHEN** 新候选需要重建 TUN 等必须重启才能生效的状态
- **THEN** 自动刷新保留当前运行配置并展示待重启候选，只有用户明确应用重启后才切换运行态

### Requirement: Metadata and credential handling
列表 SHALL 展示源类型、最后成功刷新、下次计划、最近结果以及来源提供的配额和到期信息；未提供的信息 SHALL 为未知。普通状态、操作结果和日志 SHALL 不暴露完整订阅 URL、令牌、代理凭据或原配置正文。

#### Scenario: Subscription without quota header
- **WHEN** 获取成功但没有有效配额或到期元数据
- **THEN** 显示未知，不显示零流量、无限流量或已过期的推断值

### Requirement: Safe profile removal
删除配置 SHALL 检查其活动和任务状态；运行中使用的配置 SHALL 不被直接删除。删除未启用配置 SHALL 同时撤销其计划，并阻止仍在进行的旧任务重新创建该配置。

#### Scenario: Delete inactive profile during fetch
- **WHEN** 机场二仍在下载时用户删除机场二，且机场一正在运行
- **THEN** 后台协调删除，迟到下载不再发布机场二，不改变机场一
