# exp-multifile-recall-M02-20261124 · 文件分组计划（Stage 0）

> 目的：零模型验证“按文件数 + 字符双上限、优先按目录聚合”的分组计划是否可行，并给 M-03 一个可消费的默认参数。
> 结论：可行；推荐 `directory-files5`。当前 91 条全部是单 shard，分组后会从 **91 片变成 194 组**，固定 34 条子集从 34 片变成 137 组。

## 实现

- 模块：`packages/review-pi/src/run/group-planner.ts`
  - `planGroups(diff, limits)`：确定性分组计划；
  - 双上限：`maxGroupChars` + `maxFilesPerGroup`；
  - 键模式：`diff-order` / `directory` / `language`；
  - 同路径多个 diff 块先合并，文件不重复、不跨组；
  - 单文件超预算按整 hunk 截取并留痕；
  - 小 MR 快速路径：文件数与字符都装得下时，不因目录/语言键强行拆组。
- 复用：`prepareFileBlock` 从 `shard-planner.ts` 导出，截取逻辑与现有分片一致。
- 单测：`group-planner.test.ts`，13 个用例；与 `shard-planner.test.ts` 共 28 个通过。
- 运行时未接入：不改变模型调用、findings、审计；接入归 M-03。

## 零模型结果

数据：M-01 off run 的实际送审 diff（91 条；固定子集 34 条）。
当前 shard：**91 条全部 1 片**（最大送审 diff 80,730 字符 < `maxShardChars=120000`）。

91 条对比（节选）：

| 变体 | 总组数 | 均值/样本 | 最大/样本 | 最大文件/组 | >5 文件组 | 输入开销 |
|---|---:|---:|---:|---:|---:|---:|
| 当前 shard | 91 | 1.00 | 1 | 53 | 34 | 1.00x |
| diff-order-files5 | 169 | 1.86 | 11 | 5 | 0 | 1.07x |
| **directory-files5** | **194** | **2.13** | **12** | **5** | **0** | **1.08x** |
| directory-files8 | 162 | 1.78 | 8 | 8 | 47 | 1.06x |
| directory-files10 | 137 | 1.51 | 6 | 10 | 48 | 1.04x |
| directory-files3 | 285 | 3.13 | 18 | 3 | 0 | 1.14x |
| language-files5 | 193 | 2.12 | 13 | 5 | 0 | 1.09x |

34 条子集：

| 变体 | 总组数 | 均值/样本 | 最大/样本 |
|---|---:|---:|---:|
| 当前 shard | 34 | 1.00 | 1 |
| diff-order-files5 | 112 | 3.29 | 11 |
| **directory-files5** | **137** | **4.03** | **12** |
| directory-files10 | 80 | 2.35 | 6 |

分档平均组数（`directory-files5`）：

| 文件数 | 1 | 2–3 | 4–5 | 6–10 | 11–20 | 21+ |
|---|---:|---:|---:|---:|---:|---:|
| 平均组数 | 1.00 | 1.00 | 1.00 | 2.69 | 3.94 | 8.75 |

- 2–5 文件保持 1 组（快速路径），避免小 MR 因跨目录被拆；跨目录时审计 key 记为 `(mixed)`。
- 6–10 开始拆组，21+ 平均 8.75 组、最大 12 组；
- 字符上限 40k–120k 影响很小（40k 只多 4 组），文件数是主要约束；
- 截取数为 0：当前数据没有单文件超 120k；截取路径由单测覆盖。

## 推荐默认

```json
{
  "keyMode": "directory",
  "maxFilesPerGroup": 5,
  "maxGroupChars": 120000,
  "maxGroups": 16,
  "contextSummaryChars": 8000
}
```

- 91 条：194 组，均值 2.13 / 样本，最大 12，0 条超过 16；
- 34 条子集：137 组，均值 4.03 / 样本，最大 12；
- 输入开销约 1.08x（含 `otherFilesSummary` 重复）；
- 备选 `diff-order-files5`：169 组，更少、顺序更稳定，但同目录不聚合；
- 不建议 `files3`：21+ 出现 18–19 组、2 条超 12，请求数偏高；
- 不建议 `files10`：6–10 档仍是 1 组，等于没拆。

## 产物

- 本目录：
  - `analyze_grouping.mjs`：零模型分析脚本
  - `grouping-plan.json` / `grouping-plan.md`：全部变体的汇总与分档
  - `group-plan-audit.json`：推荐默认下逐实例组号、文件、字符、`blockIndexes`、截取数、摘要字符（不含 diff 全文）
- 单测：`packages/review-pi/src/run/group-planner.test.ts`

复现：

```bash
pnpm --filter @baize/review-pi build
node bench/experiments/exp-multifile-recall-M02-20261124/analyze_grouping.mjs
```

## 风险 / 待决

- **请求数放大**：91 条从 91 次检视变 194 次；34 条子集从 34 次变 137 次。M-03 必须先量 token/墙钟，超预算时退回 `directory-files10` 或 `files8`。
- **目录键的语义**：当前用顶层目录；是否改为“目录前缀 + 语言”组合，需要 M-03 小样本验证。
- **cache 前缀**：目录模式会改变文件顺序，可能影响缓存命中；`diff-order-files5` 是缓存更稳的备选。
- **旧 shard 映射**：当前数据旧 shard 全为 1，`blockIndexes` + `oldShards` 足以还原（1:1）；若以后 split 触发，需要在 M-03 接入时补 shard 映射。
- **config 键**：`limits.group.*` 尚未加入配置；M-03 接入时再定默认与审计字段。
