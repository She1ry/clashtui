# Spec Delta

## Purpose

把已迁移的项目收敛为 Linux 上维护 Mihomo 的 TypeScript 产品，退役不再支持的双内核与平台分支；同时提供集中、可核对的旧数据导入和发布验收，避免清理历史实现时丢失现有 Mihomo 配置或降低部署保护。

## ADDED Requirements

### Requirement: Mihomo-only maintained product
维护的运行入口、帮助、元数据、模板选择和服务页面 SHALL 仅声明 Mihomo/Linux 支持。sing-box 运行、生成、转换及切核入口 SHALL 被移除，Windows/macOS 服务实现 SHALL 不再进入维护发布路径。

#### Scenario: Unsupported core input
- **WHEN** 用户尝试将 sing-box JSON 当作新托管配置导入或启用
- **THEN** 明确报告不支持，不静默转换成 Mihomo 或使用空配置继续

### Requirement: Centralized legacy import
旧版 `config.yaml`、带 YAML 标签的数据库、Mihomo profile、覆写及有效模板 SHALL 通过集中导入流程迁入新格式。普通新格式读取 SHALL 不散布双内核兼容分支；旧模板中的有效 Mihomo 行为 SHALL 不因清理 sing-box 而丢失。

#### Scenario: Import existing Mihomo data
- **WHEN** 旧数据包含 Mihomo 配置、脚本与模板
- **THEN** 导入计划逐项说明目标和转换结果，可用的 Mihomo 配置被保留，源文件保留备份

#### Scenario: Legacy database also contains sing-box
- **WHEN** 待导入数据库同时包含 Mihomo 和 sing-box 记录
- **THEN** 清楚列出不迁入的 sing-box 项并保留源备份，不删除旧资产或声称它们已转换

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
新的安装与文档 SHALL 使用 TypeScript 维护入口。旧 Shell 写入逻辑和不兼容二进制 SHALL 不作为新数据的并行写入入口；导入工具 SHALL 明确说明旧工具不再支持新实例数据。

#### Scenario: Post-migration instructions
- **WHEN** 完成旧实例导入
- **THEN** 输出新的 CLI 与服务入口，以及旧二进制配合旧备份的恢复边界，不指示用户混用新旧写入命令

### Requirement: Linux service compatibility remains deliberate
清理不维护的平台分支 SHALL 不顺带删除现有 Linux systemd/OpenRC 行为。新服务定义 SHALL 对两个后端分别给出固定实例路径、运行用户和独立生命周期的验证证据；无适配的环境 SHALL 明确拒绝服务安装。

#### Scenario: OpenRC instance
- **WHEN** 在已有 OpenRC 支持的 Linux 环境安装或迁入实例
- **THEN** 使用 OpenRC 后端的独立服务定义，不调用 systemd 命令或将环境当成 Windows/macOS 分支处理

### Requirement: Product contracts replace migration byte parity
CLI/TUI 验收 SHALL 以本 change 的用户行为和保留的保护要求为依据，不继续要求新增功能沿用 Rust 时代帮助文本的逐字节输出。旧夹具 SHALL 用于导入和回归证据，不作为禁止新增功能的限制。

#### Scenario: New CLI help
- **WHEN** 帮助文本增加后台、计划和诊断命令
- **THEN** 验收核对命令可用性、错误码、只读保证与新输出契约，不因文本与历史夹具不同而判定产品不合格

### Requirement: Isolated acceptance and resource evidence
自动验收 SHALL 使用临时数据、假核心、假服务及显式测试控制器，不连接默认生产端口或修改真实代理。发布 SHALL 包含后台、双客户端、调度和资源使用的验收记录；环境阻止 socket 测试 SHALL 报告为未完成验证。

#### Scenario: Missing test endpoint
- **WHEN** 测试控制器未配置或无法创建
- **THEN** 验收明确失败或标注环境阻塞，不回退到 `127.0.0.1:9090`、真实服务或真实用户目录

#### Scenario: Planning-only request
- **WHEN** 用户仅请求生成此 change 的规划产物
- **THEN** 仅写规划文件，不执行实现、发布、真实服务安装或生产迁移
