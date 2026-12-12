# daemon-control Specification

## Purpose
让 CLI、TUI 和定时任务通过同一个本地管理后台执行操作，统一协调配置写入和任务结果；客户端断开不丢失已接受的维护任务，后台故障时能明确呈现恢复状态，同时保持 Mihomo 独立提供代理服务。

## Requirements

### Requirement: Authenticated local control
系统 SHALL 通过受文件权限与认证保护的本地 Unix socket 提供管理接口，不监听管理 TCP 端口。普通 CLI/TUI SHALL 不直接修改托管业务文件或直接持有 Mihomo 控制器密钥。

#### Scenario: Unauthenticated request
- **WHEN** 请求缺少有效认证或来自无权访问实例的本地用户
- **THEN** 后台拒绝读取敏感状态和执行操作，不改变文件、计划或服务

#### Scenario: CLI and TUI share a mutation
- **WHEN** CLI 与 TUI 分别修改同一配置
- **THEN** 两者使用相同的校验、协调、提交与结果查询契约

### Requirement: Single owner and revision conflicts
每个托管实例 SHALL 仅有一个后台写入者。修改请求 SHALL 绑定预期状态版本，后台 SHALL 拒绝过期版本并保持只读查询可用，不静默覆盖其他客户端或定时任务已提交的结果。

#### Scenario: Concurrent owners
- **WHEN** 第二个后台尝试启动同一实例
- **THEN** 启动失败并报告已有实例，不移除第一个后台的锁或 socket

#### Scenario: Stale editor
- **WHEN** 用户保存编辑时，该配置已被另一操作修改
- **THEN** 返回版本冲突和当前版本，原编辑不被自动重新应用

### Requirement: Compatible protocol negotiation
客户端与后台 SHALL 在操作前核对协议主版本与能力。版本不兼容 SHALL 返回明确的升级或重启指引，不退回直接写盘或自行启动另一个后台。

#### Scenario: Older running daemon
- **WHEN** 更新后的 TUI 连接不支持所需能力的旧后台
- **THEN** 界面显示不兼容状态，保留版本查询和退出入口，不提交该操作

### Requirement: Durable operation identity
后台 SHALL 在接受维护任务前持久记录操作 ID、类型、对象及请求身份摘要，并提供阶段与终态查询。记录保留期间，重复 ID 和相同请求 SHALL 关联原操作，同 ID 的不同请求 SHALL 被拒绝。记录已过期的旧 ID SHALL 返回结果未知，不作为新操作重新执行。

#### Scenario: Reply lost after acceptance
- **WHEN** 更新订阅已被接受，但客户端未收到响应并使用同一 ID 查询或重提
- **THEN** 返回原操作及结果，不重复下载、应用配置或运行脚本

#### Scenario: Expired operation identity
- **WHEN** 客户端重提一个结果记录已经清理的旧操作 ID
- **THEN** 返回结果未知或已过期，不重新执行原维护任务，客户端不自动生成新 ID 重放

### Requirement: Accepted work survives client disconnect
已接受的刷新、脚本变更、配置应用和内核维护任务 SHALL 不因 TUI 退出或 SSH 断开而取消。显式取消 SHALL 只在安全阶段生效；已进入提交或恢复阶段的操作 SHALL 继续收敛并记录实际结果。

#### Scenario: Close TUI during refresh
- **WHEN** 订阅刷新已被后台接受后用户关闭 TUI
- **THEN** 后台继续处理，重新打开 TUI 可按操作 ID 查看结果

#### Scenario: Cancellation after commit starts
- **WHEN** 用户在配置提交阶段请求取消
- **THEN** 后台报告正在收尾，完成核对或恢复，不将取消意图显示为操作未发生

### Requirement: Interrupted mutation recovery
后台重启后 SHALL 核对未完成操作的持久提交证据，区分已完成、可恢复和需要人工处理，不盲目重放修改。无法确定运行态或恢复失败时 SHALL 阻止受影响实例继续修改并保留诊断与恢复材料。

#### Scenario: Crash after runtime publication
- **WHEN** 后台在新配置发布后、结果写回前退出并重新启动
- **THEN** 核对配置、状态版本和运行态后给出诚实结果，不重复执行覆写脚本来猜测上次是否成功

#### Scenario: Irrecoverable state
- **WHEN** 无法确认恢复磁盘或运行态
- **THEN** 状态为恢复待处理，读取、日志和诊断仍可用，自动刷新暂停且不声称回滚成功

### Requirement: Management lifecycle is independent of proxy lifecycle
关闭界面、停止或升级管理后台 SHALL 不主动停止、重启或重载 Mihomo。只有明确的内核操作或配置应用 SHALL 改变代理运行状态。

#### Scenario: Restart manager
- **WHEN** 管理后台单独重启且没有未完成的配置或内核事务
- **THEN** Mihomo 继续使用当前配置提供服务，其服务不被级联停止

