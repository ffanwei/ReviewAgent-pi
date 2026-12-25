# CRB offline · precision · phase6-refute-ranked 小样本 12 PR（2026-12-23）

> 目的：在带 `audit.verification.verdicts[]` 持久化的 precision 配置下，对 12 个分层 PR（4 个后置拦截/lost-TP PR + 4 个 token 异常 PR + 2 个保留未匹配 PR + 2 个对照 PR）补官方判分，并与同 12 PR 基线/全量 P 实验对照。
> 口径：CRB 官方 judge 管线（step2 → step2_5 → step3 → score_profiles `--all-profiles --beta 2`），生成 `tencent/deepseek-v4.1-flash`、judge `deepseek-v4-pro` 单轮、单 rep；官方判分读取 `reviews_all.json`。
> 配置：`reviewPriority.mr=precision`、`priorityExperiment=phase6-refute-ranked`、`findingSelection={enabled:true,mode:"shadow"}`、`testFiles.skip=true`；配置模板 `configs/crb-phase6-refute-precision-dsv41.jsonc`。
> 原始 stage：`work/official-phase6-refute-small12/`；arm：`work/arms/tier-precision-phase6-refute-small12/`。

## 1. 官方成绩（同 12 PR 子集）

| 臂 | Profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| precision 基线（同 12 PR） | strict | 28.9 | 70.6 | 41.0 | 54.8 | 24 / 59 / 10 |
| precision 基线（同 12 PR） | core | 30.6 | 68.4 | 42.3 | 54.9 | 26 / 59 / 12 |
| precision 基线（同 12 PR） | all | 30.6 | 65.0 | 41.6 | 53.1 | 26 / 59 / 14 |
| **small12 phase6（本条）** | strict | **31.7** | **76.5** | **44.8** | **59.6** | 26 / 56 / 8 |
| **small12 phase6（本条）** | **core** | **34.1** | **76.3** | **47.2** | **61.2** | **29 / 56 / 9** |
| **small12 phase6（本条）** | all | **34.1** | **72.5** | **46.4** | **59.2** | 29 / 56 / 11 |
| precision phase6 全量（同 12 PR） | core | 26.8 | 57.9 | 36.7 | 47.0 | 22 / 60 / 16 |

core 相对同 12 PR 基线变化：**P +3.5pp / R +7.9pp / F1 +4.9pp / F2 +6.3pp**。

**重要限制**：同一 12 PR 上，全量 P 实验（同配置、另一次独立生成）core 仅 26.8/57.9/36.7/47.0，低于基线和小样本；该样本为特意挑选的分层子集且生成方差大，**不能把 small12 的增益外推为 Phase 6 全量效果**，仅用于验证该子集上行为及裁决可解释性。

## 2. findings 与成本

| 指标 | precision 基线（同 12） | small12 phase6 | 全量 P 同 12 PR |
|---|---:|---:|---:|
| findings | 95（7.92/PR） | 95（7.92/PR） | 87（7.25/PR） |
| input tokens | 749,834 | 964,016 | 897,798 |
| output tokens | 607,121 | 802,073 | 826,903 |
| cache read tokens | 8,338,176 | 10,714,112 | 12,212,224 |
| 总 token | 9,695,131 | **12,480,201（+28.7%）** | 13,936,925 |
| 平均 / 中位耗时 | 212.1s / 215.8s | 342.0s / 342.9s | 293.1s / 283.2s |

## 3. Phase 6 核验与 shadow 选择层

- 裁决：107 条候选全部持久化（`verification.verdicts` 107/107）；`pass=false` 6、`coerced=0`、`synthetic=0`。
- reasonCode：`none` 71、`duplicate_root_cause` 14、`low_salience` 13、`wrong_claim` 5、`generic_advice` 2、`style_nit` 1、`impossible_failure_path` 1。
- 候选拦截：`VERIFICATION_FAILED` 6、`OUT_OF_SCOPE` 5、`DUPLICATE_ID` 1（总 findings 95）。
- budgetExhausted 9/12，contextTruncated 1/12。
- shadow 选择层：丢 3 条（`generic_advice` 2：calcom#22532、discourse 4f8aed2；`style_nit` 1：grafana#94942），不改官方 `reviews_all`。

## 4. 产物

- `crb-p-phase6-refute-small12-summary.json`
- `evaluations-deepseek-v4-pro.json`
- 配置模板：`configs/crb-phase6-refute-precision-dsv41.jsonc`
