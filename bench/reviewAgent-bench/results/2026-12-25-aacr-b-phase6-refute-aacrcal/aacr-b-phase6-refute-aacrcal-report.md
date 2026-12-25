# AACR-Bench v2 · balanced（B 档）· phase6-refute-ranked + AACR 条件 shadow 验证（2026-12-25）

> 目的：在 AACR B 档（`reviewPriority.mr=balanced`）上复验上一轮 P 档离线得到的 AACR 条件 selection 配置；其他参数与上一轮 AACR P（2026-12-25 phase6 calibrated）一致。
> 口径：AACR-Bench v2 iterF91-108（main 39 + small69 69 = 108），生成 `tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`）、`reviewPriority.mr=balanced`、`priorityExperiment=phase6-refute-ranked`、`testFiles.skip=true`；单 rep；判官 `deepseek-v4-pro` 单轮、thinking disabled / max_tokens 8000；官方 eval 读取 `reviews_all.json`。
> 配置模板：`configs/aacr-phase6-refute-balanced-dsv41.jsonc`  
> selection（`mode=shadow`，不进入官方 `reviews_all`）：`minSalienceByReasonCode={duplicate_root_cause:0.30, low_salience:0.22, style_nit:0.28}`，`dropReasonCodes=[]`，`minSalience=0`，`maxPerPr=null`。
> 原始结果：`work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-balanced-aacrcal-{main,small69}/`；归档：本目录。

## 1. 总体结果

| 臂 | P | R | Balanced | findings | 命中生成 | 覆盖 GT / 676 | token | 平均耗时 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026-12-19 tier balanced（无 Phase 6） | 38.3 | 34.2 | 36.1 | 548 | 210 | 231 | 67.06M | 247.3s |
| 2026-12-25 P 档 phase6 calibrated（对照） | 42.2 | 29.4 | 34.7 | 429 | 181 | 199 | 74.23M | 245.4s |
| **本次 B 档 phase6 + AACR 条件 shadow** | **35.4** | **29.1** | **32.0** | 506 | 179 | 197 | 76.82M | 258.4s |
| 相对 B 档基线 | −2.9 | −5.0 | −4.1 | −42 | −31 | −34 | +14.6% | +4.5% |
| 相对 P 档 phase6 | −6.8 | −0.3 | −2.7 | +77 | −2 | −2 | +3.5% | +5.3% |

- 生成 108/108 ok（main 39 + small69 69），判分 108/108，缺失 0；耗时与 token 为 review-pi 生成统计（不含 judge）。
- 判分口径修正：首次 judge 误用了外部 `.env` 当前的 `JUDGE_MODEL=hy4-flash`，已废弃该结果并显式以 `JUDGE_MODEL=deepseek-v4-pro` 重跑 main/small69；本归档 metrics 均为 `deepseek-v4-pro`。

## 2. 分桶

| 数据集 | 条数 | findings | P | R | Balanced | expected GT | 覆盖 GT | 命中生成 | token |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| main | 39 | 253 | 31.6 | 25.5 | 28.2 | 341 | 87 | 80 | 36.32M |
| small69 | 69 | 253 | 39.1 | 32.8 | 35.7 | 335 | 110 | 99 | 40.50M |
| 合计 | 108 | 506 | 35.4 | 29.1 | 32.0 | 676 | 197 | 179 | 76.82M |

## 3. Phase 6 审计（108 任务）

- verdicts 610：`pass=true` 541、`pass=false` 69（11.3%）；`coerced=0`、`synthetic=0`。
- 验证深度：light 7 / deep 603；toolCalls 1103 / toolBudget 1253；`budgetExhausted` 任务 75/108；`contextTruncated` 任务 16/108。
- `pass=true` reasonCode：none 364、low_salience 110、duplicate_root_cause 50、style_nit 12、generic_advice 4、not_introduced 1。

## 4. shadow 选择层：AACR P 最优阈值未迁移到 B 档

将本次 shadow selected 集合按同一份 `deepseek-v4-pro` judge 标签离线重算：

| 集合 | 生成 | 命中生成 | 覆盖 GT | P | R | Balanced |
|---|---:|---:|---:|---:|---:|---:|
| 官方全部 findings | 506 | 179 | 197 | 35.4 | 29.1 | 32.0 |
| shadow selected（487） | 487 | 172 | 190 | 35.3 | 28.1 | 31.3 |
| 变化 | −19 | −7 | −7 | −0.1 | −1.0 | −0.7 |

被丢弃的 19 条按 reasonCode：

| reasonCode | 丢弃 | 其中命中 | 丢失 GT |
|---|---:|---:|---:|
| `duplicate_root_cause` | 7 | 0 | 0 |
| `low_salience` | 6 | 4 | 4 |
| `style_nit` | 6 | 3 | 3 |
| 合计 | 19 | 7 | 7 |

- `duplicate_root_cause<0.30` 在 B 档仍无损；问题来自 `low_salience<0.22` 和 `style_nit<0.28`——B 档生成分布与 P 档不同，这两个阈值在本次数据上吞掉 7 个命中/7 个 GT。
- **结论：AACR P 档离线校准的条件配置不能直接推广到 B 档，不能切 enforce；继续 shadow。** 若要以 B 档为目标，需要按 B 档标签重新校准条件阈值（至少收紧/移除 `low_salience`、`style_nit` 的条件丢弃），或仅保留 `duplicate_root_cause` 条件规则。

## 5. 产物

- `aacr-b-phase6-refute-aacrcal-summary.json`
- `metrics-aacrcal-main-deepseek-v4-pro.json`
- `metrics-aacrcal-small69-deepseek-v4-pro.json`
- 原始生成/审计（不入库）：`work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-balanced-aacrcal-{main,small69}/`
