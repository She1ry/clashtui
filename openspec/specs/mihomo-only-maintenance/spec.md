# mihomo-only-maintenance Specification

## Purpose
把已迁移的项目收敛为 Linux 上维护 Mihomo 的 TypeScript 产品，退役不再支持的双内核与平台分支；同时提供集中、可核对的旧数据导入和发布验收，避免清理历史实现时丢失现有 Mihomo 配置或降低部署保护。

## Requirements

### Requirement: Mihomo-only maintained product
维护的发布入口、帮助、元数据、模板选择和服务页面 SHALL 仅声明 Linux 上的 Mihomo 托管实例。旧直写配置路径、sing-box 数据模型及其运行、生成、转换、导入和切核分支 SHALL 不进入发布包。

#### Scenario: Unsupported core input
- **WHEN** 用户尝试将 sing-box JSON 当作新托管配置导入或启用
- **THEN** 当前 CLI 明确拒绝该输入，不静默转换、读取旧记录或使用空配置继续

### Requirement: Versioned data and explicit rollback boundary
新数据 SHALL 有格式版本并拒绝未知版本或损坏数据，不自动重建为空。升级 SHALL 保留一致备份；降级 SHALL 要求恢复与旧二进制匹配的数据，不声称旧二进制能直接读写新格式。

#### Scenario: Unknown schema version
- **WHEN** 后台读取到比自身更新的数据主版本
- **THEN** 拒绝修改并说明版本不兼容，不忽略字段后重写数据

### Requirement: Preserve deployment protections
单内核清理 SHALL 保留跨进程锁、私有临时文件、原子发布、配置预检、受限资源路径及真实恢复结果。新增后台和脚本入口 SHALL 不绕过这些保护或将部分成功标成完整成功。

#### Scenario: External writer conflict
- **WHEN** 发布前发现受管配置被其他写入者改变
- **THEN** 拒绝旧候选、保留现场并报告冲突，不覆盖该变化或擅自移除锁文件

### Requirement: Retire duplicate writers
新安装和文档 SHALL 仅提供当前的 TypeScript 管理入口。旧 Shell 写入器、旧 direct-config CLI/TUI 和不兼容二进制 SHALL 不进入发布包或新数据写入路径。

#### Scenario: Post-migration instructions
- **WHEN** 用户完成新版首次设置并查看后续命令
- **THEN** 只获得托管 CLI 与服务入口，不被指示混用旧二进制或旧写盘命令

### Requirement: Linux service compatibility remains deliberate
清理不维护的平台分支 SHALL 不顺带删除现有 Linux systemd/OpenRC 行为。新服务定义 SHALL 对两个后端分别给出固定实例路径、运行用户和独立生命周期的验证证据；无适配的环境 SHALL 明确拒绝服务安装。

#### Scenario: OpenRC instance
- **WHEN** 在已有 OpenRC 支持的 Linux 环境安装或迁入实例
- **THEN** 使用 OpenRC 后端的独立服务定义，不调用 systemd 命令或将环境当成 Windows/macOS 分支处理

### Requirement: Product contracts replace migration byte parity
CLI/TUI 验收 SHALL 以当前产品行为、错误码和保留的安全合同为依据。仅服务于已退役入口、旧数据导入或 Rust 字节级对照的夹具 SHALL 不作为发布门禁；仍覆盖当前行为的共享测试 SHALL 保留。

#### Scenario: New CLI help
- **WHEN** 帮助文本列出受支持的命令
- **THEN** 只显示托管 CLI、首次设置和当前 Mihomo 功能，不提示旧格式迁移或双内核写入命令

### Requirement: Isolated acceptance and resource evidence
自动验收 SHALL 使用临时数据、假核心、假服务及显式测试控制器，不连接默认生产端口或修改真实代理。发布 SHALL 包含后台、双客户端、调度和资源使用的验收记录；环境阻止 socket 测试 SHALL 报告为未完成验证。

#### Scenario: Missing test endpoint
- **WHEN** 测试控制器未配置或无法创建
- **THEN** 验收明确失败或标注环境阻塞，不回退到 `127.0.0.1:9090`、真实服务或真实用户目录

#### Scenario: Planning-only request
- **WHEN** 用户仅请求生成此 change 的规划产物
- **THEN** 仅写规划文件，不执行实现、发布、真实服务安装或生产迁移
