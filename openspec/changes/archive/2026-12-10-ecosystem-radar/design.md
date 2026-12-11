# Design

## Context

- 仓库已有 `ci.yml`（typecheck/test/打包）与 `release.yml`；`docs/UPSTREAM.md` 里记录的 Rust 时代 `extensions.yml`（pinned + latest 双门禁）在 TypeScript 迁移后不再存在，`workflow` 目录里没有出现 `mihomo` 字样。
- `mihomo-only-maintenance` 要求新的维护入口使用 TypeScript，不是新的 shell 写入路径。
- `PITFALLS.md` 的第一条就是"可选依赖没有被接线会静默失败"，所以可选模型必须被显式接线并有装配级测试。
- 维护者单人，手工维护长清单必然腐化；因此"源是否还活着"必须是采集产出的数据，不是一次性人工确认。
- 目标是最小可维护：月度一次、无新增运行时依赖、失败不影响发布。

## Goals / Non-Goals

**Goals:**

- 每月自动产生一份可读、可检索、可人工回写的月报，且每条结论都能点回原文。
- 源身份（改名 / 归档 / 停更）与失败（超时 / 限流）都在产物里可见，不靠人记忆。
- 采集可离线重跑；摘要在无模型凭据时降级但仍产出完整结构。
- 只写 `docs/radar/**`，越界即中止。

**Non-Goals:**

- 不判断某个上游变更是否"应该"被采纳——那是人读月报之后的事。
- 不用外部 release notes 作为本项目行为的证据（见 `PITFALLS.md` 的证据要求）。
- 不做依赖升级、不做 mihomo 最新版兼容门禁（独立工作）。
- 不新增运行时依赖、不改 daemon/CLI/TUI 行为。

## Decisions

### D1. 独立 workflow，不并入 `ci.yml`

`radar.yml` 用 `schedule` + `workflow_dispatch`，权限只给 `contents: write`。

理由：`ci.yml` 在 PR 上运行，若把采集逻辑放进去，fork PR 会跑到外部网络与模型凭据路径上；同时雷达失败不应影响 PR 门禁。替代方案"把 job 加到 ci.yml 并用 `if: github.event_name == 'schedule'`"表面上更省文件，但会让任何改动 `ci.yml` 的人无意中改变雷达的触发面，且权限更难收紧。

### D2. 逻辑放 `packages/clashtui/src/radar/`，脚本只是薄壳

`scripts/radar/collect.mjs`、`digest.mjs` 只解析参数并 `import` 编译后的 `dist/radar/*.js`。

理由：`mihomo-only-maintenance` 已规定新维护入口用 TypeScript；放 `src/` 能得到 `tsc` 的类型检查，并让 `npm test` 直接用 `dist` 产物做测试。替代方案"全部写成 `.mjs`"少一次编译，但失去类型检查，且与既有约定冲突。

### D3. 采集与摘要两阶段，`raw` 工件是唯一证据源

采集把每个源的 JSON 原样写入 `raw/<source>.json` 并上传 artifact；摘要只读该目录。

理由：引用校验需要一个不可被生成过程污染的基准；也让摘要阶段可以离线重跑、可以换模型重试而不重新下载。替代方案"一个 job 内抓取后立即摘要"无法满足 spec 中"重跑一致"和"伪造引用必须丢弃"两条。

### D4. 引用校验用字面匹配，不靠模型自评

校验器要求每条结论的 `url` 与 `title` 能在 `raw` 的字符串集合中找到，否则丢弃并计数。

理由：`PITFALLS.md` 的证据规则要求可复核；模型"自检引用是否真实"是不可证伪的。字面匹配可以用 fixture 测出来（伪造 URL 必须被丢弃），也能被 mutation-verify。代价是措辞必须贴近原文，不能大幅改写。

### D5. 摘要是可选的，默认关闭

`RADAR_LLM=1` 且存在 `RADAR_LLM_BASE_URL`/`RADAR_LLM_API_KEY` 时才调用；未配置时输出"分组 + 原文摘录 + 链接"的确定性月报。

