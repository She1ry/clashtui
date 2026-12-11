# Tasks

## 1. 装配校验器

- [x] 1.1 在 `src/daemon/production.ts` 把 `runtime.check` 作为 `validate` 注入 `createApplicationRouter` 的 deps，并用一个 router 级测试断言 `override preview --run-script` 的 `validated` 变为真（可用假内核二进制让 `-t` 直接成功）
- [x] 1.2 在 `src/daemon/production.ts` 把同一个 `validate` 注入 `RefreshScheduler` 的 deps，并验证自动刷新在候选校验失败时以 `validation_failed` 结束且不改变已生效配置
- [x] 1.3 加一个回归测试断言生产装配产出的 application 确实携带 validate（参照 `test/daemon-core-version.test.mjs` 的装配断言风格），防止再次把可选依赖悬空

## 2. 预览的诚实语义

- [x] 2.1 `ScriptActions.preview` 在内核预检失败时抛错并清理 staging，验证预览失败响应带内核诊断且状态 revision、绑定与 `runtime/current` 均未变化
- [x] 2.2 保留并测试"未装配校验器"路径：裸 router 下 `validated`/`fullyValidated` 为假，`note` 明确写出未做内核预检；测试同时区分"未装配"与"校验失败"两种情况
- [x] 2.3 断言 `runScript:false` 与"没有绑定脚本"两种情形下 `fullyValidated` 的取值符合 design D3，且任何情况下都不出现把未预检表述为通过的文案

## 3. 展示层文案

- [x] 3.1 更新 `src/tui/app/models.ts` 的 `overridePreviewText`，把"脚本已执行/内核已预检/完全校验"三项分开展示，验证 TUI 预览对话框在三档终端下都能看到未预检提示
- [x] 3.2 更新 CLI 人类输出中对 `preview` 的摘要（校验状态与失败原因），验证 `clashtui override --profile <ID> preview` 的通过/失败两种输出与 `--json` 结论一致
- [x] 3.3 在 `docs/CLI-USAGE.md` 与 `docs/TUI-GUIDE.md` 补齐 preview 的校验语义（含"未预检"如何表达），验证文档中的命令与按键与实际行为一致

## 4. 验收

- [x] 4.1 跑 `npm run typecheck` 与 `npm test`，确认全绿
- [x] 4.2 在隔离实例上用真内核跑一次 `override preview --run-script`（合法脚本 + 故意产出非法候选的脚本各一次），把两次的 `validated`、失败文案和"旧配置未变"作为验收证据记录
