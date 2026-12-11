# Proposal

## Why

项目依赖的上游生态在持续变动，而仓库里没有任何机制记录它变了什么。三个已发生的事实说明代价：

1. **参考项目已经改名。** `mihomo-party-org/mihomo-party` 现在是 `mihomo-party-org/clash-party`，`nelvko/clash-for-linux-install` 现在是 `nelvko/clashctl`。GitHub 的 302 重定向让 `curl` 看起来仍然成功，于是"源已改名"和"源还正常"在日志里无法区分。
2. **单看 releases 会把活跃项目判成死的。** `juewuy/ShellCrash` 最后一个 release 是 2026-02-15，但 Docker 镜像 12 天前还在推 `1.9.6alpha1`。只订阅 releases 的机制会静默漏掉它。
3. **Mihomo 契约漂移目前只能靠用户报障发现。** 同行的 release notes 里已经出现过 `Mihomo API 变更后 provider 节点无法完整显示或测速`（clash-party 2.0.0）、`offer only TUN stacks mihomo accepts`（metacubexd 1.274.5）、`配置覆写现在支持自动引入 sub-rules 和 listeners`（ShellCrash 1.9.3）。这些正是本仓库 `docs/PROFILE-FORMATS.md`、`subscription-profiles`、`profile-overrides` 所依赖的字段面。

现在做，是因为它只需要仓库自带的 `GITHUB_TOKEN` 和一条月度 schedule，不引入新的运行时依赖，也不改动产品行为。

## What Changes

- 新增独立 workflow `.github/workflows/radar.yml`：每月 1 日 UTC 03:00 + 手动触发。**不修改 `ci.yml`**，失败不阻塞 release。
- 新增源清单 `packages/clashtui/src/radar/sources.ts`：每源声明仓库全名、关注路径、关注理由与配额。
- 新增两个阶段，严格分离：
  - **采集**（无模型调用）：把每个源的 releases、指定路径的提交、仓库元数据落成 `raw/*.json` artifact。
  - **摘要**（可选模型）：只读 `raw`，产出 `docs/radar/YYYY-MM.md`。
- 新增引用校验：摘要中每条结论的链接必须存在于本次 `raw`（字符串匹配），否则整条丢弃并计数。
- 新增身份核对：`full_name` 与配置不一致、`archived` 为真、`pushed_at` 早于阈值时，月报显式写出，不静默跟随重定向。
- 月报条目带稳定 ID（`R-YYYY-MM-NN`），人可直接在文件里追加 `→ change <name>` 或 `→ rejected: <理由>` 作为回写。
- 摘要结果直接提交到 `main`，但提交前断言 diff 只落在 `docs/radar/**`，越界即中止。
- 允许"本月无值得关注项"：源可达但没有命中相关性关键词时，月报如实写零条，不用填充条目凑格式。

非目标（明确不做）：

- 不做依赖升级自动化（renovate/dependabot 的职责）。
- 不自动创建 openspec change；从月报到 change 的选择始终由人做。
- 不把外部项目的 release notes 当作本项目行为的证据。
- 不引入 mihomo 最新版兼容门禁（那是独立的确定性 CI 工作，另开 change）。

## Capabilities

### New Capabilities
- `ecosystem-radar`: 按月采集外部同类项目与内核的变更，产出带原文引用、身份可核对、可人工回写状态的月报；采集与摘要分离，模型不可用时仍产出可读结果。

### Modified Capabilities
（无。本变更不改变任何产品侧行为契约。）

## Impact

- 新增：`.github/workflows/radar.yml`、`packages/clashtui/src/radar/**`、`packages/clashtui/scripts/radar/**`、`docs/radar/YYYY-MM.md`、`packages/clashtui/test/radar.test.mjs`。
- 修改：`packages/clashtui/package.json`（`radar:collect` / `radar:digest` 脚本）、`docs/UPSTREAM.md`（指向月报目录，说明其只作线索）、`docs/PITFALLS.md`（补充"重定向让改名不可见"条目）。
- 不影响：daemon 协议、`state/current.json` 结构、配置生成、TUI、CLI 现有命令。
- 外部依赖：仅 GitHub API，使用 Actions 自带的 `GITHUB_TOKEN`；模型调用可选，未配置时降级为确定性输出。
