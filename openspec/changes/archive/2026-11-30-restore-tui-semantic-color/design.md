# Design

## Context

See `proposal.md — Why` for motivation. Current state that constrains the approach:

- 设计层是"角色 → 样式"的单向投影：`TokenName`（13 个角色）→ `InkStyle` → 组件调用点。`resolveTokens` 已正确计算 `color` 开关并可在 `NO_COLOR` 时用 `withoutColor` 剥掉前景色。
- `tokenStyle()` 是**唯一**的读取入口（`tokens.ts`），被约 20 处组件调用点以 `{...tokenStyle(tokens, tone)}` 展开进 Ink `<Text>`。
- 边框路径是唯一手工映射颜色的地方：`borderColor: tokenStyle(tokens, ...).fg`（`primitives.ts:159,401`、`controls.ts:356,430,489`）。
- 预览管线：`scripts/preview-tui.mjs` → PTY 内跑 `prototype-preview-fixture.mjs` → 捕获 Ink 帧 → 写 `.ansi`（真实字节）+ `.txt`（归一化网格，golden 依据）+ `.svg` + `.png`。SVG 由自建转换器从网格生成，**读不到 SGR 颜色**。
- golden 只比较 `.txt`，因此前景色变化不影响既有 golden。

## Goals / Non-Goals

**Goals**

- 语义颜色到达文本节点，且不破坏"边框读取 `fg`"的既有路径。
- 预览产物携带真实前景色，使人工审核与自动断言都能观察颜色。
- 用 `npm test` 中的断言固化"颜色存在"，使同一致命回归不可能再次静默通过。

**Non-Goals**

- 不做任何间距、密度、对齐、圆角、字号、文案、键位调整——这些在此 change 之后按页另行判定。
- 不改 `NO_COLOR`、非 TrueColor、非 UTF-8 的降级语义。
- 不引入新依赖（不引入 chalk 包装层、不引入第三方 SVG 转换器）。
- 不改 IPC、daemon、`theme.yaml` 文件格式。

## Decisions

### D1. 在 `tokenStyle` 内做 `fg → color` 镜像，而不是改 20 处调用点

`tokenStyle` 是唯一出口，返回样式的**超集**：保留 `fg`/`bg` 供 `borderColor` 读取，同时补出 Ink 的 `color`/`backgroundColor`。`InkStyle` 增补这两个可选字段。

- **理由**：单一改动点、调用点零修改、边框路径不受影响、旧 `theme.yaml`（仍只写 `fg`/`bg`）继续有效。
- **备选 A（否决）**：在每处调用点改写成显式 `color={...}`。改动面大、易漏，且下一个人写 `{...tokenStyle()}` 时会再次踩坑——这正是本次事故的成因。
- **备选 B（否决）**：引入 `inkTextStyle(style)` 辅助函数并在全部调用点替换。命名更诚实，但把"必须记得用"变成可遗忘的约定，风险与事故成因同类。
- **代价**：`InkStyle` 会同时携带 `fg` 与 `color` 两份等价信息。以注释说明 `color`/`backgroundColor` 为 Ink 投影、`fg`/`bg` 为渲染前语义值，避免两处漂移。

### D2. SVG 转换器按 SGR 前景色输出 fill，而不是新增第二套产物

现有 SVG 生成器把每个单元格文本写成硬编码 `fill="#d8d8d8"`。改为：解析 ANSI 帧时维护当前 SGR 前景色状态，映射到固定 16 色调色板的具体色值，写入该单元格的 `fill`。

实现时确认了真正的断点不在调色板（16 色映射表本来就在），而在**分段**：`parseRuns` 定义了 `flush()` 却只在循环结束后调用一次，于是整行被合成一个 run，携带该行**最后一个** SGR 的状态。Ink 每个样式段都以 reset 结尾，所以每个 run 的 `fg` 都是 `null`——36 行只产出 33 个 `<text>`，全是灰色。修复是每遇到一个 SGR 就先用**当前**状态 `flush()`，再应用新码。

- **理由**：PNG 由 SVG 光栅化，修 SVG 即同时修好人工审核产物；不改变产物种类，manifest 结构和既有引用保持有效。
- **备选（否决）**：改用 `ansi2html` 类外部工具。引入依赖与新的失真面，且当前 SVN 生成器已持有网格与 SGR 数据。
- **代价**：需要维护 ANSI 名 → 十六进制色值表（16 色）。该表是纯展示用，不参与测试判定。

### D3. 颜色断言放在预览测试中，断言"语义颜色数量"，而不是断言具体 SGR 序列

