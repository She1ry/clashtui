# Proposal

## Why

已归档的 `redesign-tui-experience` 以 Mihari 为视觉参照建立了 13 个语义色彩 token 和一套"真实预览 + 人工审核"的验收门槛，但两处缺陷使这套配色**从未在任何一帧里生效**：

1. `InkStyle`（`theme.ts`）只声明 `fg` / `bg`，而 Ink 的 `<Text>` 只接受 `color` / `backgroundColor`。设计层每个调用点都用 `{...tokenStyle(tokens, tone)}` 把 `fg` 展开进 `<Text>`，Ink 静默忽略未知 prop。只有 `bold`、`dimColor`（恰好是合法 Ink prop）和手工映射的 `borderColor: tokenStyle(...).fg` 存活下来。页面里 `tone: 'success'` / `tone: 'download'` 因此是装饰性代码。
2. 预览管线的 SVG 渲染把**所有** ANSI 前景色压成单一 `fill="#d8d8d8"`，PNG 由该 SVG 光栅化。审核产物无论 TUI 实际画什么都是单色。

后果是可测量的：25 个已批准预览的 SGR 统计为 `[39m`×74、`[90m`×74（边框）、`[1m`×10（粗体），**语义颜色数为 0**。规范 `Portable default visual language` 明确要求品牌/分区蓝紫、焦点青、当前选择蓝、成功绿、警告黄、失败红、上传下载各自不同色——该需求自该 change 归档起即处于未满足状态，而验收门槛在结构上无法发现这一点。以 Mihari 为参照的观感差距主要来自此处，而不是布局、密度或后台能力。

## What Changes

- 让语义 token 真正到达 Ink 文本节点：`tokenStyle` 在保留 `fg`/`bg` 供 `borderColor` 读取的同时输出 Ink 的 `color`/`backgroundColor`；`InkStyle` 增补对应字段。
- 修复预览管线的颜色丢失：SVG 光栅化按 SGR 前景色输出对应 `fill`，使 PNG 反映真实帧；无色变体继续使用中性前景。
- 增加可执行断言：彩色基线预览的语义颜色 SGR 数 SHALL > 0，`NO_COLOR` 变体的彩色 SGR 数 SHALL 为 0。该断言进入 `npm test`，不再依赖人工目测。
- 重新生成并人工复核基线预览矩阵，并把基线预览从 Overview / Proxies / Profiles 三页扩展到全部七页，使验收门槛覆盖 `Fixed seven-page navigation` 声明的完整信息架构。
- 补齐两处页面级遗漏，使既有需求真正满足：Activity 的 `state` 列按 succeeded/failed/running 使用 success/danger/warning，Connections 的 `down`/`up` 列使用 `download`/`upload`。两者原本只靠文字表达，不满足 `Consistent visual status semantics` 与 `Portable default visual language` 对颜色语义的要求。
- 为支持上述两点，`Table` 原语增加可选的按单元格角色；未传时保持原有整行角色，不改变其他页面。
- 不改布局、文案、键位、焦点模型、IPC 协议或 daemon 行为；不改 `NO_COLOR` / 非 TrueColor / 无 UTF-8 降级路径的语义。

不在本 change 范围内：daemon 侧能力（operation ledger、跨客户端共享偏好、后台检查缓存）。已确认"反馈缺失"的相当一部分来自无色而非缺协议，因此 daemon 工作改为独立 change，待本轮彩色帧复核后按页判定实际缺口。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `management-interface`: `Portable default visual language` 收紧为"语义角色必须实际作用于文本节点，且验收证据必须保留渲染颜色"，新增可复核性场景；补充验收矩阵需覆盖全部七页。

## Impact

- 代码：`packages/clashtui/src/tui/theme.ts`、`src/tui/design/tokens.ts`、`src/tui/design/primitives.ts`、`src/tui/design/controls.ts`、`src/tui/design/pages/*`。
- 预览管线：`packages/clashtui/scripts/preview-tui.mjs`、`test/fixtures/prototype-scenarios.mjs`、`test/tui-previews.test.mjs`。
- 产物与文档：`docs/ui-previews/` 全部基线帧与 `manifest.json`、`docs/UI-CONVENTIONS.md`、`docs/TUI-GUIDE.md`。
- 兼容性：布局帧不变（已验证文本帧 sha256 在修复前后一致），因此现有 golden 无改动；旧 `theme.yaml` 的 `fg`/`bg` 覆盖继续有效，`NO_COLOR` 路径行为不变。
- 风险面：无协议、无迁移、无用户数据变更。
