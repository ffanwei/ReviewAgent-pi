# R-25 · 大 diff 跳过门与跳过上报

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

在发任何模型请求之前完成整次跳过判定，并让跳过路径保持与现有 `deliverSkip` 一致的收尾：

- 顺序：`no-reviewable-files` → `all-files-deleted` → `too-many-files` → `too-many-changed-lines` → `too-many-shards`；
- 跳过：exit 0、变更文件全集逐文件空 tips、固定结构总结写明原因与实测值、MCP 终态 `mrReviewSkip`；
- 片数超 `maxShards` 从「抛错」改为「跳过数据」，由 `runReview` 旧入口继续抛人话错误。

## 实现

- `run/review-run.ts`：`ReviewSkip` 新增四种原因与指标；`prepareReview` 接入 `measureDiffChangeMetrics` 与 `mrSkip` 阈值；捕获 `TooManyShardsError`。
- `run/shard-planner.ts`：`TooManyShardsError` 携带片数 / 上限。
- `cli/review-summary.ts`：新增 `skipped-by-limit` 零意见模板变体。
- `cli/delivery.ts`：跳过总结把具体原因放在固定四节之前。
- `cli/main.ts`：新跳过原因也带指标进总结。
- 测试：`review-admission.test.ts` 四种跳过 + 片数；`bin.process.test.ts` 51 文件端到端。

## 验收

- 51 文件、6500 变更行、纯删除、31 片均返回 skipped 数据，零模型请求。
- 51 文件 CLI：`mrReviewResult` 51 次空 tips → `saveReviewSummary` → `mrReviewSkip`，exit 0，stdout `skipped = too-many-files`。
- 跳过总结含具体阈值与「未检视任何文件」，不写「未发现缺陷」。
- 既有 `no-reviewable-files` / `diff-too-large` 行为不变。

## 证据

- 单测：`review-admission.test.ts` 11 项（4 种新跳过 + 片数错误改 skipped + 旧路径）。
- 进程：`bin.process.test.ts` 51 文件端到端——51 次空 `mrReviewResult`、总结含阈值、`mrReviewSkip`、exit 0、零模型请求。
- 回归：全包 138 files / 1558 passed / 1 skipped；`typecheck` 通过。
- 口径差异：跳过路径沿用 `deliverSkip` 既有契约**不写 audit / run.json**；原因与指标进入 skipped 数据、stderr 与总结。若后续要求落审计文件，需另立任务改跳过产物契约。
