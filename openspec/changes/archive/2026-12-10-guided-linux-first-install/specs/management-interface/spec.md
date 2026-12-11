# Spec Delta

## ADDED Requirements

### Requirement: Single managed entry path
发布版 SHALL 只使用受管理的 CLI/TUI 与 daemon。没有实例时的首次运行 SHALL 进入设置向导；设置完成后，直接运行 `clashtui` SHALL 打开该实例 TUI。任何旧直写命令 SHALL 明确拒绝且不初始化旧配置。

#### Scenario: First launch without an instance
- **WHEN** 用户在新机器上直接运行 `clashtui` 且尚无托管实例
- **THEN** 进入环境检测与首次设置向导，不创建旧版配置目录或数据库

#### Scenario: Open the configured instance
- **WHEN** 已完成设置的用户直接运行 `clashtui`
- **THEN** 打开默认托管实例的 TUI，不要求手动指定旧版配置路径

#### Scenario: Invoke a retired direct-write command
- **WHEN** 用户运行一个已退役的旧直写 CLI/TUI 命令
- **THEN** CLI 显示该命令已移除及其新版等效入口，不读取或修改旧数据

## MODIFIED Requirements

### Requirement: Consistent scriptable CLI
托管 CLI SHALL 提供状态、配置、刷新计划、覆写、节点测试/选择、出口检测、诊断、操作查询及内核维护入口。结构化模式 SHALL 输出单个版本化 JSON 结果，具有稳定错误码和操作 ID，不混入动画或普通进度文本。CLI SHALL 只访问托管实例，并 SHALL NOT 回退到旧配置或数据库写路径。

#### Scenario: JSON refresh caller
- **WHEN** 脚本请求刷新并选择结构化输出
- **THEN** 得到可查询的操作 ID 和实际状态，等待模式下得到终态；传输不确定不被冒充为业务失败或成功

#### Scenario: No configured instance
- **WHEN** 脚本调用需要托管实例的命令但未选择实例
- **THEN** CLI 返回稳定的设置必需错误，不初始化旧配置、不创建数据库文件

## REMOVED Requirements

### Requirement: Compatibility entry points forward to shared operations
**Reason**: 新项目不再发布旧命令名或 shell 兼容入口。
**Migration**: 使用 `clashtui` 的托管 CLI 子命令完成同一操作；旧 shell 别名不会被新版创建或修改。
