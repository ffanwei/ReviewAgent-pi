# M-02 文件分组计划

- Status: `done`
- 优先级：P0
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

把当前“按字符预算打包分片”升级为**确定性的文件级分组计划**：每个文件尽量完整地落在同一组，组大小有界，分组结果可审计。

## 背景

- 当前 split 以 `maxShardChars=120000`、`maxShards=12` 打包文件块；一个片里仍可能有很多文件，片内继续竞争注意力。
- 文件可能在截取处被拆开，覆盖账本只能标 `not-reached(truncated)`。
- 需要区分“请求大小有界”和“每文件有独立检视单元”。

## 方案（候选）

1. 以文件为最小单位，优先按目录/语言聚合；单文件超预算时显式截取并记录。
2. 组大小双上限：字符数 + 文件数；避免 20 个小文件挤成一片。
3. 输出 `groupPlan` 审计：组号、文件列表、字符数、截取、与旧 shard 的映射。
4. 同输入 + 同配置 → 同分组；文件不重复、不跨组（除显式截取）。
5. 先做零模型计划，不调模型；在 91 条上比较组数/片数分布。

## 验收

- 单测：确定性、无重复、文件不跨组、单文件超限显式记录。
- 91 条零模型：产出分组分布、最大组文件数、截取数；与当前 shard 数对比。
- 审计字段完整，能被 M-03 直接消费。
- 不改模型调用与 findings。

## Stage 0 结果（2026-11-24）

- 实现：`packages/review-pi/src/run/group-planner.ts`，`planGroups(diff, limits)`；未接入运行时。
- 单测：`group-planner.test.ts` 13 个用例；与 `shard-planner.test.ts` 共 28 个通过；typecheck/build 通过。
- 零模型数据：91 条实际送审 diff；当前 shard **91 条全部 1 片**。
- 推荐默认：`keyMode=directory`、`maxFilesPerGroup=5`、`maxGroupChars=120000`、`maxGroups=16`、`contextSummaryChars=8000`。
  - 91 条：**194 组**，均值 2.13 / 样本，最大 12，0 条超 16；输入开销 1.08x。
  - 34 条固定子集：**137 组**，均值 4.03 / 样本，最大 12。
  - 分档：2–5 文件保持 1 组；6–10 平均 2.69；11–20 平均 3.94；21+ 平均 8.75。
- 备选：`diff-order-files5` 169 组（缓存/顺序更稳）；`directory-files10` 137 组但 6–10 不拆。
- 产物：`bench/experiments/exp-multifile-recall-M02-20261124/`（README、`grouping-plan.{json,md}`、`group-plan-audit.json`、`analyze_grouping.mjs`）。
- 边界：运行时接入、config 键与 audit 字段归 M-03；当前不改变模型调用与 findings。

## 待决

- ~~分组键：目录、语言、文件数、字符预算，优先级如何组合~~ → Stage 0 推荐 `directory`；`diff-order` 为缓存备选，待 M-03 小样本比较。
- ~~组大小默认值~~ → 推荐 `maxFilesPerGroup=5`、`maxGroupChars=120000`、`maxGroups=16`。
- 是否允许一个文件跨组 → 不允许；同路径块先合并，单文件超预算显式截取。
- 与缓存前缀稳定性的关系：目录模式会改文件顺序，M-03 需量 cache 命中；必要时退回 `diff-order-files5`。
- 旧 shard 映射：当前旧 shard 全为 1，`blockIndexes` 足够；split 触发后需在 M-03 补映射。
