# Spec Delta

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Reviewable migration plan
**Reason**: 新版本只支持创建新的托管实例，不再导入或切换已有实例。
**Migration**: 用户需在新实例中重新添加配置；原实例、旧服务和源文件保持不变，用户可自行继续使用旧版本管理它们。

### Requirement: Migration preserves complete source semantics
**Reason**: 本项目不再承诺转换已有实例、配置引用或缓存。
**Migration**: 新实例只读取当前版本支持的新格式；旧配置及其外部引用不会被改写或删除。

### Requirement: Reversible service cutover
**Reason**: 新版本不再执行旧服务到新服务的迁移或切换。
**Migration**: 用户可在新服务验证完成后自行处理旧服务；设置流程不停止或注销任何旧服务。
