# Design

## Context

- 绑定只有一个入口：`OverrideService.bindingInputs(profileId, binding)` 把 `OverrideBinding` 的每个槽读成生成输入（脚本走 `entryPath` 指向的托管 `entry.mjs`）。调用点四处：`refresh.ts:267`（手动/定时刷新）、`profiles.ts:386`（`prepare`：导入与源替换）、`script-actions.ts:219`（预览，staging）、`script-actions.ts:355`（`applyBinding`）。
- `applyBinding` 与刷新都已经用 `publishGeneration({mutateState})` 在**同一次**状态提交里写业务字段（`withBinding` / 刷新的 metadata+schedule）。所以"绑定跟随新资产"不需要额外事务。
- 资产是内容寻址的不可变副本：`profiles/<id>/assets/scripts/<assetId>/{entry.mjs,manifest.json}`，`assetId` 只由内容决定，因此同一内容反复登记不会产生新资产。
- 资产清单是"读出来直接 cast"（`readAsset` 只校验 `assetId` 字段），加可选字段对旧清单向后兼容。
- `state/current.json` 的解析器用 `expectObject(..., allowedKeys)` **拒绝未知键**，加字段会同时要求升 `schemaVersion` 并让旧二进制读不了新状态。
- 相关规格：`profile-overrides` 的 Managed script revisions（本变更修改）与 Transactional script changes（发布失败保留旧绑定，已有实现）。

## Goals / Non-Goals

**Goals:**

- 一次显式授权后，改了源文件在下一次生成时自动生效，且失败时旧配置完全不变。
- 跟随状态与漂移在无写入的前提下可见（CLI list、预览、TUI 提示）。
- 不动 `state/current.json` 结构，保证回滚到旧版本仍能读状态。

**Non-Goals:**

- 不做文件监视（无"保存即生效"，无 `fs.watch`、无 inotify）。
- 不把 follow 变成隐式默认；不自动为旧资产猜测源路径。
- 不改脚本协议、超时与输出限制，不给脚本加沙箱。

## Decisions

### D1. follow 策略存在 sidecar，而不是 state

新增 `profiles/<id>/assets/follow.json`：

```json
{ "schemaVersion": 1, "script": { "path": "/abs/pkg/override.mjs", "enabled": true,
  "enabledAt": "...", "digestAtImport": "sha256:..." } }
```

理由：state 的严格未知键校验会让新增字段同时要求 `schemaVersion` 升级，而状态升级意味着旧二进制（回滚路径、混跑会话）直接读不了状态——代价远大于收益。follow 是**生成输入策略**，不是业务权威状态；谁是当前生效版本仍由 `state.profiles[].override.assetId` 与 generation manifest 说话。备选（把 `follow` 放进 `OverrideBinding`）在评审里被明确否决。

### D2. 漂移解析只在生成前发生，且只有一个实现

`OverrideService` 增加 `resolveScriptInput(profileId, binding)` → `{ inputs, effectiveBinding, drift }`：

- `drift.kind` 为 `none | changed | unreadable`；`changed` 时先 `importAsset({origin})` 得到新 `assetId`，再用它替换 `effectiveBinding.scriptAssetId`。
- 摘要相同则完全不写盘（保持今天的行为）。

调用点：`refresh.ts` 的生成段、`profiles.ts.prepare`、`script-actions.applyBinding`。三处已经把 `mutateState` 交给 publish，因此只需把 `effectiveBinding` 交给各自的 `mutateState` 即可在同一次提交里落绑定。

备选（把解析塞进 `bindingInputs`）被否决：`bindingInputs` 也被**预览**使用，预览必须零写入。

### D3. 失败即回退到"什么都没发生"

- 生成失败（含脚本执行失败）：删除本次刚登记的资产（仅当它由这次 follow 解析创建且当前无引用），`mutateState` 不执行，旧绑定与 `runtime/current` 不变。
- 预检/发布失败：publish 已经是"未提交即回滚指针"的语义；资产保留（下一次刷新可能复用同一内容，且内容寻址不会重复占用），但**绑定不更新**。
- 源文件不可读：直接以 `source_unreadable` 报告生成失败，不回退到旧资产，因为静默回退会让用户以为改动已生效（spec 已固化这条）。

### D4. 预览用 draft 表达漂移，保持零写入

`ScriptActions.preview` 已支持 `draft: {bytes}`（route 现在从既有资产取字节）。follow 开启且漂移时改成从源文件读字节作为 draft，并在响应里加 `sourceChanged: true` / `sourcePath`（有界，不含订阅内容）。这样预览能回答"改完这次会不会过"，而不产生资产。未漂移时维持现有行为（用绑定资产）。

### D5. 资产数量有界

`resolveScriptInput` 在成功提交后清理该 profile 下的 follow 资产：保留 `effectiveBinding.scriptAssetId`（当前）与上一版（回滚/对照），删除其余由 follow 登记且未被 `saved`/`active` generation 引用的脚本资产。已绑定资产永不删除（spec 明确要求）。

### D6. 观察面

- `GET /v1/app/profiles/:id/overrides` 响应增加 `follow`（enabled、path、digestAtImport、currentDigest、drifted），不改变既有 `binding`/`assets` 字段。
- 新增路由 `POST /v1/app/profiles/:id/overrides/follow`（`{enabled, path?}`）；`enabled:true` 且无 `path` 时使用资产清单记录的 `origin.path`，没有则报 `invalid_request`。
- CLI：`override import --follow`、`override follow`、`override unfollow`；TUI：Profiles 页一个 follow 开关动作 + 漂移提示行。

## Risks / Trade-offs

- [后台刷新会执行磁盘上当前内容] → 仅在该 profile 显式开启 follow 后成立；开启/关闭都是一次可撤销的显式操作，TUI/CLI 文案必须写明"会在每次生成时执行该路径的当前内容"。
- [用户以为改完立刻生效] → 文档与 TUI 漂移提示都要写清"下次生成时生效（最长一个刷新周期），可手动 refresh"。
- [编辑器半保存状态被读取] → 只在生成时读一次完整文件；脚本输出仍要过 JSON 校验与 `<core> -t`，坏内容只导致失败并保留旧配置。
- [资产堆积] → D5 有界清理；内容寻址使相同内容不重复登记。
- [状态与 sidecar 不一致（手工删除 follow.json）] → 视为 follow 关闭；`state` 仍是权威，不影响已生效版本。

## Migration Plan

- 旧资产没有 `origin`：follow 无法建立，需先 `import --file <F>` 一次（proposal 已列为非目标）。
- 无 `schemaVersion` 变更、无状态迁移；部署 = 安装新版本 + 重启 manager（脚本与生成逻辑在 manager 进程内）。
- 回滚：删掉 `follow.json` 或卸回旧版本都安全——旧版本根本不读 sidecar，状态格式未变。

## Open Questions

_无。_
