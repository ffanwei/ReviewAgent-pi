# 0132. 检视目标预设：PR 准确率优先 / 全仓召回率优先

**状态**：已接受（2026-12-06）
**关联**：[ADR-0125](0125-diff-only-ablation.md)（diffOnly 消融）、[ADR-0128](0128-generic-review-suppress-p2-p3.md)（tips 抑制）
**范围**：改配置解析与全仓运行时取值；缺省从 `balanced` 切到 `mr: precision` / `repo: recall`，显式写 `balanced` 可恢复旧行为。

## Context

PR 检视与全仓检视的目标不同：

- PR 检视面向「这次改了什么」，下游直接看评论，误报成本高，应准确率优先；
- 全仓检视面向「仓库里还有哪些问题」，漏报成本高，应召回率优先。

现有配置只有零散的 `promptMode` / `diffOnly` / `maxRounds` / `coverage.repair` /
`evidence.mode` 等单点开关，用户要自己拼一套自洽的组合，且 PR 与全仓共用同一组
`limits`，无法分别取不同目标。

## Decision

新增 `limits.reviewPriority`：

```jsonc
"limits": {
  "reviewPriority": {
    "mr": "precision",   // PR / MR：准确率优先
    "repo": "recall"     // 全仓：召回率优先
  }
}
```

取值 `precision | balanced | recall`，缺省 `mr: "precision"`、`repo: "recall"`；显式写 `balanced` 恢复引入本开关之前的均衡行为。

1. **预设内容**（只改目标直接相关的键）：

| 键 | precision | balanced | recall |
|---|---|---|---|
| `promptMode` | `default` | `default` | `recall` |
| `loop.maxRounds` | 1 | 3 | 3 |
| `loop.phase5Sweep` | false | false | true |
| `evidence.mode` | `drop` | `warn` | `warn` |
| `coverage.repair.enabled` | false | false | true |
| `confidence.min` | 0.5 | 0.3 | 0 |
| `severity.min` | P2 | P3 | P3 |
| `genericReview.suppress` | P2/P3 + 三软类别 | 缺省 | 空 |

2. **显式键优先**：预设作底、用户配置逐叶覆盖。模板把受预设控制的键注释掉，
   所以只改 `reviewPriority` 即生效；需要单点微调时取消注释写出自己的值。
3. **两个 surface 各自解析**：`ResolvedConfig.limits` 是 PR 生效值，
   `ResolvedConfig.repoLimits` 是全仓生效值；全仓命令只读后者。旧调用方没有
   `repoLimits` 时回退 `limits`。
4. **`diffOnly` 不在预设内**：纯 diff 在带 GT 的测评集上 P 更高（44.1 vs 39.8），
   但干净 PR 的 FP/PR 未测；它保持独立路由开关，先过 clean-PR 误报测试再转正。
5. **全仓结构约束不变**：合成 diff 的 `findingScope=false`、`split=off`、边界全开、
   `mrFilter` 清空；预设只影响提示词、轮次、证据、补漏。`repoScan` 的轮次 / 工具预算
   仍由 `limits.repoScan` 与 CLI 显式控制，不随目标自动变化。
6. **缺省生效值**：`DEFAULT_MR_LIMITS` / `DEFAULT_REPO_LIMITS` 分别是两条 surface
   的解析结果；`DEFAULT_LIMITS` 保留为未应用预设的基线。

## Consequences

- 缺省即 `mr: precision` / `repo: recall`：PR 侧少轮、证据不接地即 drop、tips 少噪声；
  全仓侧放宽提示词、开补漏与补扫。需要旧均衡口径时显式写 `balanced`；
- `precision` 的 `evidence.drop` 会删掉无接地候选；若发现误删，显式写
  `limits.evidence.mode: "warn"` 即覆盖；
- 全仓 recall 的成本上升（补扫、补漏），需要按仓库规模调
  `repoScan.maxTotalTokens` / `groupTimeBudgetMs` 兜底；轮次与工具预算仍走
  `limits.repoScan`，不随目标自动提高。

## Validation

- `config.test.ts`：缺省 `mr=precision / repo=recall`、显式 balanced 恢复旧行为、两种目标分别解析、显式键覆盖、非法值 fail fast；
- `repo-spike/runtime.test.ts`：`repoLimits` 进入运行时，结构约束不随目标变化；
- 全量 `packages/review-pi` 测试通过（1528 passed / 1 skipped）；
- `pnpm --filter @baize/review-pi build` 通过；
- 生产误报门槛仍未过：clean-PR FP/PR 测试见
  `.scratch/exp-context-impact/final-routing-policy.md` §8。
