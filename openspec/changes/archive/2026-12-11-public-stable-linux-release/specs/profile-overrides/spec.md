# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
