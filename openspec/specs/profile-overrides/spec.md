# profile-overrides Specification

## Purpose
让用户能在 CLI/TUI 中导入、更换、停用和预览每套机场配置的覆写脚本及 mixin，并在定时刷新时稳定复用已确认版本；避免脚本失败破坏正在使用的配置，也不把可执行本地脚本误称为无副作用的配置文件。

## Requirements

### Requirement: Per-profile override binding
每套配置 SHALL 可独立选择脚本版本、配置 mixin 和普通覆写。切换机场 SHALL 使用目标配置自己的绑定；托管资产继续遵循显式启用规则，而用户配置目录中与 profile ID 匹配的 `<profile-id>.js` 文件 SHALL 自动启用并优先作为该配置脚本。

#### Scenario: Distinct usage per airport
- **WHEN** 机场一绑定脚本甲，机场二绑定脚本乙，用户切换机场
- **THEN** 候选使用目标机场的脚本及 mixin，不把前一机场的绑定带过去

#### Scenario: Conventional script file exists
- **WHEN** YAML 同目录存在某 profile ID 对应的 `.js` 文件
- **THEN** 该 profile 自动绑定并启用该文件，不要求额外编辑脚本映射字段

#### Scenario: No conventional script file exists
- **WHEN** profile 没有对应的约定脚本文件
- **THEN** 系统保留其现有托管绑定状态，不因缺少该文件而清除脚本资产或其他覆写

### Requirement: Active conventional script edits are applied transactionally
系统 SHALL 观察当前 profile 的约定脚本文件。内容改变或文件移除时，系统 SHALL 生成并校验新候选，再自动应用有效结果；候选失败 SHALL 保留上一份已知可用运行配置，并展示明确失败阶段。

#### Scenario: Active script is edited successfully
- **WHEN** 当前 profile 的 `<profile-id>.js` 文件保存了新内容
- **THEN** 系统执行脚本、生成候选、运行 Mihomo 配置预检并应用结果；需要重启核心时按配置应用流程处理，TUI 显示实际结果

#### Scenario: Active script becomes invalid
- **WHEN** 新脚本执行失败或生成的候选未通过 Mihomo 预检
- **THEN** 系统不发布或应用新候选，保留旧运行配置，并报告错误与受影响 profile

#### Scenario: Active script file is removed
- **WHEN** 当前 profile 的约定脚本文件被移除
- **THEN** 系统生成不含该脚本的候选并按同一校验与应用流程处理，失败时保留旧运行配置

### Requirement: Managed script revisions
导入脚本 SHALL 保存可识别的托管版本和内容摘要。除显式开启 follow 的 profile 外，源文件后续被编辑 SHALL 不悄悄改变已绑定版本；替换、编辑后保存和恢复旧版本 SHALL 作为显式的新操作执行。follow 例外 SHALL 受 `Follow source policy` 约束：只有被显式开启并记录了来源路径时，源文件改动才可在生成候选前重新登记为新的托管资产，且绑定只在发布成功后更新。

#### Scenario: External script changes after import
- **WHEN** 用户导入脚本并启用后，在原位置修改该文件（该 profile 未开启 follow）
- **THEN** 自动刷新仍使用已绑定的托管版本，界面不会把未导入内容当作已生效脚本

#### Scenario: External change with follow enabled
- **WHEN** 用户已为该 profile 显式开启 follow，并在原位置修改该文件
- **THEN** 下一次生成候选时把新内容登记为新的托管资产并使用它，绑定在发布成功后更新，界面不把未登记的内容当作已生效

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

### Requirement: Follow source policy
每个 profile 的脚本槽 SHALL 可选择是否跟随一个已记录的源文件路径。follow SHALL 默认关闭；开启 SHALL 是一次显式、可撤销的操作，且 SHALL 在存储中记录源文件路径、开启时间与该路径在导入时的内容摘要。未开启 follow 的 profile SHALL 完全保持既有行为：外部编辑源文件不改变已绑定版本。

#### Scenario: Follow is off by default
- **WHEN** 用户导入脚本但未开启 follow
- **THEN** 之后编辑源文件不改变已绑定版本，自动刷新继续使用托管副本，界面不把未导入内容当作已生效

#### Scenario: Follow requires a recorded origin
- **WHEN** 已绑定资产没有记录来源路径，用户请求为该 profile 开启 follow
- **THEN** 操作被拒绝并说明需要先用该源文件导入一次，不猜测路径、不把托管副本的存储位置当作来源

#### Scenario: Disabling follow freezes the current version
- **WHEN** 用户关闭 follow
- **THEN** 此后源文件的改动不再被读取，已绑定资产与正在运行的配置保持不变

### Requirement: Drift is re-imported before generation
follow 开启时，每次生成候选之前 SHALL 比对源文件摘要与已绑定资产摘要。摘要相同 SHALL 直接复用已绑定资产；摘要不同 SHALL 先把当前内容登记为新的托管资产（记录来源路径与导入时间）再用于生成，且 SHALL 只在发布成功后把绑定更新为该资产。

#### Scenario: Source changed and candidate is valid
- **WHEN** follow 开启、源文件内容已变更，且新候选通过配置预检
- **THEN** 候选由新内容生成并发布，同步提交后绑定指向新的托管资产，界面显示当前生效版本对应的摘要

#### Scenario: Source changed and candidate is invalid
- **WHEN** follow 开启、源文件内容已变更，但脚本执行失败或候选未通过配置预检
- **THEN** 该次生成按失败报告，已绑定资产、正在运行的配置与运行代均保持此前状态，并明确说明是哪一步失败

#### Scenario: Source path is unreadable
- **WHEN** follow 开启但源文件被删除或无读权限
- **THEN** 该次生成失败并报告不可读的路径，SHALL NOT 静默回退到旧资产后把结果标成已应用

#### Scenario: Automatic refresh with follow
- **WHEN** 定时刷新触发且 follow 开启
- **THEN** 使用与手动刷新相同的读取、登记、预检和发布规则，结果里记录实际使用的脚本摘要，不提升权限、不启动已停止的核心

### Requirement: Drift is visible without side effects
系统 SHALL 能在不写入任何资产、绑定或运行配置的前提下报告漂移。漂移 SHALL 在覆写绑定列表、预览结果与界面提示中可见，并 SHALL 与"已生效版本"区分。

#### Scenario: Preview while drifted
- **WHEN** follow 开启且源文件已变更，用户请求预览
- **THEN** 预览用源文件内容作为草稿生成候选并标注"源文件已变更"，不导入资产、不修改绑定、不改变运行配置

#### Scenario: Listing shows drift
- **WHEN** 用户查看该 profile 的覆写绑定
- **THEN** 结果包含 follow 是否开启、源文件路径、导入时摘要与当前摘要，界面可据此提示"已变更、下次生成时生效"

#### Scenario: Orphaned follow assets are bounded
- **WHEN** 源文件被反复编辑并成功发布多次
- **THEN** 因 follow 产生的托管资产数量保持有界：仅保留当前绑定资产与最近一次失败/成功所需的先前资产，其余未绑定且无引用的 follow 资产被清理，已绑定资产 SHALL NOT 被删除
