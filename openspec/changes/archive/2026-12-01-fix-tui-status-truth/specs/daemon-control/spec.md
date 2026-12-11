# Spec Delta

## MODIFIED Requirements

### Requirement: Read-only state access
帮助、版本、本地状态查询和默认诊断 SHALL 不创建、修复业务数据，不运行覆写脚本、不探测公网、不自动启动后台或 Mihomo。后台不可达 SHALL 明确报告不可达；只读缓存 SHALL 标注来源和过期状态。只读状态 SHALL 包含核心运行状态与内核版本；内核版本 SHALL 由控制器读取并做长度与字符集约束，控制器不可达或版本不可读时 SHALL 返回空值并保持其余只读字段可用，SHALL NOT 因该次读取失败而拒绝整个只读响应或阻塞调用方。

#### Scenario: Query an uninitialized instance
- **WHEN** 对不存在的实例执行状态或默认诊断查询
- **THEN** 返回未初始化信息，不创建目录、服务、默认订阅或后台

#### Scenario: Core status is reported without a maintenance adapter
- **WHEN** 实例未装配核心维护适配器，但控制器可达
- **THEN** 只读状态仍返回核心运行状态与内核版本，不返回"无适配器"错误

#### Scenario: Controller unreachable
- **WHEN** 控制器在超时内不可达
- **THEN** 只读状态照常返回实例、配置与操作字段，同时把核心状态与版本标注为不可得，并在有界时间内结束

#### Scenario: Core version is bounded
- **WHEN** 控制器返回的版本字符串异常长或含控制字符
- **THEN** 只读状态截断或拒绝该值，不把原始内容直出到界面
