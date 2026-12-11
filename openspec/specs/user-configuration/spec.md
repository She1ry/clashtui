# User configuration Specification

## Purpose

为用户提供一份本机私有、可直接编辑的 YAML 配置，使订阅、刷新计划和常用运行选项在文件与 TUI 之间保持一致，并让外部编辑安全地影响运行实例。

## Requirements

### Requirement: Private YAML is the desired configuration source
系统 SHALL 在 `${XDG_CONFIG_HOME:-$HOME/.config}/clashtui/clashtui.yaml` 使用严格版本化的 YAML 保存受支持的订阅来源、每配置刷新间隔、常用代理端口、TUN 开关及常用界面选项。文件和同目录脚本 SHALL 仅允许当前用户访问；未知字段 SHALL 报错，完整 Mihomo 配置的任意键 SHALL NOT 被开放为通用编辑入口。

#### Scenario: First startup with no YAML
- **WHEN** 新实例首次启动且该文件不存在
- **THEN** 系统创建带注释的私有默认文件，TUN 关闭、订阅列表为空，并以 `0600` 权限保存

#### Scenario: Unknown field
- **WHEN** 用户添加不在版本化白名单中的键
- **THEN** 系统报告字段路径与支持的字段范围，且不将该内容应用到 Mihomo 或静默删除该键

#### Scenario: Subscription credential remains local
- **WHEN** 用户将带凭据的订阅链接写入 YAML
- **THEN** 文件保持本机私有，公开示例、日志、状态与操作结果不包含真实链接或凭据

### Requirement: Existing managed data is exported without loss
当现有托管实例首次启用 YAML 且目标文件不存在时，系统 SHALL 保留稳定 profile ID，并将已有订阅来源、计划、个人设置和已启用脚本导出到 YAML 及约定脚本文件。系统 SHALL NOT 覆盖已存在的 YAML、改写退役格式的 `config.yaml` 或删除旧文件。

#### Scenario: Upgrade an existing managed instance
- **WHEN** 用户升级到支持 YAML 的版本，且托管实例已有配置但新 YAML 不存在
- **THEN** 系统原子导出当前配置、保留活动配置和已知运行态，并记录可恢复的迁移结果

#### Scenario: YAML already exists
- **WHEN** 首次启动时目标 YAML 已存在
- **THEN** 系统先校验该文件，不用实例状态覆盖它；发生无法自动协调的 profile 冲突时报告冲突并保留双方数据

### Requirement: YAML and TUI edits stay synchronized
系统 SHALL 在每次应用启动时读取 YAML，并观察其后续变更；TUI 和 CLI 的配置修改 SHALL 原子写回同一 YAML，再由管理后台协调运行态。并发外部编辑 SHALL 通过修订或内容摘要检测，过期修改不得静默覆盖新内容。

#### Scenario: Edit a refresh interval in the TUI
- **WHEN** 用户在 TUI 保存某个 profile 的刷新间隔
- **THEN** YAML 中同一 profile 的间隔被原子更新，后台计划按新值重新计算

#### Scenario: Edit YAML while the application is running
- **WHEN** 用户在 TUI 外修改并保存有效 YAML
- **THEN** 管理后台在合并短时间内的文件事件后协调变更，并让 TUI 显示新值及其实际应用状态

#### Scenario: Concurrent edits
- **WHEN** TUI 保存期间 YAML 已被另一个进程修改
- **THEN** 保存报告版本冲突并保留外部内容，不以旧草稿覆盖文件

### Requirement: Invalid desired configuration preserves the last known-good runtime
系统 SHALL 在应用外部 YAML 前完成严格解析、白名单校验和所需候选校验。任何失败 SHALL 保留上一份已知可用配置与运行版本，并在 CLI/TUI 明确显示错误和文件位置。

#### Scenario: Invalid YAML edit
- **WHEN** 外部编辑引入语法错误、无效值或无法通过 Mihomo 候选校验的内容
- **THEN** 系统报告具体原因，不发布候选、不重启核心，上一份有效运行配置继续工作

### Requirement: Per-profile script files use a stable naming convention
系统 SHALL 在 YAML 同目录按 `<profile-id>.js` 查找每配置脚本；文件存在即自动启用并绑定到该稳定 profile ID，不要求 YAML 声明脚本路径。显示名称变化 SHALL 不改变绑定。

#### Scenario: Matching script file exists
- **WHEN** 管理后台发现某个 profile ID 对应的 `.js` 文件
- **THEN** 该 profile 自动使用该脚本，TUI 显示脚本已启用及文件名

#### Scenario: Profile is renamed
- **WHEN** 用户修改 profile 显示名称而保留其 ID
- **THEN** 同一脚本文件继续绑定到该 profile
