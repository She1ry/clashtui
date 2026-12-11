# ecosystem-radar Specification

## Purpose

按月记录外部同类项目与 Mihomo 内核的变更，产出带原文引用、身份可核对、可人工回写状态的月报，供维护者筛选后自行决定是否进入 OpenSpec 变更。该能力只影响仓库内的文档与 CI，不改变产品运行时行为。

## Requirements

### Requirement: Source identity is verified, not assumed

源清单中每一项 SHALL 声明仓库全名与关注范围。采集 SHALL 核对返回的 `full_name` 与配置是否一致，并记录 `archived` 与 `pushed_at`。跟随 GitHub 重定向成功 SHALL NOT 被视为"源身份未变"的证据。

#### Scenario: Repository renamed upstream

- **WHEN** 某源返回的 `full_name` 与清单配置不同
- **THEN** 该源在月报中标记为"已改名"并同时列出配置名与实际名，不静默使用新名继续采集，也不把该源当作不可达

#### Scenario: Source archived or stale

- **WHEN** 某源 `archived` 为真，或 `pushed_at` 早于清单声明的失效阈值
- **THEN** 月报在该源的段落显式说明状态与阈值依据，条数照常记录，不将其显示为活跃

#### Scenario: Releases lag behind development

- **WHEN** 某源在窗口内没有新 release，但有新提交或新 tag
- **THEN** 月报分别陈述 release、提交与推送时间三项事实，不用"无更新"概括三者不一致的情况

### Requirement: Collection and summarization are separate stages

采集阶段 SHALL 不调用任何生成式模型，只把响应体落成可复查的 `raw` 工件。摘要阶段 SHALL 只以该 `raw` 工件为证据来源。

#### Scenario: No model credentials configured

- **WHEN** 未配置模型凭据
- **THEN** 仍产出结构完整的月报（分组、链接、计数、身份状态），并明确标注"未生成解释性摘要"，不把确定性输出表述为模型摘要

#### Scenario: Collection partially fails

- **WHEN** 某源请求超时、被限流或返回非 2xx
- **THEN** 该失败被写入月报的源状态段并带有原因与次数，未采到数据的源 SHALL NOT 从月报中消失

#### Scenario: Rerun after collection completes

- **WHEN** 用同一份 `raw` 工件重新生成月报
- **THEN** 产出内容一致，不重复记录条目、不改变已有条目 ID

### Requirement: Every claim is traceable to a collected response

月报中每条结论 SHALL 携带原文链接，该链接 SHALL 能在本次 `raw` 工件中找到。无法匹配的条目 SHALL 被丢弃并计数，SHALL NOT 保留为"参考建议"。

#### Scenario: Fabricated citation

- **WHEN** 摘要引用了 `raw` 中不存在的链接或标题
- **THEN** 该条被丢弃，月报的丢弃计数加一，输出中不出现该条

#### Scenario: Citation present but claim unsupported

- **WHEN** 链接存在，但条目文本不是对原文的直接摘录或明确改写
- **THEN** 该条以原始文本形式保留，SHALL NOT 附加未在原文出现的结论性描述

#### Scenario: All items dropped by verification

- **WHEN** 校验后合格条目为零
- **THEN** 月报仍生成，说明被丢弃条数与原因，不产出空的"建议"段落

### Requirement: Relevance filtering and per-source quota

每源 SHALL 有独立配额与关注范围。相关性 SHALL 由清单声明的关注词与路径决定，SHALL NOT 由"内容看起来有趣"决定。月报 SHALL 允许"本月零条"。

#### Scenario: High-cadence source

- **WHEN** 某源在窗口内的条目数超过其配额
- **THEN** 超出部分只计入统计数字，不展开正文；月报说明被截断的条数与筛选依据

#### Scenario: Nothing relevant this month

- **WHEN** 所有源都可达但没有条目命中关注词
- **THEN** 月报明确写"本月无命中项"，不生成占位条目或泛化建议

#### Scenario: Source outside the ecosystem

- **WHEN** 某候选源只是被引用的库或与 Mihomo 生态无关的工具
- **THEN** 它不进入清单；依赖库的版本变化由依赖升级机制负责

### Requirement: Digest entries have stable identity and human write-back

月报条目 SHALL 带有在窗口内稳定且可重算的 ID。人工追加的处置状态（采纳 / 否决）SHALL 在重新生成月报时保留。

#### Scenario: Same release appears twice

- **WHEN** 同一 release 因重跑或跨月边界被再次采集
- **THEN** 归并到同一 ID，不产生两条内容相同、ID 不同的条目

#### Scenario: Regenerate a month already reviewed

- **WHEN** 当月月报已有 `→ change <name>` 或 `→ rejected: <理由>` 的人工行，之后重新生成
- **THEN** 这些人工行按 ID 保留，正文变化不覆盖处置结论，不一致处显式标出

#### Scenario: Duplicate recommendation across months

- **WHEN** 上月已记录的条目在本月仍被采集到
- **THEN** 本月只写"承接 R-YYYY-MM-NN"的引用，不重复全文

### Requirement: Commit boundary is enforced

月度提交 SHALL 只包含 `docs/radar/**` 下的文件。提交前 SHALL 检查实际改动路径，出现越界文件时中止提交并报告。

#### Scenario: Stray file staged

- **WHEN** 生成过程顺带修改了 `docs/radar/` 以外的文件
- **THEN** workflow 在提交前失败并列出越界路径，不产生提交

#### Scenario: Nothing changed

- **WHEN** 本月没有新条目且已有月报内容不变
- **THEN** 不产生空提交，也不为制造提交而改写文件时间或格式

### Requirement: Radar failure never blocks releases

雷达 workflow SHALL 独立于既有 CI 与发布流程。其失败 SHALL NOT 阻止构建、测试或发布。

#### Scenario: Radar job fails

- **WHEN** 采集或摘要阶段失败
- **THEN** 既有 `ci.yml` 与 `release.yml` 的运行结果不受影响，失败仅体现在雷达自身的运行记录与月报的源状态段

#### Scenario: Digest contradicts product behavior

- **WHEN** 月报条目与本仓库 `openspec/specs/` 的既定契约不一致
- **THEN** 月报只作为线索，不构成修改产品的依据；是否变更契约仍按既有流程判断
