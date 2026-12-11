# Proposal

## Why

`profile-overrides` 的 Preview 要求写明"在临时区生成和**校验**结果"，但 v2 daemon 从未把内核校验器接入预览路径：`AppRouter` 与 `RefreshScheduler` 的 `deps.validate` 都是可选依赖，而 `production.ts` 在生产装配里**一个都没提供**。结果是 `override preview --run-script` 结构与数量都对、`validated` 却恒为 `false`，用户在执行脚本的预览里看不到"这个候选能不能被内核接受"，只能绑定后再靠一次真实 reload 去试错。这是已生效规格的违约，也让"预检"这个动作名不副实。

现在修的原因：用户已把某套订阅设为每 1 小时自动刷新，脚本随订阅反复重跑；绑定前的诚实预检从"可有可无"变成日常动作。

## What Changes

- 生产装配把已有的 `<core> -t` 校验实现（`validateCandidateFile`，经 `createMihomoPublishRuntime().check` 复用同一份 callbacks）注入 `createApplicationRouter` 的 `deps.validate` 与 `RefreshScheduler` 的 `deps.validate`，不再让两个可选依赖悬空。
- `override preview --run-script` 真正执行候选预检：`validated` 反映 `<core> -t` 的实际结果；校验失败时预览**失败**并给出内核诊断，而不是返回一个看起来成功的摘要。
- 报告措辞诚实：未运行脚本、未装配校验器或校验器不可用时，`fullyValidated` 为 `false`，并明确写出"未进行内核预检"，不出现任何"预检通过"的暗示。CLI 人类输出与 TUI 详情对话框同步该措辞。
- 刷新路径复用同一校验器在发布前 fail-fast（`validation_failed`，保持既有失败语义与旧配置不变），与 publish 的内核预检形成同源证据；publish 的既有门槛不变。

## Capabilities

### New Capabilities

_无。这是既有规格的履约修复，不引入新能力。_

### Modified Capabilities

- `profile-overrides`: 收紧 `Preview reports candidate and effects honestly`——预览执行脚本时 SHALL 用当前托管内核做候选预检并如实报告该证据；无法校验时 SHALL 明确标注未预检，SHALL NOT 以"通过"措辞呈现。

## Impact

- 代码：`packages/clashtui/src/daemon/production.ts`（装配 `deps.validate`）、`src/daemon/app-router.ts`（已有可选依赖，无需改形状）、`src/application/refresh.ts`（既有 validate 阶段生效）、`src/tui/app/models.ts`（预览文案）、`src/cli`（人类输出）。
- 契约：`override preview` 响应字段不变，但 `validated` / `fullyValidated` 的取值语义收紧为"真实内核实证"。
- 状态与迁移：无状态文件格式变更，无 `schemaVersion` 变化。
- 运维：预览会多花一次 `mihomo -t`（有界 30 s 超时，隔离临时目录，不改活动配置）。
- 非目标：不改脚本协议、不改绑定/发布事务、不做脚本沙箱。
