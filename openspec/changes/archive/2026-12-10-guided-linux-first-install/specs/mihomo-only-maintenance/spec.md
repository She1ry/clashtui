# Spec Delta

## MODIFIED Requirements

### Requirement: Mihomo-only maintained product
维护的发布入口、帮助、元数据、模板选择和服务页面 SHALL 仅声明 Linux 上的 Mihomo 托管实例。旧直写配置路径、sing-box 数据模型及其运行、生成、转换、导入和切核分支 SHALL 不进入发布包。

#### Scenario: Unsupported core input
- **WHEN** 用户尝试将 sing-box JSON 当作新托管配置导入或启用
- **THEN** 当前 CLI 明确拒绝该输入，不静默转换、读取旧记录或使用空配置继续

### Requirement: Retire duplicate writers
新安装和文档 SHALL 仅提供当前的 TypeScript 管理入口。旧 Shell 写入器、旧 direct-config CLI/TUI 和不兼容二进制 SHALL 不进入发布包或新数据写入路径。

#### Scenario: Post-migration instructions
- **WHEN** 用户完成新版首次设置并查看后续命令
- **THEN** 只获得托管 CLI 与服务入口，不被指示混用旧二进制或旧写盘命令

### Requirement: Product contracts replace migration byte parity
CLI/TUI 验收 SHALL 以当前产品行为、错误码和保留的安全合同为依据。仅服务于已退役入口、旧数据导入或 Rust 字节级对照的夹具 SHALL 不作为发布门禁；仍覆盖当前行为的共享测试 SHALL 保留。

#### Scenario: New CLI help
- **WHEN** 帮助文本列出受支持的命令
- **THEN** 只显示托管 CLI、首次设置和当前 Mihomo 功能，不提示旧格式迁移或双内核写入命令

## REMOVED Requirements

### Requirement: Centralized legacy import
**Reason**: 新版本作为全新项目发布，不再读取旧 `config.yaml`、YAML 数据库、sing-box 记录或旧实例目录。
**Migration**: 新版创建独立的 schema-v2 实例。旧文件保持原样但不再受新版支持；用户若仍需旧数据，应自行保留旧版本或从外部重新配置。
