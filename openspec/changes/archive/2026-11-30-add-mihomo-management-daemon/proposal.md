# Proposal

## Why

TypeScript CLI/TUI 迁移已经完成，但常用的测速、定时刷新订阅、更换覆写脚本和查看出口 IP 仍分散在界面、CLI 与 `examples/mihomo-cli` 中，配置修改也存在仅影响运行态的入口。项目需要面向 Linux/Mihomo 收敛为一套完整管理工具，由常驻后台统一维护操作、订阅计划和持久设置，让每个机场的一整套配置能够独立使用和切换。

## What Changes

- 新增轻量 TypeScript 管理守护进程；CLI/TUI 经认证的本地 Unix socket 调用共同用例，后台是托管业务状态的唯一写入者。Mihomo 继续由独立服务运行，管理后台退出或升级不停止代理。
- 增加新建托管实例、迁移已有 Mihomo、手动内核安装/更新/回滚流程；迁移后统一目录与服务，保留迁移前的恢复材料。
- 按完整配置管理多个机场：各自的原始订阅、provider 缓存、覆写脚本、mixin、使用设置和刷新计划相互隔离；一次启用一套，不默认汇总多个机场节点。
- 新增每配置的定时刷新、直连/代理下载策略、失败退避、离线缓存及结果记录；刷新当前配置与手动应用共用预检和恢复流程。
- 新增覆写脚本导入、绑定、替换、启停和预览；保存个人设置时明确区分已保存、已生效、待启动及恢复待处理。
- 提供有界并发节点延迟测试、按需出口 IP 检测及只读诊断，标记来源、检测时间、配置身份和过期结果；本期测速明确以毫秒表示延迟，不宣称下载吞吐速度。
- 围绕总览、完整配置切换、节点测速、覆写、操作记录组织 TUI，并补齐结构化 CLI；保留连接和日志能力，集中复用现有实现。
- 将 UI 参考落实为页面与组件规划：以 Mihari 的总览/节点卡片为主要视觉参考，结合 CqShell 的导航与窄屏交互、Topophany 的状态新鲜度、Lazygit 的分栏和焦点操作；明确三档布局、统一语义样式、弹窗/动作栏及渲染验收。延续 Ink，优先验证 `@inkjs/ui` 基础组件，业务卡片和列表统一封装。
- **BREAKING**：退役 sing-box 运行分支、双内核切换和不维护的 Windows/macOS 服务适配；Linux 继续保留现有 systemd/OpenRC 后端，新建默认 systemd。旧数据集中经一次性导入器迁入版本化格式，不承诺新数据可由旧二进制读写，也不再冻结旧 Rust 帮助文本的逐字节行为。
- **BREAKING**：退休独立 Shell 写入路径；`mihomo-cli` 的常用能力迁入 TypeScript，保留的兼容入口只能转发到新 CLI。

## Capabilities

### New Capabilities

- `daemon-control`: 管理后台、本地控制协议、操作队列、持久操作结果、恢复与资源边界。
- `managed-mihomo-installation`: 新建与迁移入口、统一目录和独立服务、可信内核安装更新回滚及卸载边界。
- `subscription-profiles`: 完整订阅的导入、独立缓存、切换、元数据、个人设置与配置发布事务。
- `subscription-scheduling`: 每配置刷新计划、重启后到期处理、下载策略、退避及并发冲突处理。
- `profile-overrides`: 每配置覆写脚本与 mixin 的管理、预览、阶段顺序和失败保留。
- `proxy-diagnostics`: 手动节点延迟测试、出口 IP、证据新鲜度及只读健康检查。
- `management-interface`: 以常用操作为中心的 CLI/TUI、自适应布局、统一状态与焦点、搜索/弹窗、离线和断线反馈及兼容入口。
- `mihomo-only-maintenance`: 单内核维护范围、旧格式导入边界、旧入口退役及发布验收。

### Modified Capabilities

无。当前 `openspec/specs/` 无主规格；已归档的 TypeScript 迁移是 `skip_specs` 的实现迁移。本提案明确开始新增产品行为，替代该迁移“保持原有功能范围”的限制，但保留其文件保护、锁、预检和诚实恢复结果等保证。

## Impact

- 保持 `packages/clashtui/`、TypeScript、Node.js >=22、Ink/React 的技术路线；守护进程入口不加载 Ink/React。
- UI 新依赖必须先通过当前 Ink 8/React 19 和全屏终端验证；组件兼容性验证前不把候选库标记为已采用，不为引用组件降级现有技术栈。
- 新增 daemon、IPC client、用例层、版本化状态/操作日志、scheduler、安装迁移及探测模块；重整 `src/{cli,tui,profile,config,controller,extensions,service}/`。
- 复用 `profile/apply.ts`、部署/校验/锁、HTTP 传输和脚本协议；扩展多文件发布与中断恢复，避免另写一套配置应用逻辑。
- 调整数据库/配置存储、Linux 安装包与 systemd/OpenRC 服务定义、CLI help/completion、PTY 验收、旧数据夹具和当前文档；历史归档保持事实记录。
- 参考 Mihari 的完整管理流程、统一控制面和 TUI，CqShell 的常用操作组织，Topophany 的证据与新鲜度表达，以及 Lazygit 的分栏/键盘操作；不引入其实现语言、通用运维模块、多地域监控或第一版 Web 网关。
- 此 change 只生成规划文件。后续实施与本机生产实例迁移分别执行，自动验收全部使用临时目录、假核心、假服务和显式测试控制器。
