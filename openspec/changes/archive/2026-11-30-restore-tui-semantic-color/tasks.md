# Tasks

## 1. 让语义颜色到达文本节点

- [x] 1.1 在 `src/tui/theme.ts` 的 `InkStyle` 增补可选的 `color` 与 `backgroundColor` 字段，并用注释标明 `color`/`backgroundColor` 是 Ink `<Text>` 投影、`fg`/`bg` 是渲染前语义值；验证：`npm run typecheck` 通过，且字段无调用点被强制要求。
- [x] 1.2 在 `normalizeStyle`（`src/tui/design/tokens.ts`）显式忽略传入的 `color`/`backgroundColor`，只从 `fg`/`bg` 派生；验证：新增单测传入含 `color: 'red'` 的旧主题样式，断言归一化结果不含 `color`。
- [x] 1.3 改写 `tokenStyle`：保留 `fg`/`bg`，并在其存在时镜像出 `color`/`backgroundColor`；验证：单测断言 `tokenStyle(tokens, 'success').color === 'green'`、`.fg === 'green'` 同时成立，`'text'` 角色返回空对象。
- [x] 1.4 让 `NO_COLOR` 路径不产生颜色；验证：单测用 `resolveTokens({ env: { NO_COLOR: '1' }, isTty: true })` 断言对所有 13 个角色 `tokenStyle(...).color` 均为 `undefined`。
- [x] 1.5 确认布局帧未变；验证：重建后 `npm run preview:tui -- --only overview-120x36-normal --out /tmp/x` 产出的 `.txt` 与 `docs/ui-previews/redesign-tui-experience/overview-120x36-normal.txt` 的 sha256 相同（基线值 `091fc5080991ea2fa0db05316fce4f5d5efeb76b2b11f6676243cf1b19d47adf`）。

## 2. 让预览产物保留颜色

- [x] 2.1 在 `scripts/preview-tui.mjs` 的 SVG 生成器中维护 SGR 前景色状态，按单元格写入对应 `fill`（内置 16 色 ANSI 名 → 十六进制映射表）；验证：重新生成的 `overview-120x36-normal.svg` 中 `fill` 的去重值数量 > 1，且不再只有 `#d8d8d8`。
- [x] 2.2 让 `nocolor` 变体的 SVG 保持单一中性前景；验证：`overview-80x24-nocolor.svg` 的 `fill` 去重值数量为 1。
- [x] 2.3 重新生成 `overview-120x36-normal` 的 `.png` 并目视确认分区标题、状态值与上传/下载呈现不同颜色；验证：PNG 字节数与修复前的 `177726` 不同，且目视可分辨至少三种语义色。
- [x] 2.4 在 `docs/UI-CONVENTIONS.md` 记录"角色 → 应可见位置"对照表（如 `sectionTitle` → 卡片标题、`success` → 运行中状态值、`download` → 下载速率数值）；验证：文档中存在覆盖全部 13 个角色的表格。

## 3. 固化颜色断言

- [x] 3.1 在 `test/tui-previews.test.mjs` 增加 `.ansi` 颜色断言：彩色变体的语义前景 SGR 计数 > 0，`nocolor` 变体 = 0；验证：断言在修复后通过。
- [x] 3.2 断言失败时输出每个变体的 SGR 直方图，便于定位是"全盘无色"还是"单角色漏色"；验证：临时把 `tokenStyle` 镜像注释掉，断言失败信息包含直方图。
- [x] 3.3 由断言覆盖"全盘无色"这一事故形态；验证：在 3.2 的临时破坏状态下 `npm test` 失败，恢复后通过。

## 4. 把验收矩阵扩到七页

- [x] 4.1 为 Connections、Logs、Activity、System 增加 120×36 固定数据场景（复用 `test/fixtures/tui-fixture.mjs` 的 fake backend，不连接真实控制器）；验证：`node scripts/preview-tui.mjs --list` 列出七页各自的 120×36 场景。
- [x] 4.2 生成七页预览并更新 `manifest.json`；验证：`docs/ui-previews/` 中存在七页各自的彩色帧，manifest 条目与文件一一对应。
- [x] 4.3 对七页彩色帧逐一断言语义颜色 > 0；验证：`npm test` 中七页断言全部通过。
- [x] 4.4 人工复核七页彩色帧，记录审核结论与未被颜色标记的"反馈缺失"清单（供后续按页判定 daemon 工作）；验证：审核记录文件存在且逐页列出结论。
- [x] 4.5 Activity 的 state 列按语义上色（`succeeded`→success、`failed`→danger、`running`/`queued`→warning），且焦点行不遮盖状态色；验证：`activity-120x36-normal.ansi` 中 state 单元格分别出现 `[32m`/`[31m`/`[33m`，文本帧与既有 golden 一致。
- [x] 4.6 Connections 的 `down`/`up` 列使用 `download`/`upload` 角色；验证：`connections-120x36-normal.ansi` 中速率为 `[96m` 与 `[92m` 两种不同前景，文本帧与既有 golden 一致。
- [x] 4.7 重新生成七页预览与 `manifest.json`，并确认文本帧未漂移；验证：28 个预览写入、`backendRequests` 为 0、`npm test` 737/737 通过。

## 5. 集成检查

- [x] 5.1 跑 `npm run typecheck` 与 `npm test`（含重建与预览断言）；验证：两者均通过。
- [x] 5.2 在真实 120×36 终端启动 TUI，确认七页均有语义颜色且 `NO_COLOR=1` 下仍可读懂；验证：人工记录两轮观感结论。
- [x] 5.3 在 `CHANGELOG.md` 记录"TUI 语义配色此前未生效，现已修复"，并说明 `NO_COLOR` 行为未变；验证：条目存在且未声称布局变化。

## Workflow follow-up

- 归档本 change，并在归档时用 `openspec sync specs` 把 `management-interface` 的 `Portable default visual language` 更新进主规格。
- 待七页彩色帧复核完成后，另开一个独立 change 承载 daemon 侧能力（operation ledger、跨客户端共享偏好、后台检查缓存），仅纳入复核确认"缺的是后台状态而非颜色"的条目。