### Requirement: Interactive TUI ensures external services
用户明确打开 external 实例的交互式 TUI 时，客户端 SHALL 确保实例的管理后台与 Mihomo 已启动并可用；只读命令 SHALL NOT 因状态查询而启动服务。

#### Scenario: TUI opens an inactive external instance
- **WHEN** 用户明确运行 `clashtui` 打开已设置的 external 实例，且该实例服务未运行
- **THEN** 客户端启动该实例的受管外部启动器，等待管理后台与 Mihomo 就绪后再打开 TUI

#### Scenario: TUI finds an orphan manager and stopped core
- **WHEN** 用户打开 external 实例时管理后台仍在线但 Mihomo 已停止，且启动器不再运行
- **THEN** 客户端通过受管启动器恢复成对服务，验证进程归属后关闭孤立管理后台并启动管理后台与 Mihomo

#### Scenario: Service startup fails
- **WHEN** TUI 启动或恢复服务失败
- **THEN** 客户端报告具体失败阶段和日志位置，不显示服务可用，也不启动重复进程

#### Scenario: Read-only command does not auto-start
- **WHEN** 用户运行 `status`、`help`、`version` 或默认 `doctor`
- **THEN** 命令仅报告当前状态，不启动或恢复管理后台或 Mihomo

### Requirement: Portable resident launcher
系统 SHALL 为没有受支持服务管理器的实例提供可由当前环境启动入口调用的前台常驻启动方式。该方式 SHALL 按固定实例路径避免重复后台，保持管理后台与 Mihomo 在 TUI/CLI 退出后运行，并在收到环境停止信号时有序处理子进程。

#### Scenario: Environment starts the instance
- **WHEN** 容器或其他 Linux 环境的启动入口调用该实例的常驻启动方式
- **THEN** 管理后台和 Mihomo 在当前用户与实例目录下启动，且可由 TUI/CLI 连接

#### Scenario: TUI exits
- **WHEN** 用户关闭 TUI 或结束一个 CLI 客户端
- **THEN** 已启动的后台和 Mihomo 继续运行，已接受的操作继续收敛

#### Scenario: Environment stops the instance
- **WHEN** 环境向前台常驻启动方式发送 `SIGTERM`
- **THEN** 启动器协调停止其拥有的进程并保留事务、配置与诊断结果，不触及其他实例或进程

#### Scenario: Startup entry runs twice
- **WHEN** 环境重复调用同一实例的启动入口
- **THEN** 系统发现已有实例所有者，不启动第二个管理后台或第二个 Mihomo 进程

### Requirement: Read-only state access
帮助、版本、本地状态查询和默认诊断 SHALL 不创建、修复业务数据，不运行覆写脚本、不探测公网、不自动启动后台或 Mihomo。后台不可达 SHALL 明确报告不可达；只读缓存 SHALL 标注来源和过期状态。只读状态 SHALL 包含核心运行状态与内核版本；内核版本 SHALL 由控制器读取并做长度与字符集约束，控制器不可达或版本不可读时 SHALL 返回空值并保持其余只读字段可用，SHALL NOT 因该次读取失败而拒绝整个只读响应或阻塞调用方。

#### Scenario: Query an uninitialized instance
- **WHEN** 对不存在的实例执行状态或默认诊断查询
- **THEN** 返回未初始化信息，不创建目录、服务、默认订阅或后台

#### Scenario: Core status is reported without a maintenance adapter
- **WHEN** 实例未装配核心维护适配器，但控制器可达
- **THEN** 只读状态仍返回核心运行状态与内核版本，不返回"无适配器"错误

#### Scenario: Controller unreachable
- **WHEN** 控制器在超时内不可达
- **THEN** 只读状态照常返回实例、配置与操作字段，同时把核心状态与版本标注为不可得，并在有界时间内结束

#### Scenario: Core version is bounded
- **WHEN** 控制器返回的版本字符串异常长或含控制字符
- **THEN** 只读状态截断或拒绝该值，不把原始内容直出到界面

### Requirement: Bounded background resources
后台 SHALL 限制并发、队列、日志、操作历史及订阅观察缓冲。无客户端时 SHALL 停止仅为界面提供的流量、连接、日志和延迟轮询；未决恢复记录 SHALL 不因历史清理而被删除。

#### Scenario: No clients remain
- **WHEN** 最后一个 CLI/TUI 观察者断开且没有显式探测任务
- **THEN** 仅保留调度、必要的恢复和低频健康检查，不持续测速、检测出口 IP 或拉取连接列表

#### Scenario: Retention limit reached
- **WHEN** 操作历史或日志达到配置的保留上限
- **THEN** 清理最旧的已完成记录或轮转日志，保留所有运行中操作与恢复所需文件
