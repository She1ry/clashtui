# Proposal

## Why

覆写脚本按 profile 存的是**内容寻址的托管副本**，所以改完 `~/.config/clashtui-mihomo/extensions/override.mjs` 之后必须重新 `import`（TUI 里还得重新敲一次绝对路径）才会生效，否则刷新和切换一直用旧副本。用户已把订阅设为每 1 小时自动刷新，脚本却不会跟着变，"改了没反应"会在一天里被撞见七八次。

直接改成"每次读磁盘上的当前文件"又不行：`profile-overrides` 的 Managed script revisions 明确要求"源文件后续被编辑 SHALL 不悄悄改变已绑定版本"，因为后台定时刷新会自动执行脚本——无声地把磁盘上的任意改动拉进自动执行，等于把一次显式授权换成了常开的后门。缺的不是"自动"，而是**一次可撤销的显式授权**。

## What Changes

- 每个 profile 的脚本槽可有显式的 **follow（跟随源文件）** 策略：记录源文件绝对路径与导入时的摘要，默认关闭。开启是一次独立操作，可随时关闭。
- 开启后，每次**生成候选**（导入、手动刷新、定时刷新，以及更换/绑定脚本触发的重新生成）**之前**比对源文件摘要：
  - 摘要未变 → 沿用已绑定的托管资产，行为与今天完全一致。
  - 摘要变了 → 把新内容登记为新的托管资产（记录来源路径与导入时间），用它生成候选；发布成功时在同一次状态提交里把绑定更新为该资产。
  - 生成、预检或发布任一步失败 → 旧绑定与正在运行的配置都保持不变，并把这套漂移明确报告出来。
- 导入可记录来源：`import --kind script --file <F>` 记录 `origin{path, digestAtImport, importedAt}`，使 follow 能仅凭已有清单开启，也让 `override list` 能显示"源文件已变更、尚未导入"。
- 预览保持零写入：存在漂移时预览用源文件内容作为 draft 生成候选并报告"源文件已变更"，**不**导入资产、不写绑定。
- 新增 CLI：`override import --follow`、`override follow`、`override unfollow`；TUI Profiles 页新增一个 follow 开关动作，并在漂移时显示一行提示。
- **BREAKING（行为面）**：`Managed script revisions` 由"任何情况下都不随源文件变化"放宽为"默认不随源文件变化，除非该 profile 显式开启 follow"。

## Capabilities

### New Capabilities

_无。这是对既有覆写能力的策略扩展。_

### Modified Capabilities

- `profile-overrides`: `Managed script revisions` 增加 follow 例外与可撤销性；新增 `Follow source policy` 要求（默认关闭、漂移登记、失败保留旧版本、预览零副作用、漂移可见）。

## Impact

- 代码：`src/application/overrides.ts`（资产 `origin`、follow 策略读写、生成输入解析）、`src/application/refresh.ts` 与 `src/application/profiles.ts`（生成前解析漂移）、`src/application/script-actions.ts`（发布提交绑定、预览 draft）、`src/daemon/app-router.ts`（follow 路由与 `overrides` 响应）、`src/cli`（新子命令）、`src/tui/app`（开关动作与漂移提示）。
- 存储：新增 `profiles/<id>/assets/follow.json`；资产清单 `manifest.json` 增加可选 `origin`。**不改** `state/current.json` 结构与 `schemaVersion`，因此旧版本二进制仍能读取状态并回滚。
- 安全：follow 使后台刷新会执行该路径上的当前内容（仍以实例所属用户身份、无沙箱）。这是要在 CLI/TUI 文案里显式说明的既有信任模型的延伸。
- 非目标：不做文件监视（不引入 `fs.watch`，无"保存即生效"）；不自动创建 origin（未记录来源的旧资产必须先 `import` 一次）。

## Notes

- 生效时机按已确认的取舍：只在生成候选时重读，因此最长等待一个刷新周期（当前 1 小时），也可手动 `profile refresh` 立即生效。
- `use`/切换配置复用已保存代，不重新生成，因此不触发重读；这是既有语义，本变更不改。
- 定时刷新（`xueshanlink` 每 3600 s）已在本轮单独开启，不依赖本变更。