断言对象是 `.ansi`：彩色变体的语义前景色 SGR 计数 > 0，`nocolor` 变体的彩色前景色 SGR 计数 = 0。

- **理由**：断言"至少存在颜色"可在不锁死具体调色板的前提下捕获"全盘无色"这一实际事故；直接比对完整 SGR 序列会让任何配色微调都变成 golden churn。
- **备选（否决）**：把 `.ansi` 整体作为 golden。过于脆弱，且 `.ansi` 含光标控制噪声。
- **代价**：断言较弱，无法捕获"某个角色漏色"。因此补充 D4 的逐角色核对作为一次性人工验收，并在 `UI-CONVENTIONS.md` 记录每个角色应可见的位置。

### D4. 七页预览矩阵一次性补齐，但每页只新增 120×36 一个彩色帧

七页 × 3 尺寸 × 4 变体的全矩阵会使预览产物量翻倍以上，而锁定颜色只需每页一个彩色帧。

- **理由**：`Acceptance covers every main page` 要求覆盖七页，但不需要在每页重复四变体；窄尺寸继续沿用已有三页的既有矩阵。
- **代价**：Connections / Logs / Activity / System 在 80×24 与 60×18 上仍无基线。这是有意的技术债，记录在 tasks 的后续项而非本 change 阻塞项。

### D5. 表格单元格语义用可选 `cellTones`，而不是新增一套表格组件

`Table` 原本把整行当作单个带角色的 `Text`，因此状态列、速率列无法既有语义色又不丢失焦点色。新增可选的 `cellTones(row)`：提供时，单元格以嵌套 `Text` 分别上色，未提供或某项为 `null` 时沿用行角色。

- **理由**：只影响传了 `cellTones` 的两页，其他表格字节不变；不需要为颜色复制一份表格布局。
- **备选（否决）**：在 `cells()` 里返回带 ANSI 的字符串。绕过 token 层，且配色会硬编码进页面，正是本次事故要防的模式。
- **代价**：嵌套 `Text` 的行不再经过整体 `truncateDisplay`；由列宽计算保证不超过 pane 宽度（列宽和 + 间隙 + 3 个标记位 ≤ width）。
- **注意**：语义单元格在焦点行仍保留自己的角色，因为“状态必须可读”优先于“整行统一焦点色”。

## Risks / Trade-offs

- [旧 `theme.yaml` 用 `fg` 表达颜色，若某处理器把 `color` 当作已解析值] → `normalizeStyle` 显式忽略传入的 `color`/`backgroundColor`，只从 `fg`/`bg` 派生，避免用户文件注入非法 Ink prop。
- [Ink `<Text>` 收到 `bg`/`fg` 未知 prop 时，未来版本可能警告或报错] → 镜像在 `tokenStyle` 内生成，组件仍然只展开一次；若上游改为严格校验，只需在 `tokenStyle` 停止输出 `fg`/`bg` 并同步 5 处 `borderColor` 读取。
- [`NO_COLOR` 路径回归：`withoutColor` 只保留 bold/dim，若镜像在剥离之后生成会把颜色带回来] → 镜像在 `resolveTokens` 的剥离逻辑之后由 `tokenStyle` 派生，且 D3 断言 `nocolor` 变体彩色 SGR = 0 会直接拦住。
- [灰色 `<Text>` 与默认前景在 `.svg` 中曾被压成同一色，修好 SVG 后 `nocolor` 帧可能仍显灰] → 期望如此：无色帧应由位置、粗体与文字标签表达层次，而不是靠颜色。
- [七页预览需要 Connections/Logs 的固定数据场景，fixture 需要新增模型] → 使用现有 `tui-fixture.mjs` 的 fake backend 与固定数据构造，不连接真实控制器。

## Migration Plan

无数据迁移、无协议变更、无用户可见配置变化。发布约束：

1. 修复与预览产物必须同批落地——只改代码不重生成产物，会让 `manifest.json` 与新断言不一致。
2. 回滚方式为还原本 change 的提交；`fg`/`bg` 字段保持向后兼容，旧版读取新产物无影响（产物不被运行时消费）。
3. 无需用户操作；`NO_COLOR` 行为不变，因此不需要在 changelog 中给出用户侧迁移提示，只需说明配色现已生效。

## Open Questions

无阻塞项。以下可在 apply 阶段确定而不改变规格或任务拆分：

- D2 的 16 色十六进制取值（选取与终端默认调色板观感接近的一组即可）。
- 七页预览所需的固定数据细节。
