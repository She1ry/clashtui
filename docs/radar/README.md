# docs/radar — 生态月报

每月由 `.github/workflows/radar.yml` 生成，记录外部同类项目与 Mihomo 内核的变更。

## 阅读前必须知道的事

- **月报只是线索，不是证据。** 每条都带原文链接；做任何判断前点回原文。
  上游 release notes 描述的是上游行为，不能直接当作本项目契约的依据。
- 条目带稳定 ID（`R-YYYY-MM-<hash>`），可直接在条目下回写处置：

  ```
  - → change some-openspec-change
  - → rejected: 与本产品无关，因为 ……
  ```

  重新生成时这些行按 ID 保留，正文改写不会覆盖处置结论。

## 生成方式

两阶段，严格分离（设计与理由见 `openspec/changes/ecosystem-radar/design.md`）：

1. **采集**（`npm run radar:collect`）：不调用任何模型，把每个源的 releases、
   关注路径提交与仓库元数据落成 `raw/<slug>.json`。改名 / 归档 / 停更 / 失败
   都记录在数据里，不阻断。
2. **摘要**（`npm run radar:digest`）：只读 `raw`，产出本目录的 `YYYY-MM.md`。
   引用校验为字面匹配：条目链接或摘录在 `raw` 中找不到的，整条丢弃并计数。

源清单是纯数据：`packages/clashtui/src/radar/sources.ts`（仓库、关注词、路径、
配额、失效阈值与"为什么看它"）。

## 离线重跑与本地手动生成

```bash
cd packages/clashtui
node scripts/radar/collect.mjs --out /tmp/radar-raw
node scripts/radar/digest.mjs --raw /tmp/radar-raw --month 2026-12 --out docs/radar
```

同一份 `raw` 重跑得到同样的条目与 ID。

## 可选模型层（默认关闭）

摘要默认不联网调用任何模型——不配置时月报照常生成，并如实标注
"未生成解释性摘要"。模型只负责写"解释"段落；其输出仍过引用校验，
伪造链接会被第 4 组校验丢弃，摘录与事实不受影响。

> GitHub Models 已于 2026-07-30 退役（playground、模型目录与推理 API 全部
> 下线），Actions 内置的 `GITHUB_TOKEN` 不再能免费调用模型。官方替代路径
> （`actions/ai-inference`、Agentic Workflows）按 Copilot 席位与 AI credits
> 计费。当前推荐任意 OpenAI 兼容端点 + 免费额度：每月一次调用绰绰有余。

启用需要在仓库配置（Settings → Secrets and variables → Actions）：

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| Secret | `RADAR_LLM_API_KEY` | 端点密钥 |
| Variable | `RADAR_LLM_BASE_URL` | OpenAI 兼容 base URL（以 `/v1` 结尾为宜） |
| Variable | `RADAR_LLM_MODEL` | 模型名 |
| Variable | `RADAR_LLM` | 置为 `1` 才启用；缺省或其他值一律关闭 |

四项齐备且 `RADAR_LLM=1` 时才会发起调用；任何失败（超时、非 2xx、
返回不可解析、解释里出现未采集的链接）都只降级为"解释不可用"或清空
对应解释，不会让月报缺失，也不会抛错阻塞 workflow。

## 停用

删除 `.github/workflows/radar.yml` 即可；本目录的历史月报无害，保留作记录。
