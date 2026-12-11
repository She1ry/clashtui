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
系统 SHALL 分别注册管理后台和 Mihomo 服务，复用已有 Linux systemd/OpenRC 后端。服务 SHALL 固定实例路径与运行用户，且 Mihomo SHALL 不被设置为随管理后台停止的附属服务。

#### Scenario: Manager restart leaves core running
- **WHEN** 单独停止或升级管理服务
- **THEN** Mihomo 服务保持运行，核心没有收到停止、重启或重载请求

#### Scenario: Missing service privileges
- **WHEN** 无交互后台缺少执行所请求服务操作的权限
- **THEN** 返回需要管理员配置权限的明确结果，不等待密码、不自动安装提权 helper，也不伪报成功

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

### Requirement: Owned removal and application upgrade
卸载 SHALL 区分注销管理服务、停止并注销 Mihomo 服务和清除业务数据；默认保留用户数据与迁移备份。程序包升级 SHALL 与内核版本分离，更新管理程序 SHALL 不隐式更新或重启 Mihomo。

#### Scenario: Remove manager only
- **WHEN** 用户只卸载管理服务或程序包
- **THEN** 保留 Mihomo 服务、内核、运行配置及用户订阅数据

#### Scenario: Purge managed data
- **WHEN** 用户明确选择清除列出的托管数据
- **THEN** 仅清除属于本实例且已列明的数据，不删除迁移源目录或其他代理软件资产
