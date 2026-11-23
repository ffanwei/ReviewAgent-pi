# exp-multifile-recall · 多文件检视效果跟踪

> 分支：`exp-multifile-recall`（从 `exp-flow` @ `09870c7` 切出）
> 状态：active
> 更新：2026-11-23
> 设计依据：[`size-summary-2026-11-22.md`](../../../bench/aacr-bench-v2/ocr/full/size-summary-2026-11-22.md) + 本次按文件数复算
> 约定：每个任务一个目录 `issues/<task-id>/`，内含 `ticket.md`（详情票）与 `discussion.md`（讨论归档）；本文件只做索引、状态与验收证据。

## 目标

解决“文件数一多，检视 recall/覆盖明显下降”的问题。优先做**文件级分组、逐组独立检视、覆盖驱动枚举**，用同一 91 条集和文件分档验收。

**不做**：

- 不为追 benchmark recall 放开建议/风格/测试类意见；
- 不按 GT 类别做固定“镜头/清单”（F-06 的过拟合教训）；
- 不绕过 Evidence Gate，不用无证据候选换 recall；
- 不把“分片”直接等同于“分组”，先验证再改；
- 不先调 prompt 追分，先做文件级结构与覆盖。

## 现状证据

数据：91 条交集 / 588 GT，文件级语义 P/R/B，单轮 judge。文件数取 v3 覆盖账本里有 hunk 的文件。

| 文件数 | 样本 / GT | v3 P/R/B | OCR P/R/B | ΔB |
|---|---:|---|---|---:|
| 1 | 11 / 37 | 50.0 / 43.2 / **46.4** | 41.2 / 40.5 / 40.9 | **+5.5pp** |
| 2–3 | 25 / 103 | 32.4 / 24.3 / 27.7 | 30.3 / 28.2 / 29.2 | −1.5pp |
| 4–5 | 21 / 115 | 36.9 / 27.0 / 31.2 | 28.9 / 39.1 / 33.3 | −2.1pp |
| 6–10 | 13 / 105 | 43.8 / 27.6 / 33.9 | 34.2 / 43.8 / 38.4 | −4.5pp |
| 11–20 | 17 / 175 | 34.8 / 18.9 / 24.5 | 27.7 / 33.7 / 30.4 | −6.0pp |
| 21+ | 4 / 53 | 38.5 / 18.9 / 25.3 | 36.8 / 43.4 / 39.9 | −14.5pp |

机制证据（v3 单遍）：

- `rounds ≈ 1`，无 round-cap / output-truncated；不是跑不完。
- 工具调用/文件从 22.6 降到 2.1；每文件深度被摊薄。
- findings/样本 2.5 → 6.5，OCR 3.1 → 14.3，GT/样本 3.4 → 13.2；输出不随 GT 扩张。
- precision 各档仍有 32%–50%；问题主要是 recall，不是 precision。
- v3 是 F-02 之前的基线，审计无 `shards`；当前默认的分片效果没有 91 条质量数据。

## 状态图例

| 状态 | 含义 |
|---|---|
| `TODO` | 已登记，未开工 |
| `DOING` | 已开工；必须有一个 `issues/<task-id>/ticket.md` 且 `Status: claimed` |
| `BLOCKED` | 等外部条件（数据/决策/依赖） |
| `DONE` | 已合并/已验证；必须贴验收证据（测试、报告、commit） |
| `DROPPED` | 明确不做；必须写原因 |

## 目录约定

```text
.scratch/exp-multifile-recall/
  map.md                          # 本文件：索引 / 状态 / 验收证据
  issues/
    M-01-current-baseline/
      ticket.md                   # 详情票：方案、验收、待决问题
      discussion.md               # 讨论归档：按日期追加
    M-02-file-grouping/
    ...
```

- 开工：建 `issues/<task-id>/ticket.md`（`Status: claimed`），状态改 `DOING`。
- 讨论：每次讨论追加到同目录 `discussion.md`，按 `YYYY-MM-DD · 主题` 分段；只增不改历史结论，结论变化写新日期段。
- 本表「讨论」列必须指向对应 `discussion.md`；没有讨论文件的写 `—`。

## 当前默认口径

用于 M-01 和后续 A/B 的“当前默认”：

- `limits.split.enabled = true`，`maxShardChars = 120000`，`maxShards = 12`；
- `limits.split.concurrency` 默认 1；基准可用 8 缩短墙钟，但必须先确认 findings 等价；
- `stageCompression = off`，`retrieval` 全 0（ADR-0116 回退后）；
- `evidence.mode = warn`，`confidence.min = 0.3`；
- `coverage.repair` off，独立核验 off。

## 任务清单

| ID | 任务 | 对应问题 | 优先级 | 状态 | 验收（摘要） | 证据 / 备注 | 讨论 |
|---|---|---|---|---|---|---|---|
| M-01 | 当前默认 91 条基线复跑 | 没有“当前默认”的全量/文件分档基线 | P0 | TODO | 91/91；报告含 6 档 P/R/B、tools/文件、findings/GT、token、shard 分布 | 现有 v3 29.8% 无 F-02；full 23.7% 是 compact+预算实验配置 | [票](issues/M-01-current-baseline/ticket.md) · [讨论](issues/M-01-current-baseline/discussion.md) |
| M-02 | 文件分组计划 | 分片按字符打包，片内仍多文件；不是语义分组 | P0 | TODO | 确定性计划；文件不重复、尽量不拆；组大小/文件数有界；审计可见 | 先零模型跑 91，比较分组数与片数 | [票](issues/M-02-file-grouping/ticket.md) · [讨论](issues/M-02-file-grouping/discussion.md) |
| M-03 | 逐组独立检视 | 单遍注意力摊薄，工具/文件从 22.6 掉到 2.1 | P0 | TODO | 6+ 文件子集 B 提升；全量不回退 >2pp；tools/文件与 findings/GT 上升 | 控制 token/墙钟；复用候选门与证据门 | [票](issues/M-03-group-pass/ticket.md) · [讨论](issues/M-03-group-pass/discussion.md) |
| M-04 | 覆盖驱动候选枚举 | 到了但没报；输出不随 GT 扩张 | P1 | TODO | 每文件/组 candidate 或结构化 no-issue；recall 提升；precision 回退 ≤2pp | 不绕过 Evidence Gate；补看仅 no-signal | [票](issues/M-04-coverage-enumeration/ticket.md) · [讨论](issues/M-04-coverage-enumeration/discussion.md) |
| M-05 | 多文件评测与回归门禁 | 只看全量会掩盖分档退化 | P1 | TODO | 固定多文件子集 + 成对 run + bootstrap CI + 回归阈值 | 防止按 GT 类别过拟合 | [票](issues/M-05-multifile-eval/ticket.md) · [讨论](issues/M-05-multifile-eval/discussion.md) |

## 当前焦点

- [ ] **M-01**：先跑当前默认基线；没有它，M-03 的收益无法判断。
- [ ] **M-02**：可与 M-01 并行，先做零模型分组计划，不改模型调用。
- [ ] **M-03 / M-04**：等 M-01 基线和 M-02 计划结果后开工；先小样本 A/B，再全量。
- [ ] **M-05**：与 M-01 一起定义多文件子集，避免事后挑样本。

## 变更记录

- 2026-11-23：从 `exp-flow` 切出；导入 v3/OCR 文件分档证据；登记 M-01–M-05；明确当前默认口径与“不做”边界。
- 2026-11-23：确认 v3 基线为 F-02 前、审计无 `shards`；当前默认尚未跑 91 条质量。
