# Design

## Context

动机与产品范围见 [proposal.md](proposal.md)。本设计以当前源码为起点，不把先前 Rust 审计结果当成现有实现事实。

| 已观察到的实现 | 对设计的影响 |
| --- | --- |
| `packages/clashtui/` 已是 TypeScript、Node.js >=22、Ink/React；Rust 源码已移除 | 不更换语言，不安排再次移除不存在的 Rust 源码 |
| `src/cli/model.ts` 主要是 profile/mode/service/update；更新在 `update-unsupported.ts` 中明确禁用 | 新用例与命令需要实际实现；不能把现有 update 入口视为已有更新能力 |
| `examples/mihomo-cli` 有 status/doctor/ip/speed/hook/TUN 等能力；speed 是组延迟测试 | 迁入常用操作，首版测速定义为 ms 延迟；吞吐测速不进入本 change |
| `tui/settings.ts` 直接 PATCH 运行态；`extensions/settings.ts` 是实例级脚本绑定 | 增加每配置持久设置和脚本绑定，运行态与保存状态分别表达 |
| `profile/apply.ts` 和 `extensions/deploy.ts` 已实现锁、预检、原子替换、恢复与有限运行态核对 | 提升现有事务能力，不创建互不一致的第二条发布路径 |
| `state.ts`、schema、templates 和服务页仍有 sing-box 分支；Linux 有 systemd/OpenRC 适配 | 将双内核兼容集中到导入器，保留已有 Linux 后端 |
| `docs/MEASUREMENTS.md` 只测了安装和磁盘体积 | 后台资源预算是新验收目标，不能引用安装体积证明常驻内存小 |
| 上一 change 的纯迁移要求保留 CLI 字节输出并排除 Shell 工具 | 本 change 明确新增行为并替代这些范围限制；文件保护与恢复保证仍有效 |

