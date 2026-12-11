# Proposal

## Why

TUI 在三个地方把"不知道"当成"正常"显示，或在失败时显示成功文案，用户无法判断系统真实状态：

1. `core.version` 在两个 view model 里被**硬编码为 `null`**（`app/models.ts` 的 `overviewModel` 与 `systemModel`），因此 System 页的 `version:` 永远是 `unknown`，而 Overview 的「Traffic & Core」卡里名为 `core:` 的那一行取的正是版本号（`overview.ts:160`），于是整页看起来"core 都不认识"。daemon 侧其实具备读取能力：`ControllerClient.version()`（`GET /version`）已存在，但没有任何 app route 暴露它，`clashtui core status` 还会直接报 `no core maintenance adapter is assembled`。
2. Overview 的 `core`/`mode`/`profile` 三项来自 activation plan，而 plan 只在 `loadSelected()` 返回后才设置（`app.ts:354`、`379`）。首帧到 plan 到达之间，页面显示 `core: unknown · mode: unknown · profile: none`，与真实状态（daemon 在线、core running、profile 已应用）相反。
3. `invokeAction` 丢弃了 `classifyOutcome()` 的 `message`，只看 `tone`（`app.ts:595-599`）。任何 danger verdict 都会渲染成 `fail: <成功文案>` —— 实测订阅切换显示 `fail: profile switched`，而当次操作实际把指针切过去了，只是内核尚未按新配置启动。失败原因（`verified: false` / `state:` / `outcome:`）被完全吞掉。

后果不是审美问题：用户无法区分"daemon 不知道"、"还没加载"和"真的失败"，也无法看到失败原因。

## What Changes

- daemon 在只读状态里暴露真实的内核状态与版本：扩展 `GET /v1/app/status`（或等价只读 route）返回 `core: { state, version }`，版本经 `ControllerClient.version()` 读取并做 bounded 长度校验；控制器不可达时如实返回 `null` 而不是猜测。新增能力标识，使旧 TUI 不受影响。
- TUI 的 `overviewModel` / `systemModel` 改为从 status 读取 core 状态与版本；activation plan 只用于描述切换影响，不再兼任状态来源。首帧不再显示 `unknown`/`none`（status 在挂载时即读取）。
- `invokeAction` 在 verdict 非 success 时展示 `verdict.message`；把"已保存但需重启/启动"（`saved_pending_start`）归类为 warning，并给出可执行说明，而不是 danger + 成功文案。
- 状态字段缺失时，文案区分"未知"与"不适用"：内核版本不可得时显示 `version: not reported`，不伪装成 `unknown` 与真实未知同形。

不在本 change 范围内：不改配色、不改布局、不做 recovery 自动化、不自动重启内核、不改变任何写路径语义。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `management-interface`: 新增/收紧"状态显示必须与来源一致"的要求：可用数据不得被渲染为 `unknown`，加载中不得渲染为否定结论，失败反馈必须包含真实原因，状态来源与切换计划职责分离。
- `daemon-control`: 只读状态响应需暴露核心状态与版本（含不可得时的显式空值），且不得因控制器不可达而报错或阻塞读。

## Impact

- daemon：`src/daemon/app-router.ts`（status 载具与 `coreVersion` 依赖）、`src/daemon/production.ts`（用 `ControllerClient.version()` 装配，bounded）、`src/ipc/protocol.ts`（能力标识）。
- TUI：`src/tui/app/models.ts`（`readStatus`、`overviewModel`、`systemModel`）、`src/tui/app/app.ts`（`invokeAction`、`loadSelected`、`loadStatus`）。
- 测试：daemon 只读状态的新字段与控制器不可达分支；TUI 的 model 单测 + 首帧帧断言 + 反馈文案断言（danger 时不得出现成功文案）。
- 兼容性：返回新增可选字段，旧 TUI 忽略；新 TUI 在旧 daemon 上缺字段时显示"不可得"而非崩溃。无状态 schema 变化、无迁移。
- 依赖现有能力，不引入新依赖。
