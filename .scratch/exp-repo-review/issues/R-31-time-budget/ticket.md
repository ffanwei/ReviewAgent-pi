# R-31 · 时间预算与部分完成

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

- 注入时钟：85 分钟停止派发、110 分钟尽力中止在飞片；
- 未到达文件按空 tips 上报，不能把部分完成写成“未发现缺陷”；
- 部分完成且无 failed → exit 0 + `endTask`；
- 0 片完成且全部因预算截断 → `mrReviewSkip`；
- failed 保持 exit 1；
- 审计 `timeBudget`：dispatchStoppedAt / abortedAt / completed / notReached / files；
- 总结增加覆盖段。

## 实现

- `run/pass-runner.ts`：`RunPassesOptions.timeBudget` + `onSkipped`；串行 / 并行都在派发前检查 cutoff，在飞片用 `Promise.race` 尽力中止（底层 pass 继续收尾，结果丢弃）。
- `run/review-run.ts`：
  - `shardTimeBudgetOf`：`dispatch = mrHardMs − mrWrapUpMs − shardEstimateMs`，`abort = mrHardMs − mrWrapUpMs`；
  - `ReviewRunInput.now` 注入时钟；
  - `executeShardedPasses` 收集 not-started / aborted；0 片完成抛 `TimeBudgetExhaustedError`，入口转 `ReviewSkip{budget-exhausted}`；
  - `aggregateShards` 为未到达片补 `not-reached(budget)` 覆盖账本，审计 shards 增加 `not-reached` / `aborted`，结果携带 `timeBudget`；
  - partial 路径 `run.end` 记为 ok，`record.shards` 只保留已完成片。
- `cli/delivery.ts`：总结末尾追加 `### 覆盖` 段（完成 / 未到达片与文件），有缺口才出现。
- `cli/main.ts`：预算跳过复用现有 skip 交付（逐文件空 tips + `mrReviewSkip`），类型收窄兼容新 skip。
- 契约 / 审计写入：`TimeBudgetAudit`、`ShardAuditRecord.status` 扩展。

## 验收

- 6 文件 → 2 片：第一片完成、第二片未派发 → reviewed，`completedShards=1`、`notReachedFiles=["src/f5.ts"]`、审计 shard 状态 `ok / not-reached`、覆盖账本有 `notReached`。
- 两片都未派发 → `skipped` / `budget-exhausted`，携带全部文件与总片数。
- 串行停派 / 在飞中止（fake timer）均有 pass-runner 单测。
- failed 路径保持原语义：`runPasses` 仍抛最低片号错误，入口 exit 1。

## 证据

- `run/pass-runner.test.ts`：停派与 aborted 两条。
- `run/review-admission.test.ts`：partial 与零完成两条。
- 全包 141 files / 1595 passed / 1 skipped；`typecheck` 通过。

## 已知边界

- “中止”是尽力而为：底层 pass 没有取消令牌，超时后仍会继续到自然结束，只是结果不再进入聚合。
- 零片完成的预算跳过沿用既有跳过契约，不写 audit / `run.json`；原因、片数与文件清单进 skipped 数据与总结。
EOF