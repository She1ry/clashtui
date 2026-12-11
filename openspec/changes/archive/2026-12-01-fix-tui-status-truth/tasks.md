# Tasks

## 1. daemon 只读状态暴露核心状态与版本

- [x] 1.1 在 `src/daemon/app-router.ts` 的只读 status 载具中增加 `core: { state, version }`，`state` 复用 `CoreState`，`version` 为 `string | null`；验证：新增 route 测试断言字段存在且类型符合。
- [x] 1.2 在 `src/daemon/production.ts` 装配 `coreVersion` 依赖：调用 `ControllerClient.version()`，施加 `[0-9A-Za-z.+-]{1,32}` 约束，越界或含非法字符时返回 `null`；验证：单测覆盖正常版本、超长版本、含控制字符三种输入。
- [x] 1.3 控制器不可达时不使整个只读响应失败：捕获错误、`version` 置 `null`、其余字段照常返回并在有界时间内结束；验证：用一个必然超时的 fake 控制器断言响应仍含 instance/state/profiles 且耗时受限。
- [x] 1.4 在 `src/ipc/protocol.ts` 增加能力标识，使新 TUI 可探测该字段；验证：能力数组包含新标识且旧字段不变。

## 2. TUI 以 status 为状态来源

- [x] 2.1 `src/tui/app/models.ts` 的 `readStatus` 解析 `core.state` / `core.version`，缺字段时置 `null`（区分旧 daemon）；验证：单测覆盖有字段、无字段、字段为 null 三种 payload。
- [x] 2.2 `overviewModel` / `systemModel` 改为从 status 输入取 `core.state`、`core.version`、`mode`，不再以 `plan?.coreState` 为主来源；`version` 不再硬编码 `null`；验证：单测断言传入 status 后 model 输出对应值与版本字符串。
- [x] 2.3 版本不可得时渲染 `version: not reported`，与真实未知区分；Overview 的「Traffic & Core」卡中 `core` 行显示同源数据；验证：帧断言中出现 `not reported` 且不出现该行的 `unknown`。
- [x] 2.4 首帧不再显示 `core: unknown` / `profile: none`：挂载后第一次渲染即用 status 数据，plan 未到时不影响状态；验证：120×36 首帧断言 `core: <known>` 或加载中标记，且不含 `core: unknown`。

## 3. 反馈文案由判定结果决定

- [x] 3.1 `src/tui/v2/view-state.ts` 的 `classifyOutcome` 为 `saved_pending_start`（及等价"已保存未生效"状态）增加 warning 分支并给出下一步说明；验证：单测断言该 state 返回 `tone: 'warning'` 且 message 含"restart or start"。
- [x] 3.2 `src/tui/app/app.ts` 的 `invokeAction` 在 verdict 非 success 时展示 `verdict.message`，缺失时回退为 `${action.label}: <失败原因>`；验证：单测断言 `verified: false` 的响应产生 danger 且文案不含成功文案 `profile switched`。
- [x] 3.3 成功路径不变：确认生效的响应仍显示成功文案与成功语气；验证：单测断言 `verified: true` 且无 error 时输出成功文案。
- [x] 3.4 `saved_pending_start` 的反馈使用 warning 语气并包含下一步，不出现 `fail:` 前缀；验证：单测断言文案含"restart or start"、tone 为 warning。

## 4. 集成与文档

- [x] 4.1 更新 `docs/TUI-GUIDE.md`：说明状态来源、`not reported` 的含义、以及"已保存未生效"的提示方式；验证：文档包含三处说明且 `tui-docs` 测试通过。
- [x] 4.2 跑 `npm run typecheck` 与 `npm test`；验证：两者均通过。
- [x] 4.3 在真实实例上验证一次：System 显示内核版本、Overview 首帧无 `unknown`、重试一次订阅切换时反馈语气与内容一致；验证：记录三轮观察结论（不要求修改节点或强制重启）。

## Workflow follow-up

- 归档本 change 后，用 `openspec sync specs` 把 `management-interface` 与 `daemon-control` 的 delta 同步进主规格。
- 若实现中发现需要把核心状态纳入 daemon 的恢复流程（例如 recovery 阻塞时提示核心未按新配置启动），应另开 change，不在本 change 扩张。
