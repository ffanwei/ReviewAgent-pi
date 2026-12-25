# CRB offline 50 PR · recall · phase6-refute-ranked（2026-12-23）

> 口径：CRB 50 PR / 173 golden / β=2；生成模型 `tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`），`reviewPriority.mr=recall`、`testFiles.skip=true`，单 rep；单判官 `deepseek-v4-pro` 单轮（官方 step2 → step2_5 → step3 → score_profiles）。官方判分读取 `reviews_all.json` 全量 findings。
> 实验开关：`limits.priorityExperiment=phase6-refute-ranked` + `limits.findingSelection={enabled:true,mode:"shadow"}`；其余同 2026-12-19 recall 基线。配置模板：`configs/crb-phase6-refute-recall-dsv41.jsonc`。
> 原始 stage：`work/official-phase6-refute-r/`；arm：`work/arms/tier-recall-phase6-refute/`；基线归档：`results/2026-12-19-crb-tier-dsv41/`（recall 臂）。

## 1. 总体成绩（官方 profile，β=2）

| Profile | 基线 P | 基线 R | 基线 F1 | 基线 F2 | 实验 P | 实验 R | 实验 F1 | 实验 F2 | 变化（P / R / F1 / F2） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| strict | 21.4 | 71.2 | 32.9 | 48.6 | 21.1 | 66.2 | 32.1 | 46.4 | −0.3 / −5.0 / −0.9 / −2.2pp |
| **core** | **22.9** | **68.4** | **34.3** | **49.0** | **22.6** | **63.3** | **33.3** | **46.5** | **−0.3 / −5.1 / −1.0 / −2.5pp** |
| all | 23.7 | 65.3 | 34.8 | 48.4 | 23.6 | 61.3 | 34.1 | 46.5 | −0.1 / −4.0 / −0.7 / −1.9pp |

TP / FP / FN：

- strict：99 / 363 / 40 → 92 / 343 / 47
- core：108 / 363 / 50 → 100 / 343 / 58
- all：113 / 363 / 60 → 106 / 343 / 67

**结论：recall 档明显回退**——FP 少 20 条但 TP 少 8 条，core R −5.1pp、F2 −2.5pp，P 仅 −0.3pp。Phase 6 在 recall 档不建议启用。

## 2. 生成与成本

| 指标 | recall 基线 | phase6-refute | 变化 |
|---|---:|---:|---:|
| findings | 515（10.3/PR） | 490（9.8/PR） | −25（−4.9%） |
| input tokens | 3,482,730 | 3,879,994 | +11.4% |
| output tokens | 2,510,167 | 3,112,669 | +24.0% |
| cache read tokens | 37,870,976 | 41,554,688 | +9.7% |
| 总 token | 43,863,873 | 48,547,351 | **+4,683,478（+10.7%）** |
| 平均单 PR 耗时 | 214.9s | 296.8s | **+38.1%** |
| 中位 / 最大耗时 | 185.3s / 640.1s | 283.8s / 711.5s | — |

## 3. Phase 6 核验与 shadow 选择层

- 候选/裁决：522 → findings 490；light 13（2.5%）/ deep 509；toolCalls 883 / toolBudget 1053；`budgetExhausted` 40/50 run，`contextTruncated` 11/50 run。
- 候选拦截：`VERIFICATION_FAILED` 24、`OUT_OF_SCOPE` 5、`DUPLICATE_ID` 3。
- 裁决分布（522 条）：`pass=false` 24（`impossible_failure_path` 13、`wrong_claim` 6、`out_of_hunk` 4、`evidence_insufficient` 1）；`pass=true` 498（`none` 311、`low_salience` 107、`style_nit` 42、`duplicate_root_cause` 29、`generic_advice` 9）；`coerced=0`、`synthetic=0`。
- shadow 选择层：490 → 439，dropped 51（`style_nit` 42、`generic_advice` 9），`keptUnverified=0`；因 `mode=shadow`，官方 `reviews_all` 仍为 490 条，不影响上表分数。

## 4. 产物

- `crb-r-phase6-refute-summary.json`（本归档汇总）
- `evaluations-deepseek-v4-pro.json`（官方 evaluations 原样副本）
- 配置模板：`configs/crb-phase6-refute-recall-dsv41.jsonc`
