# 0128. 通用检视建议类抑制缺省扩到 P2/P3

**后续修订**（[ADR-0140](0140-generic-review-suppress-rules.md)，2026-12-08）：`suppress`
改为 `rules` 规则列表；缺省改为「可测试性全等级 + 可读性 P3」。本文的二维数组形态、
缺省值与「P0/P1 不抑制」边界被取代。

**状态**：已接受（2026-12-01）
**关联**：[ADR-0052](0052-tips-four-tier-severity-and-confidence-filter.md)（tips 四档与置信度过滤）、[ADR-0106](0106-tips-full-projection-with-unreported-log.md)（tips 全量投影）
**范围**：只改 `limits.genericReview.suppress.severities` 缺省值；分类集合、判定逻辑与生效面不变。

## Context

`limits.genericReview.suppress` 原缺省只压 `P3` × 三类软类别
（可维护 / 可读性 / 可测试性），且只作用于中文 tips 与 MCP 上报。
上线后平台侧仍反馈「可维护 / 可读性 / 可测试性」的意见偏多，其中大量是
`P2`（Minor）的轻微改进建议——它们有具体行号，但通常没有明确的失败场景，
对提交者的阅读负担接近 P3。

同时确认两条边界，避免误伤：

- `P0/P1` 即使落在三类软类别里也可能是真实高危缺陷（例如复制逻辑漂移、
  错误处理可读性差导致行为错误），**不能抑制**；
- 抑制是呈现层语义，`reviews_all.json` / stdout 仍保留全量，本地排查不受影响。

## Decision

缺省改为：

```jsonc
"genericReview": {
  "suppress": {
    "severities": ["P2", "P3"],
    "categories": ["可维护", "可读性", "可测试性"]
  }
}
```

- 判定不变：severity 命中 **且** category 命中才隐藏；
- 生效面不变：只影响中文 tips（`reviews_tips_zh.json`）与 MCP
  `mrReviewResult` / `fullRepoReportReviewResult`；`reviews_all.json` / stdout 全量；
- 规则 Skill 候选继续豁免；审计 / `run.json` 的 `genericReview` 留痕不变；
- 用户仍可显式配置 `["P3"]`（回到旧行为）、`[]`（关闭）或加入 `P1`。

## Consequences

- 平台侧三类软类别的 P2 噪声消失，tips 条数下降；
- 风险：模型可能把真实边界缺陷标成 P2 + 软类别，从而只在本地全量产物可见。
  审计已按 severity / category 记录抑制条数，可按需回退；
- 不使用 `P0/P1`：高危意见必须进入平台，宁可多报。

## Validation

- `generic-review-policy.test.ts`：缺省策略压 P2/P3 三类、P1 保留；
- `config.test.ts` / `config.process.test.ts` / `agent-review-loop.test.ts`：
  缺省值与审计留痕同步更新；
- `packages/review-pi` 全量测试通过。
