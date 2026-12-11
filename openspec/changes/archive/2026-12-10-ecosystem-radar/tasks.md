# Tasks

## 1. 源清单与数据模型

- [x] 1.1 在 `packages/clashtui/src/radar/types.ts` 定义 `SourceSpec`、`RawItem`、`RawSourceFile`、`DigestEntry`、`SourceStatus`，字段覆盖 `repo`/`watchPaths`/`keywords`/`quota`/`staleAfterDays`/`why` 与 `full_name`/`archived`/`pushed_at`/`error`；`npm run typecheck` 通过
- [x] 1.2 在 `packages/clashtui/src/radar/sources.ts` 写入首批 8 个源（mihomo、CqShell、clash-verge-rev、ShellCrash、metacubexd、clash-party、clashctl、clashtui），每项带 `why` 与关注词；新增 `test/radar-sources.test.mjs` 断言仓库全名唯一、无空 `why`、配额为正整数，且不含 `topophany`/`lazygit` 等非生态项
- [x] 1.3 在 `sources.ts` 记录每个源的 `watchPaths`（如 mihomo 的 `docs/`、`config/`；其余以 releases 为主），并在 `test/radar-sources.test.mjs` 断言路径为相对路径、不以 `/` 开头

## 2. 采集器（无模型调用）

- [x] 2.1 新建 `packages/clashtui/src/radar/collect.ts`：接受注入的 `fetch` 与 `now`，按源拉取 releases、指定路径的提交与仓库元数据，写入 `raw/<slug>.json`；`test/radar-collect.test.mjs` 用固定 fixture 断言产物结构与条目数量
- [x] 2.2 实现身份核对：`full_name` 与清单不一致时标记 `renamed`，`archived` 为真或 `pushed_at` 超阈值时标记 `stale`，两者都不阻断采集；测试覆盖改名、归档、停更三种 fixture，断言状态字段而非抛错
- [x] 2.3 实现失败可见：非 2xx、超时、429 分别记录 `error.kind` 与响应摘要，源仍出现在 `raw` 里；测试断言 404 与 429 两种情况下该源存在且带原因，不被静默丢弃
- [x] 2.4 在 `packages/clashtui/src/radar/production.ts` 装配生产用 `fetch`，并由 `scripts/radar/collect.mjs` 调用；新增装配级测试断言 `collect` 默认走 `production` 的 `fetch` 而不是注入空实现（对应 `docs/PITFALLS.md` 首条）

## 3. 确定性摘要与月报渲染

- [x] 3.1 实现按自然月窗口筛选 `[月初, 次月月初)`，边界条目只进入一期；测试用跨月 fixture 断言同一条目不会同时出现在两期
- [x] 3.2 实现条目 ID `R-YYYY-MM-<hash>` 与去重（同源同版本同标题归并）；测试断言同一 release 重跑两次得到相同 ID，且条目顺序改变不影响 ID
- [x] 3.3 实现关注词过滤与每源配额，输出"命中/显示/截断"三个数字；测试覆盖配额为 0、全部命中、全部不命中三种情况
- [x] 3.4 实现 `docs/radar/YYYY-MM.md` 渲染：源状态段（改名/归档/停更/失败）、条目段（原文摘录 + 链接 + ID）、统计段；全部不命中时写"本月无命中项"；测试断言零条时存在该句且不含占位条目
- [x] 3.5 实现人工回写保留：重新生成时按 ID 保留 `→ change <name>` 与 `→ rejected: <理由>` 行；测试断言已有回写行在重跑后仍存在，正文变化时保留原处置并标出差异

## 4. 引用校验

- [x] 4.1 实现 `verifyCitations(entries, raw)`：标题与链接必须能在 `raw` 中字面找到，否则整条丢弃并计数；测试喂入伪造 URL 的 fixture，断言该条不出现且丢弃计数加一
- [x] 4.2 实现"原文摘录"与"解释"分离：摘录必须来自 `raw`，解释段落不得包含未在 `raw` 出现的链接；测试断言解释段的 URL 不在 `raw` 时该解释被清空而摘录保留
- [x] 4.3 mutation-verify：临时让校验器恒返回通过，确认 4.1/4.2 的目标测试失败，再恢复

