# Design

## Context

See `proposal.md — Why`. Constraints that shape the approach:

- `GET /v1/app/status` 已经由 `models.ts:readStatus` 解析，TUI 在挂载与切换页面时都会读它；扩展它比新增 route 少一条客户端路径。
- activation plan 已包含 `coreState`（daemon 实测返回 `"running"`），但它与"当前配置的切换影响"绑定，按页加载；把它当状态来源就会出现首帧 `unknown`。
- `ControllerClient.version()`（`src/controller/client.ts:131`）已存在，无需新控制器调用路径。
- `classifyOutcome` 已计算 `message`（`outcome: …` / `state: …` / `verified: false` 的具体原因），只是调用方丢弃了它。
- `saved_pending_start` 既不是成功也不是失败：指针可能已切、内核尚未按新配置启动。

## Goals / Non-Goals

**Goals**

- 状态只来自单一权威来源，且"加载中 / 不可得 / 未知"三者文案可辨。
- 反馈的措辞由判定结果决定，失败必带原因，未生效必须给下一步。
- 旧 daemon 缺字段时优雅降级。

**Non-Goals**

- 不引入新的状态 schema、不改 `state/current.json` 结构。
- 不让 TUI 直接访问控制器（保持 daemon 唯一持有密钥）。
- 不自动重启内核、不自动重试写操作。

## Decisions

### D1. 扩展 `GET /v1/app/status`，不新增 `/v1/app/runtime`

在既有 `instance`/`state`/`profiles` 之外加 `core: { state, version }`。

- **理由**：TUI 已经无条件读取 status；新增 route 需要新的加载时机与错误面，正是首帧 `unknown` 的成因。
- **备选（否决）**：把 core 折进 activation plan。plan 是按 profile 的，版本是全局的，职责不清。
- **代价**：status 增加一次控制器读取。用已有的有界超时；失败降级为 `null`，不影响其余字段。

### D2. 版本读取失败返回 `null` + 原因，而不是抛错或填 `unknown`

daemon 侧把"不可得"表达为空值；TUI 侧把 `null` 渲染为 `version: not reported`，把"字段不存在"（旧 daemon）渲染为同一文案。

- **理由**：`unknown` 现已同时表示"未加载"、"不可得"与"真的不知道"，三者无法区分。
- **备选（否决）**：daemon 回填 `'unknown'` 字符串。等于把缺失伪装成数据，客户端无法再区分。
- **代价**：新增一个文案分支与对应断言。

### D3. `core`/`mode`/`profile` 以 status 为准，plan 只描述影响

`overviewModel` / `systemModel` 的 `core.state`、`core.version`、`mode` 改由 status 输入；`ProfileDetailView` 继续来自 profile 详情。plan 传 `null` 时不再把状态降级为 `unknown`。

- **理由**：消除首帧假阴性；plan 失败时页面仍能显示真实运行状态。
- **备选（否决）**：在 plan 返回前显示骨架屏。掩盖问题而非修正来源。
- **代价**：需要把 status 的 core/mode 传进两个 model 的输入，测试 fixture 要补字段。

### D4. `invokeAction` 的文案由 verdict 决定，并区分三等语气

`success` → 成功文案；`warning` → `verdict.message`（含 `saved_pending_start` 的下一步）；`danger` → `verdict.message`，缺失时回退到动作标签 + 失败。

- **理由**：当前 `tone` 用 verdict、`text` 用成功文案，是本次"fail: profile switched"的直接成因。
- **备选（否决）**：只在 danger 时替换文案。warning 仍会说"成功"，同样误导。
- **代价**：需要为 `saved_pending_start` 在 `classifyOutcome` 增加一条 warning 分支（当前它落入 success）。

## Risks / Trade-offs

- [status 增加控制器读取会拖慢每次状态轮询] → 复用客户端既有超时；只在 status 缓存过期时读取，失败即空值，不重试。
- [控制器密钥/版本字符串泄漏到界面] → 版本做长度与字符集约束，只输出版本号本身，不含 URL、密钥或错误体。
- [旧 TUI 读取新 daemon] → 新字段可选，旧解析忽略，无破坏。
- [新 TUI 读取旧 daemon] → 缺 `core` 字段时显示 `not reported`，不显示 `unknown`；`plan.coreState` 仍可作回退，但需标记为回退来源。
- [把 pending_start 归为 warning 可能让真实失败显得温和] → warning 必须附下一步；daemon 报 `state: failed`/`verified:false` 时仍走 danger。

## Migration Plan

无数据迁移。发布顺序：daemon 先、TUI 后；反向组合由 D2/D3 的降级路径覆盖。回滚只需回退二进制，status 新增字段对旧客户端无影响。

## Open Questions

无阻塞项。以下可在 apply 阶段确定：

- status 里 `core.state` 的取值集合是否直接复用 `CoreState`（`running`/`stopped`/`recovering`/`unknown`）。
- 版本字符串的字符集与长度上限具体取值（建议 `[0-9A-Za-z.+-]{1,32}`）。
