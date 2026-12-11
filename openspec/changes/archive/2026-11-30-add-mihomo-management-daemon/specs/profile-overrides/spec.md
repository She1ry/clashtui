# Spec Delta

## Purpose

让用户能在 CLI/TUI 中导入、更换、停用和预览每套机场配置的覆写脚本及 mixin，并在定时刷新时稳定复用已确认版本；避免脚本失败破坏正在使用的配置，也不把可执行本地脚本误称为无副作用的配置文件。

## ADDED Requirements

### Requirement: Per-profile override binding
每套配置 SHALL 可独立选择脚本版本、启停脚本、配置 mixin 和普通覆写。切换机场 SHALL 自动使用该配置的绑定，不影响其他配置；脚本与 mixin SHALL 默认关闭，直到用户启用或确认迁入已有启用状态。

#### Scenario: Distinct usage per airport
- **WHEN** 机场一绑定脚本甲，机场二绑定脚本乙，用户切换机场
- **THEN** 候选使用目标机场的脚本及 mixin，不把前一机场的绑定带过去

### Requirement: Managed script revisions
导入脚本 SHALL 保存可识别的托管版本和内容摘要。源文件后续被编辑 SHALL 不悄悄改变已绑定版本；替换、编辑后保存和恢复旧版本 SHALL 作为显式的新操作执行。

#### Scenario: External script changes after import
- **WHEN** 用户导入脚本并启用后，在原位置修改该文件
- **THEN** 自动刷新仍使用已绑定的托管版本，界面不会把未导入内容当作已生效脚本

### Requirement: Trusted execution and bounded runtime
脚本 SHALL 作为实例所属用户信任的本地代码单独执行，明确说明无沙箱且可能访问文件和网络。系统 SHALL 不因后台需要服务管理权限而提升脚本权限，并 SHALL 保留执行超时、输入输出限制、进程树回收和敏感输出保护。

#### Scenario: Timed-out script
- **WHEN** 脚本执行超出配置时限
- **THEN** 终止并回收该次执行及子进程，报告失败，已生效配置与绑定不变

#### Scenario: Scheduled trusted execution
- **WHEN** 已确认并启用的托管脚本随订阅计划再次执行
- **THEN** 使用该绑定版本和所属用户身份，无需交互确认，不提升权限

### Requirement: Existing script protocol compatibility
系统 SHALL 保留现有版本一的 JSON stdin/stdout 协议和严格校验规则，支持现有合法脚本。输出 SHALL 是单个合法配置对象，日志 SHALL 不混入数据通道。

#### Scenario: Existing valid override
- **WHEN** 用户迁入使用现有版本一协议的合法脚本
- **THEN** 脚本可继续接收完整候选及配置名称并返回覆写结果，无需为了引入后台改写协议

### Requirement: Deterministic override precedence
候选 SHALL 按已说明的顺序处理普通覆写、脚本、mixin、个人持久设置和实例管理字段。脚本及 mixin SHALL 保持现有相对顺序；个人显式设置及实例管理约束 SHALL 具有可见的最终优先级。

#### Scenario: Script changes persisted mode
- **WHEN** 用户显式保存了 Global 模式，而脚本输出 Rule
- **THEN** 最终候选使用用户保存值，预览标明该冲突来源与最终优先级

### Requirement: Preview reports candidate and effects honestly
用户 SHALL 能预览指定配置和拟绑定脚本的候选差异、节点/分组/规则数量、管理字段覆盖及是否需要重启。预览 SHALL 不改活动配置、绑定、服务或计划，且 SHALL 明确告知执行脚本可能带来的外部副作用。

#### Scenario: Preview enabled script
- **WHEN** 用户执行明确标注会运行脚本的候选预览
- **THEN** 在临时区生成和校验结果，输出脱敏差异摘要，不写活动配置或保存脚本绑定

#### Scenario: Preview without executing script
- **WHEN** 用户仅查看绑定信息或选择不运行脚本的预览
- **THEN** 不执行脚本，并显示候选尚未完整生成或验证，不伪称预检通过

### Requirement: Transactional script changes
对当前配置更换、启停脚本或修改 mixin SHALL 先生成并预检新候选，再协调应用和保存绑定；任一步骤失败 SHALL 保留原绑定和已知可用运行版本。非当前配置 SHALL 只保存已验证的新绑定，不切换机场。

#### Scenario: Invalid replacement output
- **WHEN** 用户选择的新脚本返回无效 JSON 或无法通过 Mihomo 校验
- **THEN** 展示错误，旧脚本绑定与当前运行配置保持不变

#### Scenario: Replace inactive profile script
- **WHEN** 机场一正在使用，用户为机场二更换有效脚本
- **THEN** 保存机场二的新绑定而不重载机场一，下次切换机场二时使用新版本

### Requirement: Restore or disable without deleting assets
用户 SHALL 能停用脚本或恢复之前托管的脚本版本，并通过相同的预览和应用流程处理。停用 SHALL 保留脚本内容和其他配置设置，不重置订阅、mixin 或全部个人设置。

#### Scenario: Disable override
- **WHEN** 用户停用当前配置的脚本
- **THEN** 重新生成不运行该脚本的候选，保留脚本可供再次选择，并保留其他覆写设置