## 5. 可选模型层（默认关闭）

- [x] 5.1 在 `packages/clashtui/src/radar/llm.ts` 实现 OpenAI 兼容调用，仅在 `RADAR_LLM=1` 且 `RADAR_LLM_BASE_URL`/`RADAR_LLM_API_KEY`/`RADAR_LLM_MODEL` 齐备时启用；未配置时返回 `unavailable` 且不抛错
- [x] 5.2 装配处显式读取四个环境变量并传入，`test/radar-llm.test.mjs` 断言：未配置时月报标注"未生成解释性摘要"且条目数为零变化；配置了假服务器时解释段被附加；模型返回的伪造链接被第 4 组校验丢弃
- [x] 5.3 在 `docs/radar/README.md` 写明启用步骤（仓库 Secret + Variables）、额度与降级行为，并说明 GitHub Models 已于 2026-07-30 退役、当前推荐 OpenAI 兼容的免费额度服务

## 6. CLI 薄壳与脚本入口

- [x] 6.1 新增 `packages/clashtui/scripts/radar/collect.mjs`、`digest.mjs`、`verify.mjs`，只解析参数并调用 `dist/radar/*`；`node scripts/radar/collect.mjs --help` 能输出用法且不联网
- [x] 6.2 在 `packages/clashtui/package.json` 增加 `radar:collect`、`radar:digest`、`radar:verify`，`npm run radar:digest -- --raw <fixture> --out /tmp/radar` 能在离线 fixture 上产出月报
- [x] 6.3 实现 `scripts/radar/commit-guard.mjs`：列出待提交路径，非 `docs/radar/**` 时退出码非零；`test/radar-commit-guard.test.mjs` 断言纯净改动通过、混入其他路径时失败

## 7. GitHub workflow

- [x] 7.1 新增独立 `.github/workflows/radar.yml`：`schedule`（每月 1 日 03:00 UTC）+ `workflow_dispatch`，`permissions` 仅 `contents: write`；用 YAML 解析测试或 `actionlint` 确认只能由这两种事件触发
- [x] 7.2 workflow 分两个 job：`collect` 产出并上传 `raw` artifact，`digest` 下载后生成月报；`test/radar-workflow.test.mjs` 断言 `digest` 依赖 `collect` 的 artifact 而非重新联网
- [x] 7.3 提交步骤先跑 `commit-guard.mjs`，再以 `radar: <YYYY-MM> ecosystem digest` 提交；无变化时不产生提交；断言提交信息格式与"零改动零提交"
- [x] 7.4 确认雷达失败不影响 `ci.yml`/`release.yml`：测试断言 `radar.yml` 未被 `ci.yml` 引用、两文件 `name` 与触发事件无交集

## 8. 文档与首期验收

- [x] 8.1 `docs/UPSTREAM.md` 增加指向 `docs/radar/` 的说明，明确月报只是线索、不构成证据，并补充两个源已改名的实例
- [x] 8.2 `docs/PITFALLS.md` 增加"重定向让改名不可见"条目，含 `full_name` 核对的可检查证据
- [x] 8.3 全量门禁：`npm run typecheck`、`npm test`、`openspec validate ecosystem-radar --strict` 全部通过
- [x] 8.4 用离线 fixture 生成一份完整示例月报并人工通读，确认每条都能点回原文、源状态段无遗漏；记录通读结论

## Workflow follow-up

- 首次合入后手动 `workflow_dispatch` 跑一次，检查真实数据下的配额与关注词是否合适。
- 观察首期月报后再决定是否启用模型层；启用需要新增仓库 Secret 与 Variables。
- 变更归档：`openspec archive ecosystem-radar --yes`，随后 `openspec validate --specs` 必须整体通过。
