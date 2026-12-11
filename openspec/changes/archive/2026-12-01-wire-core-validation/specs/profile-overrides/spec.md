# Spec Delta

## MODIFIED Requirements

### Requirement: Preview reports candidate and effects honestly
用户 SHALL 能预览指定配置和拟绑定脚本的候选差异、节点/分组/规则数量、管理字段覆盖及是否需要重启。预览 SHALL 不改活动配置、绑定、服务或计划，且 SHALL 明确告知执行脚本可能带来的外部副作用。预览报告 SHALL 只在候选真正经过当前托管内核的配置预检时声明已校验，并 SHALL 区分"脚本已执行"、"内核已预检"与"完全校验"三种证据。

#### Scenario: Preview enabled script
- **WHEN** 用户执行明确标注会运行脚本的候选预览
- **THEN** 在临时区生成候选并调用当前托管内核的配置预检，输出脱敏差异摘要与内核预检结论，不写活动配置、不保存脚本绑定、不改绑定版本

#### Scenario: Preview without executing script
- **WHEN** 用户仅查看绑定信息或选择不运行脚本的预览
- **THEN** 不执行脚本，并显示候选尚未完整生成或验证，不伪称预检通过

#### Scenario: Preview candidate rejected by the core
- **WHEN** 脚本执行成功产出的候选无法通过内核配置预检
- **THEN** 预览按失败报告并给出内核诊断摘要，SHALL NOT 返回只含数量的成功摘要，且 SHALL NOT 保存绑定、写入活动配置或切换运行版本

#### Scenario: Preview cannot reach the core validator
- **WHEN** 内核二进制缺失、不可执行或预检在一个有界超时内没有结束
- **THEN** 预览报告"未完成内核预检"并说明原因，`validated` 与 `fullyValidated` 均为假，SHALL NOT 把未发生的预检表述为通过

#### Scenario: Scheduled refresh keeps the same pre-check
- **WHEN** 定时或手动刷新生成的新候选未通过内核配置预检
- **THEN** 该次刷新以校验失败结束并保留此前已生效的运行配置，结果中不把未通过预检的候选标记为已应用
