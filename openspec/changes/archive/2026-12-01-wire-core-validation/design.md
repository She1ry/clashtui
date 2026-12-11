# Design

## Context

- 内核校验实现早已存在：`src/extensions/validate.ts` 的 `validateCandidateFile()` 用 `<core> -t -d <configDir> -f <path>` 在隔离临时目录里校验，30 s 超时、输出各 256 KiB 上限、shell-free。
- 发布路径**已经**复用它：`createMihomoPublishRuntime()` 的 `check` 就是 `createMihomoCallbacks().check`，`publish.ts` 第 3 步在切换指针前调用它，失败返回 `precheck_failed` + `failed_unchanged`。
- 未接线的只有两处**可选**依赖：`AppRouterDeps.validate`（供 `ScriptActions.preview` 与 `RefreshService`）和 `RefreshScheduler` 的 `deps.validate`。`production.ts` 构造这两个对象时都没提供它们，因此 `validated` 恒为假。
- 相关约束：preview 必须零副作用（不写活动配置、不改绑定、不动服务）；刷新已经沿用与发布一致的下载/校验/发布规则（`subscription-scheduling`），本变更不改变该顺序。

## Goals / Non-Goals

**Goals:**

- 让 `override preview --run-script` 的 `validated` / `fullyValidated` 成为内核实证，而不是恒假的占位。
- 校验器只有一份实现、一处配置来源（实例托管的内核二进制 + `runtime/` 配置目录）。
- 预览失败与刷新失败都保持"旧版本不变、状态不前进"的既有语义。

**Non-Goals:**

- 不改脚本协议、不改绑定事务、不改 publish 的提交顺序或门槛。
- 不给预览加沙箱；脚本仍是实例所属用户的受信本地代码。
- 不把校验结果持久化成 generation 字段（generation 格式保持不变）。

## Decisions

### D1. 复用 `createMihomoPublishRuntime()` 的 `check`，注册为 `deps.validate`

`production.ts` 里已有 `const runtime = createMihomoPublishRuntime({...})`，其 `check` 就是要的东西。把它同时传给：

- `createApplicationRouter(instanceRoot, { ...deps, validate: runtime.check })`
- `new RefreshScheduler(..., { runtime, validate: runtime.check, tickMs })`

理由：单一实现、单一 binPath/configDir 来源，签名 `(configPath: string) => Promise<void>` 与两处可选依赖完全一致，零改动即可用。备选方案是让两个服务自己去拼 binPath（重复配置、易漂移）或在路由器内部直接 import 校验器（把装配决策藏进 router，正是本次缺陷的成因），均否决。

### D2. 预览校验的作用对象是"已经写好的候选文件"

`ScriptActions.preview` 在临时 staging 目录里生成 `config.yaml` 后调用 `deps.validate(generation.configPath)`，与 publish 校验的是同一种产物。校验失败时保持现有 `catch` 语义：删除 staging 并抛出错误，让 route 返回失败，而不是返回一个 `validated:false` 的"成功"摘要。理由：预览存在的意义就是在绑定前拦住坏候选；把失败降级成字段值等于把判断责任推给用户。

### D3. `validated` / `fullyValidated` 的语义收敛为"实证"

- `validated`：本次预览确实跑过内核预检且通过。
- `fullyValidated`：`validated && (脚本已执行 || 没有绑定脚本)`。
- 未装配校验器（例如测试注入的裸 router）时保持 `false`，并在 `note` 里写明"未完成内核预检"——这条路径必须能被测试构造出来，否则"诚实降级"无法回归。

### D4. 失败原因进入既有错误通道，不新增响应字段

内核诊断摘要走 `ApplicationError` / `IpcClientError` 的消息（与 publish 的 `precheck_failed` 同风格），预览响应字段集合保持不变。理由：字段集合变动会牵动 CLI、TUI 与协议测试三处，而"失败就是失败"用错误表达最直接；展示层只需保证失败文案带内核诊断，不冒充成功。

### D5. 文案分层：CLI 人类输出、TUI 详情、`note`

TUI 的 `v` 预览固定 `runScript:false`，因此它天然拿不到"完全校验"。展示层必须把 `runs script: no` / `内核预检: 未执行` 放在显眼位置，而不是让 `fully validated: no` 单独承担歧义。

## Risks / Trade-offs

- [预览变慢：多一次 `mihomo -t`（本机约 0.2–1 s，最坏 30 s 超时）] → 仅预览执行脚本的路径承担该成本；超时有界，预览仍在临时目录内，不阻塞其他操作（daemon 操作队列按操作 ID 隔离）。
- [预览失败率上升：以前恒"成功"的摘要现在会失败] → 这是本变更的目的；失败文案必须给出内核诊断与"旧绑定未变"的说明，避免被读成"绑定已损坏"。
- [刷新路径新增一次预检，与 publish 的预检重复] → 保留重复：refresh 侧是 fail-fast（在慢速步骤与协调前就失败，结果记为 `validation_failed`），publish 侧是提交前的最后防线；两者同源同实现，重复调用不产生分歧。
- [测试里构造裸 router 会得到 `validated:false`] → 用测试显式区分"未装配"与"校验失败"，防止未来把恒假又当成正常。

## Migration Plan

- 无状态迁移：不改 `state/current.json`、generation 格式或 `schemaVersion`。
- 部署：安装新版本后重启 manager 使装配生效；core 不需要重启，因为预览与刷新都不触碰活动配置。
- 回滚：卸回旧版本即可，旧版本只是回到"恒 `validated:false`"，已发布配置不受影响。

## Open Questions

_无。_
