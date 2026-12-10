# R-24 · 5 文件分片与片数护栏

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

把分片从「只有字符上限」扩成「字符 + 文件数」双约束：

- 触发：diff 字符 > `maxShardChars` **或** 可派发文件数 > `maxFilesPerShard`；
- 装箱单位是文件：同一路径的多个 `diff --git` 块先并成一个单元，按首次出现顺序装入；
- 每片最多 5 个去重文件；字符上限 120k；
- 片数 > `maxShardsWarn` 只告警；> `maxShards` 预检期报错并整次跳过；
- `split.enabled=false` 保持单遍老路径。

## 实现

- `run/shard-planner.ts`：`maxFilesPerShard`、文件单元装箱、去重文件列表。
- `run/review-run.ts`：触发条件加入 `dispatchFiles`；传 `maxFilesPerShard`。
- `cli/main.ts`：`run.start` 的片数超过告警线时打一行 stderr。
- 测试：`shard-planner.test.ts`、`review-admission.test.ts`。

## 验收

- 50 文件 → 10 片，每片 5 个；6 文件 → 2 片（5+1）。
- 同路径多块不被拆到两片。
- 字符未超但文件数超限也触发分片。
- 片数 > 30 在模型请求前报错；13–30 继续并告警。
- 现有字符截取路径与 `split.enabled=false` 回归不变。

## 证据

- 实现：`run/shard-planner.ts`（文件单元装箱、去重文件列表）、`run/review-run.ts`（文件数触发）、`cli/main.ts`（超告警线 stderr）。
- 单测：`shard-planner.test.ts` 18 项（50→10、6→2、同路径多块、非法预算）；`review-admission.test.ts` 文件数触发用例。
- 回归：全包 138 files / 1553 passed / 1 skipped；`typecheck` 通过。
- 说明：`limits.split.concurrency` 已在 R-22 改为默认 2；本任务只补文件维度，不重复改并发。
