# Tasks

## 1. 资产来源与 follow 策略存储

- [x] 1.1 给 `OverrideAssetRecord` 增加可选 `origin{path, digestAtImport, importedAt}`，`importAsset` 接受并写入清单；验证旧清单（无 `origin`）仍能 `readAsset`，新清单可回读 `origin`
- [x] 1.2 实现 `profiles/<id>/assets/follow.json` 的读写（`FollowPolicy`：enabled、path、enabledAt、digestAtImport），缺失即视为未开启；用单测覆盖"文件损坏 → 明确报错而不是当作关闭"
- [x] 1.3 `override list` 的响应增加 follow 状态与 currentDigest/drifted；用测试断言未开启 follow 时字段存在且 drifted 为假

## 2. 生成前解析漂移

- [x] 2.1 `OverrideService.resolveScriptInput()`：摘要相同不写盘、变了就 `importAsset({origin})` 并返回 `effectiveBinding`；单测覆盖 none/changed/unreadable 三种 drift
- [x] 2.2 接入 `RefreshService` 的生成段与 `profiles.prepare`，把 `effectiveBinding` 并进既有 `mutateState`；验证手动刷新与自动刷新在漂移后绑定指向新 assetId，且 revision 只前进一次
- [x] 2.3 接入 `script-actions.applyBinding` 的 `withBinding`；验证绑定新脚本时若 follow 源已变，提交的绑定就是新资产
- [x] 2.4 失败路径：生成/预检/发布失败时旧绑定、`runtime/current`、正在运行的配置都不变，本次 follow 登记且无引用的资产被删除；用测试分别构造脚本执行失败与预检失败
- [x] 2.5 源文件缺失/无读权限时报 `source_unreadable` 并保留旧配置，验证不静默回退到旧资产
- [x] 2.6 follow 资产数量有界：连续多次成功发布后仅保留当前与上一版，已绑定资产不被删除；用测试断言目录内容

## 3. 零副作用预览

- [x] 3.1 `ScriptActions.preview` 在漂移时改用源文件字节作为 draft，并在响应中带 `sourceChanged`/`sourcePath`；验证预览前后 `assets/` 与 `follow.json` 的 mtime 与内容不变
- [x] 3.2 未漂移或未开启 follow 时预览行为与今天一致；用回归测试钉住既有字段集合

## 4. CLI 与文档

- [x] 4.1 `override import --follow`、`override follow`、`override unfollow` 三个入口（含 `POST .../overrides/follow` 路由与错误码），验证无 origin 时开 follow 返回 `invalid_request`
- [x] 4.2 文档：`docs/CLI-USAGE.md` 补 follow 的语义、生效时机与"会执行该路径当前内容"的警告；验证文档命令可照抄执行
- [x] 4.3 文档：`docs/TUI-GUIDE.md` 补 Profiles 页 follow 动作与漂移提示；验证描述与按键一致

## 5. TUI

- [x] 5.1 Profiles 页新增 follow 开关动作（含确认与"下次生成时生效"提示），并在漂移时渲染一行提示（三档终端都可见）；用 `test/tui-production.test.mjs` 风格的真 `ProductionApp` 驱动验证
- [x] 5.2 覆写详情/预览对话框展示 follow 状态与"源文件已变更"，验证未开启时不出现在错误位置

## 6. 验收

- [x] 6.1 `npm run typecheck` 与 `npm test` 全绿
- [x] 6.2 隔离实例 + 真内核端到端：开启 follow → 改脚本（合法）→ `profile refresh` → 绑定与生效配置都更新；改脚本（产出非法候选）→ refresh 失败且旧配置继续运行；关闭 follow → 再改不再生效

## Workflow follow-up

- 归档前跑 `openspec validate follow-override-source --strict` 并同步 `profile-overrides` 主规格。
- 归档后重新安装并在活实例上开启 `xueshanlink` 的 follow（源路径 `~/.config/clashtui-mihomo/extensions/override.mjs`）。
