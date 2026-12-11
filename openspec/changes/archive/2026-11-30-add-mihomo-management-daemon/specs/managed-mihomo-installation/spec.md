# Spec Delta

## Purpose

为新机器和已有 Mihomo 实例提供可以核对的托管入口，迁入一致的目录、服务与恢复规则；核心安装、升级和卸载具有清楚的对象归属，并保证管理程序自身的维护不会连带中断已运行的代理服务。

## ADDED Requirements

### Requirement: Explicit setup entry points
首次设置 SHALL 提供“新建托管实例”和“迁移已有 Mihomo”两个入口。已有可用实例 SHALL 不被当作空实例重置，未完成设置 SHALL 能显示已完成步骤并继续处理缺失项。

#### Scenario: Resume setup
- **WHEN** 用户在内核安装完成、订阅尚未导入时退出并重新设置
- **THEN** 复用已验证内核，不删除已保存数据或要求重新下载

### Requirement: Standard managed layout
新建和迁移完成的实例 SHALL 使用相同的版本化目录与服务模型，分别保存原始配置、个人设置、脚本、运行配置、缓存和恢复材料。敏感文件 SHALL 限制访问，托管控制器 SHALL 仅监听回环地址并使用认证。

#### Scenario: Equivalent installations
- **WHEN** 分别完成新建实例和迁移已有实例
- **THEN** 两者都能使用同一套刷新、覆写、更新与恢复操作，不依赖长期保留的旧目录写入路径

### Requirement: Independent Linux services
系统 SHALL 分别注册管理后台和 Mihomo 服务，复用已有 Linux systemd/OpenRC 后端。服务 SHALL 固定实例路径与运行用户，且 Mihomo SHALL 不被设置为随管理后台停止的附属服务。

#### Scenario: Manager restart leaves core running
- **WHEN** 单独停止或升级管理服务
- **THEN** Mihomo 服务保持运行，核心没有收到停止、重启或重载请求

#### Scenario: Missing service privileges
- **WHEN** 无交互后台缺少执行所请求服务操作的权限
- **THEN** 返回需要管理员配置权限的明确结果，不等待密码、不自动安装提权 helper，也不伪报成功

### Requirement: Reviewable migration plan
迁移 SHALL 先输出源实例、目标位置、文件引用、原服务状态、所需权限与预期中断的计划。仅在用户明确执行该计划后 SHALL 改变原服务；身份不明、文件缺失或计划过期 SHALL 阻止切换。

#### Scenario: Inspect existing instance
- **WHEN** 用户仅生成已有实例的迁移计划
- **THEN** 不停止服务、不改源配置、不改路由，计划标明尚未执行

#### Scenario: Changed source after planning
- **WHEN** 原服务定义或源配置在计划确认前发生变化
- **THEN** 迁移拒绝旧计划并要求重新核对，不使用过期快照覆盖新状态

### Requirement: Migration preserves complete source semantics
迁移 SHALL 导入 Mihomo 完整配置、相对引用的 provider/规则文件、必要缓存和本地覆写，并在目标位置验证路径含义。无法安全迁入的外部引用 SHALL 被列为阻塞项，不静默丢弃或继续引用旧目录。

#### Scenario: Relative file provider
- **WHEN** 原配置引用相对路径的本地 provider
- **THEN** 迁入后的配置引用托管副本，验证与运行都使用该副本，不再依赖原目录

### Requirement: Reversible service cutover
迁移 SHALL 在停止原服务前完成目标文件准备和配置校验，保存原服务 active/enabled 状态及私有备份。切换失败 SHALL 恢复可恢复的原服务和数据，并单独报告无法确认的恢复项。

#### Scenario: New core fails after cutover
- **WHEN** 原服务已停，但新服务启动或健康核对失败
- **THEN** 停止失败的新实例并尝试恢复原服务状态，保留迁移记录和备份，不宣称迁移完成

#### Scenario: Successful migration
- **WHEN** 新实例配置和服务均核对成功
- **THEN** 标记迁移完成，记录原服务的停止/禁用结果，保留源文件及迁移前恢复材料

### Requirement: Verified manual core maintenance
内核安装、升级、通道切换与回滚 SHALL 由用户明确触发；订阅定时刷新 SHALL 不升级内核。下载 SHALL 匹配平台与已确认的 stable/alpha 通道，并经可信摘要、可执行版本身份和候选配置预检后才能替换。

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

### Requirement: Owned removal and application upgrade
卸载 SHALL 区分注销管理服务、停止并注销 Mihomo 服务和清除业务数据；默认保留用户数据与迁移备份。程序包升级 SHALL 与内核版本分离，更新管理程序 SHALL 不隐式更新或重启 Mihomo。

#### Scenario: Remove manager only
- **WHEN** 用户只卸载管理服务或程序包
- **THEN** 保留 Mihomo 服务、内核、运行配置及用户订阅数据

#### Scenario: Purge managed data
- **WHEN** 用户明确选择清除列出的托管数据
- **THEN** 仅清除属于本实例且已列明的数据，不删除迁移源目录或其他代理软件资产
