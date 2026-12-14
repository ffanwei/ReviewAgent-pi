# O-01 · MR 检视与 Repo 检视产物目录结构不一致（尤其分片 / 分组）

- Status: TODO
- Type: task
- Branch: 未开分支（建议 `exp/output-layout` 或 0.7.5 线）
- Created: 2026-12-14
- Priority: P2（可维护性 / 下游接入成本；不改检视结果）
- Area: `run/pass-runner.ts`、`run/review-run.ts`、`run/run-record.ts`、`repo-spike/run.ts`、`repo-spike/job.ts`、`cli/main.ts`、`export/*`、`observability/run-stats.ts`、文档
- 关联：[spec.md](../../spec.md)、[discussion.md](discussion.md)

## 现象

同一套 `runs/` + `audit/` 内核，在分片 / 分组时派生出两套互不相同的目录形态：

- **MR 分片**：单元产物在 `<task>/runs/shards/attempt-<entryTs>/sNN/`，单元审计在**平行的** `<task>/audit/shards/attempt-<entryTs>/sNN/<runId>.json`。
- **Repo 分组**：单元产物在 `<task>/runs/<slug>/runs/...`，单元审计在 `<task>/runs/<slug>/audit/...`；路径出现两次 `runs`，审计不在任务级 `audit/` 下。

由此还派生出一组不一致：任务级记录（`run.json` vs `job.json`）、任务级审计（MR 有、Repo 无）、聚合结果位置（`runs/reviews_all.json` vs `<task>/repo-review-result.json`）、tips / trace（Repo 不产）、重试语义（MR 无、Repo 覆盖式重试）、`review-stats.json` 相对路径基准（`<task>/runs` vs `<task>`）。

## 最小复现

```bash
# MR 分片（2 片）
review-pi review --repo <repo> --mr-diff <two-file.diff> \
  --config <split.maxFilesPerShard=1, split.concurrency=2> --taskId mr-t1

# Repo 分组（至少 2 组）
review-pi repo-review --repo <repo> --taskId repo-t1
```

观察：

1. MR：`runs/shards/attempt-*/s01|s02/` 与 `audit/shards/attempt-*/s01|s02/` 两棵平行树。
2. Repo：`runs/g001-*/runs/` 与 `runs/g001-*/audit/`，无任务级 `runs/run.json`、无 `audit/<runId>.json`。
3. `review-pi export --taskId repo-t1 --tasks-dir <root>` 报「任务目录里没有 run.json」。

## 期望 / 实际

| 维度 | 期望（目标布局） | 实际（0.7.4） |
|---|---|---|
| 单元产物 | `<task>/runs/<kind>/<unit>/...` | MR 符合；Repo 为 `runs/<slug>/runs/...` |
| 单元审计 | `<task>/audit/<kind>/<unit>/<runId>.json` | MR 符合；Repo 为 `runs/<slug>/audit/...` |
| 路径 `runs/runs` | 不存在 | Repo 存在 |
| 任务级记录 | `runs/run.json`（两种模式都有） | MR 有；Repo 只有 `job.json` |
| 任务级聚合审计 | `audit/<aggRunId>.json` | MR 有；Repo 无 |
| export | `--taskId` 对两种模式都可用 | Repo 不可用 |
| 重试 | 每次尝试独立目录，旧审计不丢 | Repo 覆盖 `run.json`，旧审计/转录成孤儿 |
| 统计相对基准 | 统一相对 `<task>` | MR 相对 `<task>/runs`；Repo 相对 `<task>` |

## 影响面

- **下游脚本**：必须按模式写两套「找单元目录 / 找审计」的规则。
- **export / trace**：Repo 任务无法 export；Repo 无 `opencode-trace/`。
- **排障**：Repo 重试后 `job.json` 只指向最后一次，旧 `audit/<runId>.json` 无索引。
- **文档**：设计文档与实现不一致，接入方按文档会找不到 `reviews_tips_zh.json` / `runs/audit/`。
- **不涉及**：检视结果、findings、MCP 报文、stdout、退出码、`repo-review-result.json` 的既有消费者（路径保持不变）。

## 证据

- 真实 MR 分片：`.scratch/fix-0.7.4/results/b01-b02-shard-20261212-2/`。
- 真实 Repo 分组：`.tmp-b01/repo-real-2/`（主仓工作区），产物树见 discussion。
- 代码落点：
  - MR 分片目录：`packages/review-pi/src/run/pass-runner.ts:759-789`
  - 双根 helper：`packages/review-pi/src/run/run-record.ts:232-239`
  - Repo 组根：`packages/review-pi/src/repo-spike/run.ts:471-477`
  - Repo 组记录 / reviews 路径：`packages/review-pi/src/repo-spike/job.ts:272,296`
  - Repo 重试复用目录：`packages/review-pi/src/repo-spike/run.ts:494-501`
  - 统计路径基准：`packages/review-pi/src/observability/run-stats.ts:683-708`（MR）vs `:413-418`（Repo）
  - export 只读任务级 `runs/run.json`：`packages/review-pi/src/export/session-export.ts:185-199`

## 稳定复现

必现。任意 MR 分片 / Repo 多组运行都能观察到；Repo export 失败必现。

## 初步归因

两条产品线各自组装「单元布局」：MR 在 `pass-runner.ts` 里直接派生 `runDir` / `auditDir`；Repo 把每组当成一个完整的 `runsRoot` 传给 `runReviewOutcome`，于是 `runDirPath(runsRoot)` / `auditDirPath(runsRoot)` 在内层再展开一次。缺少一个跨模式的「单元布局」单点定义。

## 优先级建议

P2：不影响检视正确性，但有稳定的 workaround（按模式写两套脚本）；Repo export 缺失对评测/复盘影响更大，若近期要消费 Repo 产物可升 P1。

## 验收口径

1. golden tree 测试覆盖：MR 单遍 / MR 2 片 / Repo 1 组 / Repo 2 组 + 1 次重试；断言无 `runs/runs`、单元审计位于 `<task>/audit/<kind>/<unit>/`。
2. `review-stats.json.runs[]` 的所有相对路径都能从 `<task>` 解析。
3. `review-pi export --taskId <repo-task> --tasks-dir <root>` 成功返回各组转录。
4. 真实运行：MR 2 片、Repo 2 组（含一次重试）产物与 golden tree 一致。
5. `pnpm test` / `pnpm typecheck` / `pnpm build:dist` 通过；文档同步。
