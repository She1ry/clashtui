# Spec Delta

## MODIFIED Requirements

### Requirement: Managed script revisions
导入脚本 SHALL 保存可识别的托管版本和内容摘要。除显式开启 follow 的 profile 外，源文件后续被编辑 SHALL 不悄悄改变已绑定版本；替换、编辑后保存和恢复旧版本 SHALL 作为显式的新操作执行。follow 例外 SHALL 受 `Follow source policy` 约束：只有被显式开启并记录了来源路径时，源文件改动才可在生成候选前重新登记为新的托管资产，且绑定只在发布成功后更新。

#### Scenario: External script changes after import
- **WHEN** 用户导入脚本并启用后，在原位置修改该文件（该 profile 未开启 follow）
- **THEN** 自动刷新仍使用已绑定的托管版本，界面不会把未导入内容当作已生效脚本

#### Scenario: External change with follow enabled
- **WHEN** 用户已为该 profile 显式开启 follow，并在原位置修改该文件
- **THEN** 下一次生成候选时把新内容登记为新的托管资产并使用它，绑定在发布成功后更新，界面不把未登记的内容当作已生效

## ADDED Requirements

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