理由：避免引入付费第三方依赖作为默认路径；也避免"可选依赖没接线"的静默失败——装配处显式读取环境变量，并有测试断言未配置时会走降级分支且标注正确。

补充事实（决定了不存在"用 GitHub 自带免费额度"这个选项）：GitHub Models 已于 2026-07-30 退役，playground、模型目录与推理 API 全部下线；此后 Actions 内置 `GITHUB_TOKEN` 不再能免费调用模型。官方替代路径（`actions/ai-inference`、GitHub Agentic Workflows）都按 Copilot 席位与 AI credits 计费。因此启用时使用外部 OpenAI 兼容服务（免费额度每月一次调用绰绰有余），供应商由 secret/variable 注入，不写死在仓库里。

### D6. 条目 ID 由内容派生，不用序号

`R-YYYY-MM-<sha1(source|version|normalizedTitle)[0:6]>`。

理由：spec 要求重跑与跨月稳定。递增序号在"新增前面一条"时会整体重排，打断人工回写。替代方案"用 release tag 当 ID"在同月多个 tag 指向同一变更时会重复。

### D7. 直接提交 `main`，但提交前断言路径

用户选择直接提交，省掉自我 PR 的仪式。护栏是提交前 `git diff --name-only` 必须全部落在 `docs/radar/`，否则中止；提交信息固定为 `radar: <YYYY-MM> ecosystem digest`。

理由：机器提交的风险不是"提交给了谁"，而是"顺带改了什么"。路径断言把这个风险变成硬失败。替代方案"开 PR"更安全但被用户明确否决，且单人仓库的自我评审是空仪式。

### D8. 窗口按自然月，跨月只记一次

窗口 `[月初 00:00Z, 次月月初 00:00Z)`，以条目发布时间判定；同一 ID 已出现在更早月份时，本月只写"承接"引用。

理由：避免同一条变更被连续几个月重复展开，导致月报越来越长且重复建议。

### D9. 源清单是数据，不是代码

`sources.ts` 只导出常量数组：`repo`、`watchPaths`、`keywords`、`quota`、`staleAfterDays`、`why`。

理由：调源、调配额、加关注词都应是一行数据改动，而不是改采集逻辑；也让"为什么看这个源"这一判断留在仓库里，而不是留在某次对话里。

## Risks / Trade-offs

- **摘要幻觉仍然可能穿过字面匹配**（真实存在但被误用的链接）→ 条目正文强制保存原文摘录，解释性文字单独分段并标注"解释"；月报顶部说明阅读顺序。
- **配额靠猜**，高节奏源（metacubexd 11 月约 20 个 release）可能被压掉重要条目 → 配额写进清单且每月在月报里打印"命中/显示/截断"三个数字，便于下一期调整。
- **模型成本不可控** → 默认关闭；开启时只喂命中关键词的条目，不喂全文；单次上限由清单里的 `maxItems` 决定。
- **月报变成没人看的噪声** → 允许"零条"；`→ rejected:` 回写会被下一期继承并折叠，重复推荐会自我收敛。
- **源清单腐化** → 每月记录 `archived`/`pushed_at`/`full_name`，失效阈值超期即在该源段落顶部标红；改名直接给出新旧名。
- **Actions 写权限滥用面** → 只给 `contents: write`，只响应 `schedule`/`workflow_dispatch`，不使用 `pull_request_target`。

## Migration Plan

1. 合入后先 `workflow_dispatch` 跑一次，人工检查首期月报的可读性与引用正确性。
2. 首期确认后保留月度 schedule；若发现问题，删除 `radar.yml` 即可停用，`docs/radar/` 下的历史文件无害，可保留作记录。
3. `docs/UPSTREAM.md` 只增加指向 `docs/radar/` 的说明，不重写历史基线内容。

## Open Questions

无。模型供应商通过 OpenAI 兼容端点由仓库 secret 注入，不写死在仓库里；配额与关注词的初值在首次真跑后按实际数据调整，不需要改动契约。
