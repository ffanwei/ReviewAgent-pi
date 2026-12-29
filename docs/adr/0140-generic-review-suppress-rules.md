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

## 修订（2026-12-26，缺省规则改为空）

- **决策**（用户决策）：`limits.genericReview.suppress.rules` 缺省由「可测试性全等级 + 可读性 P3」改为 `[]`（不抑制）；`config init` 模板与 `PiAgent.example.jsonc` 同步。规则列表的形态、判定语义、规则 Skill 候选豁免、生效面（中文 tips 与 MCP 上报）都不变。
- **依据**：AACR-Bench v2 precision 档两轮独立生成（judge `deepseek-v4-pro` 单轮；不重跑 judge 的离线重算）。缺省规则每轮抑制 7 条通用检视意见，其中 5 条（2026-12-26 轮）与 2 条（2026-12-25 轮）是 judge 命中，合计 14 条中 7 条命中，高于整体约 42% 的命中率；去掉缺省规则后 Balanced 由 34.61 升到 35.37（本轮）、由 34.55 升到 34.68（上一轮）。
- **取舍**：Context 中「可测试性意见在任何严重级都缺少对提交者的行动价值，应整体隐藏」是产品策略判断。本次按评测中的命中数据改为默认展示；仍希望隐藏时，显式配置原来的两条规则即可。
- **影响范围**：MR 与全仓扫描两条路径都受影响。依据只来自 MR（AACR），全仓扫描没有对应的测评数据。
- **留痕**：规则为空时审计里不出现 `genericReview` 键，与此前显式配置 `rules: []` 的行为相同；配置了规则时，该键位于 `toolBudget` 与 `coverage` 之间。

## 修订（2026-12-29，生产默认抑制 P3 可读性/可维护）

- **决策**（用户决策）：`limits.genericReview.suppress.rules` 缺省改为：
  `[{ "severities": ["P3"], "categories": ["可读性", "可维护"] }]`，与 `limits.confidence.min=0.55`
  叠加作为生产降噪默认；`config init` 模板与 `PiAgent.example.jsonc` 同步。规则形态、生效面
  （中文 tips + MCP 上报）与规则 Skill 豁免不变；匹配时已知中文别名「可维护性」按「可维护」处理。
- **依据**（AACR v2.1 可运行集 neutral r2 与 CRB neutral 离线复算）：仅去 P3 可读性+可维护后，
  AACR r2 867→567 条（P 32.2→37.0、R 38.6→29.4、B 35.1→32.8），CRB core F2 47.9→50.2；
  再叠加 `confidence.min=0.55` 后 AACR 567→458 条（P 40.0、R 25.7、B 31.3），CRB core F2 51.7
  （strict 52.7 / all 50.3）。相比当前 neutral 默认显著减少用户可见噪声；AACR B 低于 neutral 默认，
  但高于/接近旧生产默认水平并提升 CRB F2。
- **取舍**：P3 可读性/可维护中仍有约 19%～26% 命中，保留在 `reviews_all` / stdout，仅在呈现层隐藏，
  可按需用配置恢复或查看全量。
- **回滚 / 评测口径**：显式配置 `"rules": []`（并可将 `limits.confidence.min` 设为 0）即恢复不过滤。
