# 0140. 通用检视抑制改为规则列表

**状态**：已接受（2026-12-08）
**关联**：[ADR-0128](0128-generic-review-suppress-p2-p3.md)（被本文取代其缺省与二维数组形态）、[ADR-0052](0052-tips-four-tier-severity-and-confidence-filter.md)（tips 四档与置信度过滤）、[ADR-0106](0106-tips-full-projection-with-unreported-log.md)（tips 全量投影）
**范围**：`limits.genericReview.suppress` 的数据形态、缺省值与审计 `policy` 形状；生效面不变。

## Context

ADR-0128 的 `suppress` 只有两个全局数组：

```jsonc
"severities": ["P2", "P3"],
"categories": ["可维护", "可读性", "可测试性"]
```

判定是笛卡尔积：severity 命中 **且** category 命中。它无法表达「P3 只压可读性、P2 只压可维护」这类按类别分别配置的策略；任何想让两个维度不同组合的诉求，都只能被迫扩大或缩小整组。

同时，缺省策略需要调整：可测试性类意见在任何严重级都缺少对提交者的行动价值，应整体隐藏；可读性只隐藏 P3 建议。这取代 ADR-0128「P0/P1 不抑制」的边界——边界收窄为「除可测试性外，P0/P1 不抑制」。

## Decision

`suppress` 改为规则列表：

```jsonc
"genericReview": {
  "suppress": {
    "rules": [
      {
        "severities": ["P0", "P1", "P2", "P3"],
        "categories": ["可测试性"]
      },
      {
        "severities": ["P3"],
        "categories": ["可读性"]
      }
    ]
  }
}
```

语义：

- 命中**任一**规则即抑制；规则之间是 OR；
- 单条规则内 severity 命中 **且**（`categories` 为空 或 category 命中）；
- 单条规则 `severities` 为空 = 该规则不生效；`categories` 为空 = 不限类别；
- `rules: []` = 完全关闭抑制；
- 旧字段 `severities` / `categories` 仍被识别（装载期告警），自动折算为一条规则，旧配置行为不变；
- `rules` 与旧字段同时出现时，`rules` 生效，旧字段被忽略并告警。

生效面不变：只影响中文 tips（`reviews_tips_zh.json`）与 MCP
`mrReviewResult` / `fullRepoReportReviewResult`；`reviews_all.json` / stdout 全量；
规则 Skill 候选继续豁免。

审计 / `run.json` 的 `genericReview.policy` 随之改为
`{ rules: [{ severities, categories }, …] }`；`dropped` / `bySeverity` / `byCategory`
继续按实际抑制条目统计。

## Consequences

- 可按 severity / category 组合分别配置，不再受笛卡尔积限制；
- 缺省下「可测试性」意见全等级不进 tips / MCP（`reviews_all` 仍保留）；
- 旧配置无需迁移即可继续工作，但会收到一条废弃告警；
- 审计读者需要适配 `policy.rules` 的新形状；
- 该过滤器仍是呈现层语义，不改变候选生成、证据门与 findings 真源。