参考资料：Mihari 的[统一控制面和管理流程](https://github.com/mihari-proxy/mihari/blob/main/docs/architecture.md)、CqShell 的[Mihomo 工作台](https://github.com/ZyphrZero/CqShell/blob/main/docs/MIHOMO.md)、Topophany 的[证据与新鲜度表达](https://github.com/WhitenWhiten/topophany/blob/main/README.md)。借鉴产品行为和职责划分，不迁入其语言、整个框架或与本项目无关的功能。

## Goals / Non-Goals

**Goals:**

- 采用已确认的 B 方案：一个后台协调业务写入与调度，多个终端客户端只负责输入和展示。
- 以整套机场配置为切换单位，源、覆写、个人设置与刷新计划分别归属于稳定配置 ID。
- 接受的任务在客户端断线后继续；后台崩溃后能核对结果，不能用重复执行来猜测上次结果。
- 保持 Mihomo 独立运行；管理程序维护与核心维护具有不同服务边界。
- 将源码清理放在集中导入与新客户端验收之后，避免为了清理先删除必要的迁移能力。

**Non-Goals:**

- 第一版不提供 Web 网关、远程管理、多机器编排、多实例切换器、后台自动带宽测速或多地域网络监控。
- 不默认聚合多个机场，不新增链式代理编辑器；用户原有完整 Mihomo 原生配置仍可保留。
- 不定时升级内核，不自动升级程序包，不在无人确认时重启以应用 TUN 变化。
- 不新增 root helper 或把管理后台长期提权；不把本地信任脚本描述为沙箱执行。
- 不引入新的 UI 语言选择、8 套样式系统或项目重命名；延用现有语言与主题能力，优先落实常用操作。
- 本次规划和随后的代码实施都不等于已经授权执行本机生产切换。

## Decisions

### 1. 控制入口与进程边界

在 `src/daemon/` 装配持久状态、任务执行、调度和控制器；在 `src/application/` 定义共同用例，`src/ipc/` 提供客户端与传输。TUI 和普通 CLI 不导入写入实现；后台入口不导入 Ink/React。保留现有 HTTP、脚本和部署模块作为适配器。

普通业务请求只经过后台。首次初始化、服务注册和迁移前只读检查属于显式 `setup` 的安装边界；它们使用相同用例和锁，不成为后台运行期间的另一个业务写入者。普通 status/help/doctor 不隐式启动服务；只有显式 setup 或 daemon start 才启动管理程序。

Mihomo 使用独立 native 服务直接运行自己的二进制，不能成为 daemon 的子进程。服务定义不使用会使 core 随 manager 停止的 `PartOf`/`BindsTo` 关系；OpenRC 同样不设置级联停止。后台退出只取消尚未提交的准备工作并收尾已有事务，不发送 core stop。

选择理由：满足统一维护与后台任务需求，同时避免管理程序更新变成代理停机。此前讨论的无后台方案可以依赖 timer 完成功能，但不再作为第二条产品实现路径。

### 2. 本地 IPC 与授权

使用 Node 标准库在 Unix socket 上提供本地 HTTP/JSON v1，不新增公网服务或通用 RPC 框架。用户模式 socket 放在私有 `$XDG_RUNTIME_DIR/clashtui/<instance-id>/control.sock`；该变量不可用时使用实例私有 `run/`，并在启动时验证目录归属。绝对 socket 路径超过 Linux 限制时明确报错，不放宽权限或回退 TCP。

目录 0700、socket/token 0600；token 是实例用户持有的随机凭据，普通响应不含 Mihomo secret。后台取得长期 `flock` 所有权后才能判断并回收自身失效 socket；不能仅凭 PID 文件或 socket 存在与否杀进程、删锁。每个实例仅允许所属 OS 用户；第一版不提供共享用户组授权。

握手返回协议主版本、能力、后台版本、实例 ID 和状态 revision。请求体/响应体默认上限 4 MiB，列表分页，观察流有队列上限。修改携带 `operation_id`、`expected_revision` 与对象 ID；响应包含稳定错误码和操作状态。实例 ID 与配置 ID 不由显示名、IP 或凭据派生。

`unauthorized`、`protocol_mismatch`、`daemon_unavailable`、`revision_conflict`、`queue_full`、`needs_administration`、`recovery_required`、`outcome_unknown` 是必须区分的类别。通信超时不推断业务失败，不自动退回磁盘修改。

### 3. 服务用户与权限

默认 systemd 系统单元使用显式的实例所属非 root 用户运行 manager 与 core，使 SSH 注销不依赖交互会话；OpenRC 使用相同固定用户和实例路径。管理后台不改变用户的 linger 策略。可保留现有 user-service 范围，但设置界面必须说明其会话生命周期，不能承诺未经配置就注销后常驻。

注册系统服务由用户显式执行的安装流程完成，计划列出需管理员权限的文件和操作。后台内的服务操作使用固定二进制、固定已安装单元名和 `sudo -n`，不接密码、不使用 shell、不自动提权；管理员可按安装器输出配置只针对该 core 单元的精确授权，未配置则返回 `needs_administration`。本 change 不自动写入宽泛 sudoers 规则。

TUN 所需能力只赋予明确选择的 Mihomo 服务，不赋予 manager/Node。已有 root 核心迁移时在计划中核对目标用户和权限，不能把 root 身份顺带传给脚本。保留 shell-free 脚本执行和现有超时/回收能力；脚本始终以实例所属用户运行。

### 4. 标准目录与数据模型

保留显式实例根的选择入口：`--config-dir`、`CLASHTUI_CONFIG_DIR` 与现有 Linux 默认解析；新建默认 `~/.config/clashtui`。实例内部统一如下，路径必须在选定的规范根内：

| 位置 | 用途 |
| --- | --- |
| `instance.json` | schema v2、实例 ID/用户、固定服务标识、后端、托管端点；敏感凭据放私有文件 |
| `state/current.json` | 权威 revision、选定配置、应用状态、各配置元数据与有效版本引用、最近提交操作 ID |
| `profiles/<id>/sources/<revision>/` | 原始 YAML、源类型/获取元数据、必要本地源文件；不混入用户设置 |
| `profiles/<id>/assets/` | 按内容摘要保存的脚本、mixin、普通覆写版本 |
| `generations/<generation-id>/` | 已生成配置、资源映射与 manifest；正文不可变，原生 provider 缓存单独标注可变 |
| `runtime/current` | 仅由发布事务更新、且目标必须在 generations 内的受管链接 |
| `bin/versions/<identity>/`、`bin/current` | 验证后的 core 版本和受管活动链接，独立于 npm 安装路径 |
| `operations/`、`transactions/` | 有界结果记录、提交前日志、未决恢复材料 |
| `backups/migration/<id>/` | 原目录快照、服务状态及迁移计划，按显式保留策略处理 |
| `locks/`、`logs/`、`run/` | 不删除的 flock 文件、受限日志和运行时 IPC |

配置记录包括稳定 ID、显示名、source descriptor、源版本、覆写绑定、稀疏的个人设置、每组显式节点选择、schedule、last fetch/validation/apply 结果和 quota 元数据。name 可改；历史和计划按 ID 关联。未知元数据用 null/unknown，禁止把缺失配额解析为零。

`state/current.json` 是单一权威描述文件，避免分别覆盖多个散落设置后出现混合版本。profile 资产和 generation 在状态提交前完整写入并 fsync，失败资产不变成权威引用。状态变化带 revision，配置实际生效另带 generation；纯状态轮询不推进 revision。

### 5. 每配置覆写与生成顺序

固定顺序为：读取完整源，解析并隔离资源引用，应用该配置普通覆写，执行该配置脚本 v1，应用 mixin，应用用户显式保存的个人设置，最后强制实例控制端口、认证和受管路径约束，再运行 `mihomo -t`。

脚本与 mixin 的相对顺序不变。个人设置采用稀疏字段：没有显式保存时使用源及脚本结果；“恢复跟随配置”删除该字段，不伪造默认值。修改端口等实例级设置不属于机场脚本的权限范围。预览列出字段来源、最终优先级、结构计数与是否需要重启，不默认输出完整敏感 YAML。

导入脚本复制为托管内容版本，不永久执行用户选择的外部活动文件；源被改动需重新导入。允许两个配置绑定同一内容摘要，但绑定更新独立。保留协议 `{schemaVersion:1, profile:{name}, config}`；不要求现有脚本理解新 ID。既有超时默认 5 秒和输入/stdout 4 MiB 限制继续生效。

脚本依赖相对模块或资源时，允许显式导入其资源目录并保存有界内容清单，保留相对结构；不尝试通过静态分析猜全动态 import。必要依赖不能迁入或目标执行校验失败时阻止激活，列明原因并保留旧绑定，不能只复制入口 `.mjs` 后宣称迁移完成。

预览的“执行脚本”是显式动作，展示脚本可产生外部副作用；不运行脚本的预览只能展示未完整验证状态。其只读保证指工具不修改业务状态，不能保证受信任脚本对外部文件或网络无影响。

### 6. 发布事务与中断恢复

将 `extensions/deploy.ts` 的发布部分提升为 generation 发布适配，复用预检、健康核对、私有原子写入及结果分类。不能把新链接切换套在旧单文件覆盖外面，形成两个提交点不受同一事务控制。

准备下载可在全局写入闸门外有界执行，捕获配置 revision。脚本按任务上下文执行一次，其输出保存到私有准备区。进入提交时重新核对实例、源版本、脚本摘要与预期 revision；冲突丢弃候选，不拿迟到结果覆盖新编辑。

发布次序：

1. 获取稳定的实例配置发布 `flock`，再获取状态锁；保留“配置锁先于状态锁”的顺序。新格式使用根下稳定锁名，不能随 generation 改变。旧目录迁移检查仍使用原 live-file 锁协议。
2. 核对 live pointer/manifest 与准备时状态，写入并同步 journal：原 revision、目标描述、原/新 generation、操作 ID、恢复材料和拟执行服务动作。
3. 完成候选和必要资源的私有写入及预检。运行路径引用本 generation 的资源，不让候选预检或下载覆盖活动版本资源。
4. 在 journal 中记录发布阶段后，原子更新 runtime pointer，执行 reload 或用户明确允许的必要 restart，再核对 owned core 的 API/关键字段。
5. 原子替换 `state/current.json`，把配置引用、个人设置、应用状态和提交操作 ID 一起提交。原子 replace 是状态提交点；replace 后目录 fsync 失败属于 durability warning，不能声称磁盘未改变。
6. 保存结果、收尾 journal，再放开闸门；未决 journal 未收敛前不开始下一次修改。结果记录失败但权威状态已提交时，通过提交操作 ID 重建结果，不再次执行业务操作或回滚一个已确认提交。

发布失败时恢复原 pointer、状态和必要运行态，保留原 generation。沿用现有 `applied_confirmed`、`applied_unconfirmed`、`failed_unchanged`、`failed_disk_restored_runtime_unknown`、`failed_recovery_required` 分类；界面解释关键字段匹配只是有限证据。未确认应用用“已提交，运行态待核对”，不显示成完整验证成功。

核心停止时只保存经验证的目标和 `saved_pending_start`。定时刷新需要重启时保存新候选为 `pending_restart`，不更新活动 pointer，不自动重启。手动操作在提交前显示重启影响并要求该操作明确允许重启。

后台重启先做只读 journal 核对：已提交的记录重建结果；尚未发布的准备操作标记 interrupted；发布中但未提交的记录按旧材料恢复。恢复不运行脚本、不重新下载、不猜测成功。不能恢复时进入 `recovery_required`，保留当前代理和只读接口，暂停自动与手动业务写入。

### 7. 操作、调度与缓存归属

操作状态为 queued、running、succeeded、completed_unconfirmed、failed、cancelled、interrupted、recovery_required。阶段另列 fetching、rendering、validating、applying、recovering，不能把阶段当成功终态。accepted 前写持久记录；请求摘要包含规范化参数和预期版本，不保存明文 secret。相同 ID/请求关联原操作，不同请求拒绝。

握手提供持久的 ID epoch，客户端 ID 包含该 epoch 与随机部分。已知记录先查原结果；未知且 epoch 已过期的 ID 返回 `outcome_unknown`，不能当新任务接受。后台重启或淘汰记录时轮换 epoch，保留的操作仍可按原 ID 查询，以有界历史实现“旧请求不重放”，不无限保留墓碑。客户端只有在明确的新操作意图下才生成新 ID。

全实例提交并发为 1，准备下载并发为 2，排队上限 64；同配置同时只准备一个刷新。配置保存不等待慢下载占住写锁；保存后旧准备结果失效。客户端断开不取消已接受任务；显式取消在 preparing 阶段停止，committing/recovering 阶段只返回正在收尾。

远程配置默认六小时，允许五分钟至七天并可关闭；本地文件默认关闭，手动重新导入/刷新可用。第一次远程获取成功后开始计时；失败退避按 1、2、4…分钟至最多一小时，附有界抖动，不改变持久配置的原间隔。最近一次尝试、最近一次成功获取和最近应用分别记录。

新远程配置默认下载策略为 auto；旧数据导入时原 `update_with_proxy=true/false` 分别映射为 proxy/direct，不静默改变既有网络路径。更改策略作为独立保存项进入 revision 与设置摘要。

重启时读取持久 due time，对过期配置每个只排一个任务；重新开启或改变 URL/间隔会失效旧 due token 与重试等待。准备使用单调时间预算，持久到期使用 UTC，时钟跳变不会补跑所有错过周期。下载任务总预算 120 秒，单次传输最多 30 秒，网络回退和恢复使用有界预算。

完整订阅源由后台调度；原生 URL provider 的 interval 继续由 Mihomo 管理。后台不定期覆盖其活动缓存。生成下一版本时只向新 generation 放置隔离的有效缓存/必要下载；从活动可变缓存取快照时必须完整读取、验证并检测变化，不能使用可写硬链接。全量订阅、原生 provider 与只读节点观察在 UI 中分别命名。

### 8. 测速、出口和诊断

延迟测试默认并发 5，可设 1–20；单节点默认 5 秒，一批任务最长 120 秒，超时后剩余项为未完成。以 profile ID、generation、来源类型/provider、组及节点识别请求，不能只按名称去重。现有 controller client 的普通/组测试可复用；补齐 provider 精确端点，无法精确定位时明确拒绝该项。测速不会选择最快节点；用户选择只能作用于可手动选择的组，并读回与保存该配置选择。

出口 IP 通过现有显式 HTTP/mixed 代理传输实现，不启动 curl 或把凭据放进 argv。沿用现有 IP 探测来源的适配边界，配置中显式列出来源/目标；每次传输 10 秒、正文 16 KiB、最多两来源，解析合法 IP。同配置/generation/出口选择下的有效结果缓存五分钟；仅显示缓存不触发网络，用户明确检测时才请求。发生配置、模式或相关选择变化即标过期，在途结果仍归原配置版本。

规则模式只声称“访问该目标时测得的出口”，不声称整机所有流量出口相同。不解析机场节点名猜 IP/地区，不因第一个来源失败偷偷用 direct 替代。可选直连对照清除代理环境变量，但注明 TUN/系统路由可能仍接管请求。

默认 doctor 只读检查实例与服务关联、计划、关键配置字段、上次结果与恢复材料，不重新跑脚本或访问公网。`--network` 或“检测出口”是独立用户操作。服务 running、API 可达、候选关键字段匹配和代理目标请求成功分别展示，不合并成无证据的绿色总状态。

### 9. CLI 与 TUI 的具体落点

复用现有命令模型扩展，而不另加命令解析依赖。以下是首版命令族契约；现有 `profile select -n`、`profile update`、`mode`、`service` 保留映射，mode 设置改为持久用例：

| 命令族 | 首版操作 |
| --- | --- |
| `daemon` | run、start、stop、restart、status；注册/注销属于显式 setup 管理边界 |
| `setup` | new、migrate plan/apply、service install/remove；仅这些入口允许显式引导服务注册 |
| `profile` | add、import、list、show、select、update、remove、plan |
| `profile schedule` | show、set、disable |
| `profile override` | list、import、use、disable、preview；含 mixin/普通覆写入口 |
| `settings`、`mode` | 显示、保存或恢复跟随配置；支持明确的 profile 参数 |
| `proxy` | list、test、select，test 支持 node/group 范围 |
| `status`、`ip`、`doctor` | 状态、显式出口刷新/直连对照、只读诊断/显式网络检查 |
| `operations` | list、show、wait、cancel |
| `core`、`service` | core status/install/update/rollback；核心服务 start/stop/restart/status |

修改命令默认接受后等待终态，提供 `--no-wait` 返回操作 ID；`--json` stdout 始终是单个 schema v1 envelope，进度去 stderr 或事件流。退出 0 表示查询/接受成功或确认完成，1 为已知业务失败，2 为参数错误，3 为结果待核对，4 为权限/版本/后台不可用；必须同时读取 `state` 区分 accepted 与 succeeded，不能仅以退出码推断已应用。

TUI 采用总览、配置、节点、连接、日志、活动、系统七个主视图。覆写与计划在配置详情直接进入；诊断在活动/系统可达，服务和实例设置在系统页。页面、视觉和组件规则按下列 9.1–9.6 实施，不由各页面分别决定交互；保留现有语言与主题，不引入新的 UI 框架。

#### 9.1 参考项目与采用范围

| 参考 | 采用的 UI 规则 | 在本项目中的落点 |
| --- | --- | --- |
| [Mihari](https://github.com/mihari-proxy/mihari/blob/main/README.md) | 主要视觉参考；聚焦的总览卡片、分组节点卡片、当前使用标记与明确操作反馈 | 总览、节点、分类系统设置；保持本 change 的手动测速策略，不因照搬界面引入自动测速 |
| [CqShell](https://github.com/ZyphrZero/CqShell/blob/main/README.md) | 收起导航、窄屏重排、命令搜索、底部上下文动作 | 统一外壳、Ctrl+K 命令入口和 SSH 小窗口；不移植其全部样式/动效系统 |
| [Topophany](https://github.com/WhitenWhiten/topophany/blob/main/README.md) | 结果与新鲜度分开表达，错误可展开看证据 | IP 检测时间、旧快照、未知、待处理与诊断摘要 |
| [Lazygit](https://github.com/jesseduffield/lazygit) | 分栏操作和清楚的键盘焦点 | 配置列表/详情联动、面板切换和弹层退出后恢复焦点 |

参考项目的 Go/Rust 组件不直接嵌入 Ink；复用其交互约定，并用当前 TypeScript 组件实现。第一版保持统一的终端原生视觉，重点是信息层次与操作确定性。

#### 9.2 外壳与三档布局

统一外壳包含固定的当前实例/机场摘要、导航、主内容及底部动作栏。布局按实际终端列数和行数重新计算，不把字符 `.length` 当显示宽度。

| 终端 | 布局规则 | 基线 |
| --- | --- | --- |
| 宽度至少 120 列，且高度足够 | 侧栏约 18 列；配置列表与详情双栏；节点区按可用宽度排 2–3 列卡片 | 120×36 |
| 宽度 80–119 列 | 收起侧栏为紧凑导航，主内容优先；配置详情可全宽，节点转紧凑行列表 | 80×24 |
| 宽度 60–79 列 | 单栏；导航以抽屉/选择器打开；配置列表与详情往返，动作栏只保留当前主要操作和更多入口 | 60×18 |

高度不足时主内容滚动，标题/状态和主要动作尽量保留；小于 60×18 显示终端尺寸提示并保留当前路由、对象与草稿，仍可退出，不在被裁掉的页面上提交修改。缩放只影响展示，不触发后台重载或重新测试。

#### 9.3 每页内容和主要动作

| 页面 | 内容安排 | 直接可达的动作 |
| --- | --- | --- |
| 总览 | 机场/模式/TUN、后台与 core 状态、当前出口及检测时间、刷新计划、最近问题；只在观察期间显示必要流量摘要 | 测速、刷新当前机场、切换配置、检测出口、进入覆写 |
| 配置 | 列表显示正在使用/已选待启动、最近结果与计划；详情显示源类型、配额、覆写、最近/下次刷新；窄屏为列表与详情两级 | 使用这套配置、刷新、改计划、更换/停用脚本、预览、删除未使用项 |
| 节点 | 组选择与过滤在上，卡片或行列表在中；名称最多两行，协议、延迟/失败、正在使用标记固定可见；完整名称可展开 | 单项/组测速、排序、定位当前节点、显式选择 |
| 连接 | 复用过滤/排序与连接详情，展示规则、代理链和速率；长详情单独展开 | 查看详情、关闭单条或明确关闭全部 |
| 日志 | 级别/过滤、时间与内容；有界滚动，明确暂停、旧内容和丢弃条数 | 暂停、恢复、搜索、清空当前视图 |
| 活动 | 操作列表与阶段/耗时/结果；选择后展开错误摘要和恢复信息 | 查看原操作、刷新状态、显式取消可取消任务、进入诊断 |
| 系统 | 分类呈现实例、核心、服务、端口和全局设置；持久/运行状态分开 | core 安装/更新/回滚、服务操作、诊断、必要重启应用 |

焦点在列表中移动只浏览。节点的 Enter 可以是明确选择动作，但自动组不提供伪选择；配置详情中“使用这套配置”与“仅编辑”分开。普通可重载操作无需额外弹一层相同确认，需要重启或删除等影响才显示对应确认。

脚本弹层显示目标机场、当前绑定和可选的托管版本，提供“导入本地脚本”“预览”“应用”“取消”；编辑计划用同一表单约定。使用可读名称和导入时间，摘要与真实路径只在详情中按需显示。草稿、已保存、已生效分别标识，避免把点选一个脚本等同于已经应用。

#### 9.4 主题、焦点与反馈

在现有 theme 基础上定义语义角色：canvas、surface、border、text、muted、accent、focus、active、success、warning、error、unknown。默认继承终端背景，沿用青绿强调，焦点可用青色边框，正在使用项用蓝色标记及文字；成功/警告/错误采用一致语义。颜色可回落 ANSI 基础色，标记可回落普通字符，不依赖 Nerd Font、背景贴图或整屏装饰边框。

焦点、编辑草稿和实际使用状态是三个不同值。列表按稳定对象 ID 保存焦点与视口，排序后不按旧索引切换对象；对象消失则提示。长中文、宽字符及组合字符按显示宽度截断/换行，完整值在详情可读。

只有当前焦点所有者响应输入。主视图 `1–7` 切页、Tab/Shift+Tab 切面板、方向键或 j/k 移动、`/` 当前列表过滤、Ctrl+K 全局命令、`?` 上下文帮助。表单/搜索输入时普通字符不触发全局命令；弹层中的 Enter/Tab/Esc 不穿透背景，关闭后回到触发位置。已有编辑弹层不再叠开全局命令搜索。

底部动作栏使用统一命令注册表，与搜索和按钮调用同一用例。未知进度只显示阶段、耗时或 spinner，不能编造百分比；已知总数才显示完成比例。首次加载、空态、离线、失败、旧快照、等待重启各有简短说明与可用下一步。重复触发等待中的动作关联原操作 ID；Esc 关闭进度详情不取消后台任务。状态动画只在可见 UI 中运行，支持静态提示，不新增后台动画或高频公网刷新。

#### 9.5 组件选择与兼容性关口

| 层次 | 选择 | 接入规则 |
| --- | --- | --- |
| 渲染/布局/输入 | 现有 Ink/React 的 Box、Text、输入与焦点能力 | 保持 Ink 8 / React 19；统一入口管理焦点和终端恢复 |
| 基础表单与反馈 | 优先验证 [`@inkjs/ui`](https://github.com/vadimdemedes/ink-ui) 的 TextInput、Select、ConfirmInput、Spinner、ProgressBar、Badge、Alert | 调研时其 [peer 要求](https://github.com/vadimdemedes/ink-ui/blob/main/package.json)为 Ink >=5；版本范围覆盖不等于全屏实测，先验证再选择实际使用的组件 |
| 业务组件 | 在 `tui/components/` 统一封装 AppShell、Panel/StatusBadge、ProfileWorkspace、ProxyCard/List、ScriptPicker、ActionBar、OperationDetails | 明确状态/动作接口，页面不重复实现快捷键、反馈和状态样式；业务组件不直接写文件或调 controller |
| 长列表视口 | 在已有列表能力上统一封装有界视口，按需评估额外库 | [`ink-virtual-list`](https://github.com/archcorsair/ink-virtual-list/blob/main/package.json) 调研时仅声明 Ink 6/7，暂不选为 Ink 8 依赖；不得用忽略 peer 错误代替验证 |

先完成一个隔离的全屏可行性样例：嵌套 Select/输入框、滚动、弹层、中文和 resize。验证输入不抢占、值可控、Tab/Enter/Esc 语义、theme 覆盖、信号退出和非 TTY 输出，并在包声明的 Node 基线运行。通过后锁定候选版本并记录实际采用项；失败的控件用相同接口的 Ink 封装替代，不更换技术栈、不影响 daemon 依赖树。

#### 9.6 UI 验收产物

用固定两机场、长节点名、1000 节点、可控时间和假后台，在三档基线捕获真实 Ink/PTY 渲染帧，产物保留 ANSI/纯文本基线及供人工查看的渲染预览。预览不得由另写一套 HTML 布局冒充实际 TUI，也不读取用户配置或触发真实网络。

总览、配置详情、节点、脚本弹层、活动进度必须有代表性帧；状态覆盖加载、空数据、正在使用/焦点、超时、过期、离线、失败和待重启。PTY 场景验证缩放不丢草稿、中文对齐、弹层按键不穿透、排序保留焦点、列表可视渲染有界及退出恢复。新增视觉基线需要人工核对信息层次、当前状态和动作可达性，不能只更新快照让测试通过。

UI 规范与组件采用记录在实施阶段写入 `docs/UI-CONVENTIONS.md`，由 `TUI-GUIDE.md` 链接；本轮仅把上述规则纳入 OpenSpec，不创建 UI 实现或伪原型。

`examples/mihomo-cli` 最终只保留参数转发或明确退役提示，不能保留直接控制器写入、awk 改配置或独立锁顺序。status/ip/doctor/speed/sub/hook/TUN 的常用调用映射写进迁移文档；旧二进制不读写新格式。

### 10. 安装、内核更新与迁移

管理程序保持 npm 包分发；包内提供 daemon 入口和两类 Linux 服务模板。core 的路径、版本和服务定义独立于 npm 全局安装目录，更新或卸载 Node 包不能把 native core 的 ExecStart 目标一并删掉。

核心从确认的官方发布元数据选择 Linux/CPU 资产，默认 stable；只有明确切换才用 alpha。先取得并核对可信摘要、限制解压对象/大小，再在私有版本目录运行 `-v` 核对身份并对当前有效配置执行 `-t`。缺少可信摘要时拒绝在线替换；已有本地 core 可以按明确的本地导入计划继续使用，但来源标为 local，不补造“官方校验通过”记录。

更新持有与配置发布相同的闸门，在 journal 中绑定原/新 bin 指针和对应配置；替换完成后只重启核心服务并健康核对。失败恢复旧 bin 和配套已知可用 generation。alpha 显示可执行文件实际身份，不能把滚动 release tag 当作内核版本。程序包更新后只有 manager 独立重启与协议核对，不升级 core。

新建使用同一目录和服务机制，初始化默认不开 TUN、不修改系统代理或 shell 环境；没有可用订阅时清楚显示未配置，不借默认直连配置冒充机场可用。

迁移采用计划与执行两阶段：识别源 core/服务、读取 source+DB+override+模板+资源闭包、记录身份/哈希/权限和原 active/enabled 状态、准备目标并验证，再在明确执行时短暂切换服务。相对路径按原文件真实基目录解析，复制必要文件并改写目标路径；不保持指向旧目录的隐含依赖，不删除原目录。未知外部引用先阻塞并给出清单，不能省略后继续。

旧全局 core override/script/mixin 作为各 Mihomo 配置的初始绑定快照导入，脚本同一内容可共享存储但无共享可变绑定；与托管端口冲突的字段在计划中展示。原来启用的信任脚本在迁移确认中明确列出。旧模板保留生成和参数信息，其已生成完整配置可直接迁入；Mihomo 生成器继续保留为兼容导入/高级工具，不能连同 sing-box 一起删除。

### 11. 资源与保留策略

这些是实施后的默认值与验收目标，不是已测得的 daemon 性能：

| 项目 | 首版默认/目标 |
| --- | --- |
| 无观察者时 | 无节点测速、出口探测、连接/流量/实时日志采集；必要本地健康观察最多每 30 秒一次 |
| 日志 | 每文件 10 MiB，最多三份，常规日志与 JSON 不保存原始配置/完整 URL/secret |
| 操作历史 | 已完成记录最多 1000 条或合计 10 MiB；运行中与未决 journal 不参与淘汰 |
| generation | 保留当前、最近已知可用、待处理及每配置最近三份；被恢复/运行引用的版本不清理 |
| 测试/观察缓冲 | 每客户端事件队列最多 256 项，慢消费者断开并可重连查询，不能无限累积 |
| 空闲验收 | 目标机同等 Linux x64 环境，两个缓存配置、无客户端、无到期任务，预热后采样五分钟；manager RSS ≤128 MiB，CPU 平均 ≤单核 0.5% |

RSS 使用完整进程常驻值，不拿 JS heap 或压缩包体积替代；脚本子进程、TUI 和 core 分别报告。再做 24 小时有界模拟工作负载或等效的定时器/历史压力验证，证明队列、历史与缓存不无限增长。预算不通过就记录失败并优化，不用删掉后台需求规避验收。

## Risks / Trade-offs

- **单后台增加故障点和常驻内存** → 核心独立服务；后台不加载 UI，限制观察与保留，独立测 RSS/CPU。
- **发布跨文件与运行态不是天然原子** → generation、权威状态提交点与 durable journal；每个崩溃阶段用隔离故障注入验证；不承诺无法证明的完整回滚。
- **脚本可能有外部副作用或依赖外部环境** → 托管版本、明确本地信任语义、所属用户执行；预览与恢复不冒称无副作用，恢复不重放脚本。
- **普通用户后台可能无法重启系统核心服务** → 安装时展示精确权限需求；固定 argv + 非交互失败，不让后台等密码或扩大脚本权限。
- **原生 provider 会改变其缓存** → 与后台源调度分工，隔离 generation 资源，校验快照，避免直接写活动缓存。
- **导入旧格式和外部引用容易漏数据** → 基于现有夹具扩充完整迁移矩阵；不清理源，未知项阻塞切换。
- **更新中的旧客户端/后台版本不一致** → IPC 主版本与能力握手，明确需要重启；协议错误不触发直接写盘降级。
- **通用 Ink 控件可能争抢焦点或与全屏生命周期冲突** → 先做当前版本的可行性样例，统一适配和焦点所有权；不兼容项使用同接口的本地控件，后台不引入 UI 依赖。
- **卡片、长名称与动态排序可能使窄屏难以操作** → 三档布局、可视项渲染、按稳定 ID 保留焦点；以真实终端帧和交互验收覆盖，不只评审静态配色。
- **这比单纯美化 TUI 范围大** → 按下面的交付顺序逐阶段验收，常用场景完成后再做扩展；Web 与额外运维功能不挤入首版。

## Migration Plan

1. 固定当前用户场景与旧数据夹具，新增规格对应的隔离验收矩阵。只整理计划，不触碰运行中的实例。
2. 实现 v2 状态、journal 和发布用例，验证纯临时目录中的成功、失败和重启恢复；保留现有发布保护。
3. 实现 daemon/IPC 和独立服务定义，验证认证、单例、断线、版本不兼容与核心独立运行。
4. 先接 CLI 的配置切换、计划、覆写、测速、ip/doctor，再让 TUI 消费同一接口；取消 Shell 直接写入。
5. 完成新装、已有配置导入、内核更新与回滚，在隔离环境验收两条入口及两个 Linux 服务后端。
6. 删除不维护的双内核/平台分支，更新 CLI 输出测试与当前文档；保留历史文档但标明其适用范围。
7. 从干净源码构建、打包、安装到临时 prefix，运行类型检查、业务测试、PTY、恢复、资源和包内容检查，再形成发布记录。
8. 生产实例迁移作为后续独立操作：先生成实际计划供用户核对，明确执行后再切换。代码实现通过测试不代表可以提前执行本机服务迁移。

回退有两层：新产品内部恢复上一 core/generation；产品版本回退则恢复迁移前一致的数据与服务快照。旧 Rust/旧 TypeScript 二进制均不直接操作 v2 数据。迁移尚未完成时保留原服务恢复路径，不能提前删除其定义或配置。

## Acceptance Map

| 主要验收场景 | 规格 | 证据 |
| --- | --- | --- |
| 两机场分别绑定脚本，切换及离线切换 | subscription-profiles、profile-overrides | 固定两套完整夹具、隔离资源及状态断言 |
| 自动刷新和手动编辑冲突；旧源迟到 | subscription-scheduling、daemon-control | 可控时钟与可延迟下载、revision 检查 |
| TUI 退出、SSH 式断线后刷新继续 | daemon-control、management-interface | 双客户端进程测试与重新连接查询同一操作 |
| 脚本失败、预检失败、重载失败及恢复失败 | profile-overrides、subscription-profiles | 复用既有失败夹具并覆盖 journal 的真实进程中断 |
| 管理服务重启而核心服务未变 | managed-mihomo-installation | 假服务 argv 审核及显式沙盒服务生命周期验收 |
| 节点超时/重名、切机场后测速迟到 | proxy-diagnostics | 假 controller/provider 端点，结果归属检查 |
| API 正常但代理失败、双 IP 来源不一致、TUN 对照 | proxy-diagnostics | 假代理与假 IP 来源，不访问公网 |
| 原路径/相对 provider/旧标签 DB 导入与切换失败 | managed-mihomo-installation、mihomo-only-maintenance | 临时源目录、假服务、状态与模式恢复断言 |
| UI 组件候选与全屏输入兼容 | management-interface | Ink 8 / React 19 可行性样例，嵌套表单/焦点/退出与采用记录 |
| 总览、配置双栏、节点卡片/列表和状态样式 | management-interface | 120×36、80×24、60×18 的真实 Ink 渲染帧及人工核对 |
| 弹层输入、缩放草稿、动态排序、长中文和大列表 | management-interface | 扩展现有 PTY harness，稳定对象身份及有界视口断言 |
| 新 TUI 常用流程、断线重连、信号退出 | management-interface | 全流程隔离 PTY，所有端点显式注入 |
| 后台包完整、Linux 两后端、资源与保留上限 | daemon-control、mihomo-only-maintenance | clean-prefix 包验收、命令适配测试、资源测量报告 |

所有自动测试对 live 配置根、默认生产 controller 和真实服务调用都 fail closed。不得因 fixture 启动失败回退 `127.0.0.1:9090`。需要真实 core 的自愿 smoke 也只在显式临时实例中运行，不连接本机生产服务。
