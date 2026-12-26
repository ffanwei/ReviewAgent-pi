# AACR-Bench v2 · precision · phase6-refute-ranked + 产品默认四码条件阈值 shadow 独立验证（2026-12-26）

> 目的：用一轮独立生成验证 2026-12-25 设为产品默认的四码条件阈值（`duplicate_root_cause<0.30 / low_salience<0.22 / style_nit<0.28 / generic_advice<0.35`）。
> 口径：AACR-Bench v2 iterF91-108（main 39 + small69 69 = 108），生成 `tencent/deepseek-v4.1-flash`、`reviewPriority.mr=precision`、`priorityExperiment=phase6-refute-ranked`，生成与判分并发均为 5；单判官 `deepseek-v4-pro` 单轮。官方 eval 读取 `reviews_all.json`。review-pi 版本：`exp/review-quality` @ `25a2e50`。
> 标注：第 1–3 节的官方数字来自 judge 输出；第 4 节的 shadow selected 与 `reviews_eval` 口径、第 5 节的差异分布均为**不重跑 judge 的离线重算（近似口径）**——同一份 judge 标签套用到不同集合，未对被丢弃后的集合重新判分。
> 配置模板：`configs/aacr-phase6-refute-precision-default-shadow-dsv41.jsonc`（与当时的产品默认一致，仅 `findingSelection.mode` 改为 `shadow`；`confidence.min=0.5`）。
> 原始结果：`work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-defaultshadow-main/` 与 `…/20261225-p-defaultshadow-small69/`（不入库）；归档：本目录。

## 1. 总体结果（官方，`reviews_all`）

| 臂 | P | R | Balanced | findings | 命中生成 / 生成 | 命中 GT / 676 | token |
|---|---:|---:|---:|---:|---:|---:|---:|
| precision 基线（2026-12-19） | 40.4 | 28.0 | 33.0 | 436 | 176 | 189 | 70.52M |
| phase6-refute（2026-12-23） | 41.8 | 29.0 | 34.2 | 431 | 180 | 196 | 76.17M |
| 校准 shadow（2026-12-25） | 42.2 | 29.4 | 34.7 | 429 | 181 | 199 | 74.23M |
| **本次默认阈值 shadow（2026-12-26）** | **42.15** | **30.47** | **35.37** | 446 | 188 | 206 | 72.56M |

- 生成 108/108、判分 108/108，缺失样本 0；平均任务时长 226.5s。
- 相对基线 +1.75 / +2.47 / +2.37：Phase 6 本体在第三轮独立生成上仍是正收益。

## 2. 分桶

| 数据集 | 条数 | findings | 命中生成 | 命中 GT / expected | P | R | Balanced | token |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| main | 39 | 227 | 89 | 96 / 341 | 39.21 | 28.15 | 32.77 | 35.93M |
| small69 | 69 | 219 | 99 | 110 / 335 | 45.21 | 32.84 | 38.04 | 36.63M |

## 3. Phase 6 与 shadow 审计（108 任务）

- verdicts 501：`pass=true` 458、`pass=false` 43；light 9 / deep 449；toolCalls 951 / budget 1089；`budgetExhausted` 任务 74/108、`contextTruncated` 任务 12/108。
- `pass=true` reasonCode：none 309、low_salience 93、duplicate_root_cause 42、style_nit 10、generic_advice 4。
- shadow 选择层：446 → 427，丢弃 19 条，其中 10 条为 judge 命中（损失 11 个唯一 GT）。

| 丢弃规则 | 丢弃 | 其中命中 |
|---|---:|---:|
| `style_nit < 0.28` | 7 | 3 |
| `duplicate_root_cause < 0.30` | 5 | 2 |
| `generic_advice < 0.35` | 4 | 4 |
| `low_salience < 0.22` | 3 | 1 |
| 合计 | 19 | 10 |

## 4. 结论：四码默认阈值未通过独立验证

| 口径 | 集合 | 生成 | 命中生成 | 命中 GT | P | R | Balanced |
|---|---|---:|---:|---:|---:|---:|---:|
| `reviews_all` | 官方全部 | 446 | 188 | 206 | 42.15 | 30.47 | 35.37 |
| `reviews_all` | shadow selected | 427 | 178 | 195 | 41.69 | 28.85 | 34.10 |
| `reviews_eval`（本轮产物） | 官方 | 408 | 172 | 189 | 42.16 | 27.96 | 33.62 |
| `reviews_eval`（本轮产物） | shadow selected | 394 | 164 | 181 | 41.62 | 26.78 | 32.59 |

- 在 `reviews_eval` 口径上，默认阈值使 Balanced 下降 1.03pp、召回下降 1.18pp，精确率也下降 0.54pp。
- `generic_advice < 0.35` 丢弃的 4 条全部是命中；该规则必须移除。
- 这组阈值是在 2026-12-25 那一轮生成上离线拟合得到的，每一条都贴在那一轮命中的最小 salience 上，换一轮生成就出现命中落入被丢弃区间的情况。

## 5. `reviews_eval` 相对 `reviews_all` 的差异（本轮）

共少 38 条（main 20、small69 18）：

| 来源 | 条数 | 其中 judge 命中 | 损失的唯一 GT |
|---|---:|---:|---:|
| `confidence.min=0.5` 过滤 | 32 | 11 | 11 |
| genericReview 抑制（可读性 P3 ×6、可测试性 P2 ×1） | 7 | 5 | 6 |
| 两项重叠（同一条） | −1 | 0 | 0 |
| `severity.min`、无语义 tips | 0 | 0 | 0 |

被置信度门过滤的 32 条全部通过了 Phase 6（`pass=true`），其中 11 条是 judge 命中。后续处理见 ADR-0157 修订（2026-12-26）：`confidence.min` 缺省改为 0 并由选择层执行。

## 6. 产物

- `aacr-p-default-shadow-summary.json`
- `metrics-defaultshadow-main-deepseek-v4-pro.json`
- `metrics-defaultshadow-small69-deepseek-v4-pro.json`
