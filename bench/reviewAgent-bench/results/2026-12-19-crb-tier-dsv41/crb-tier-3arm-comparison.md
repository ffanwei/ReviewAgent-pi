# CRB offline 50 PR · 三档对照（reviewPriority.mr = precision / balanced / recall）· tencent/deepseek-v4.1-flash

> 生成：`tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`），`testFiles.skip=true`，`reviewPriority.mr` 三臂唯一变量（`repo=balanced` 固定），1 rep。
> CRB 专属 baseline：`mrSkip={maxFiles:null,maxChangedLines:null}`、`boundary.maxFiles/maxDiffLines=null`、`split.maxShards=40/maxShardsWarn=40`（同历史 CRB 配置）。
> 配置：`configs/crb-tier-{precision,balanced,recall}-dsv41.jsonc`；基线 review-pi：`fix/0.8-stability`（= dev + ADR-0155 三档开关）。
> 判分：官方 offline judge 管线（step2 抽取 → step2_5 去重 → step3 匹配 → `analysis/score_profiles.py --all-profiles --beta 2`），**单判官 `deepseek-v4-pro`、判一次（无多轮）**。
> 判官超时放宽（2026-12-19，见 `vendor/crb-official/PATCHES.md`）：step3 `LLM_CALL_TIMEOUT` 600s / `REVIEW_TIMEOUT` 3600s、step2_5 900s、step2 900s。
> 生成：三臂各 50/50 ok、0 skip、step3 errors=0、0 timeout。

## 1. 总体成绩（官方 profile，β=2）

| 臂 | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| precision | strict | 29.9 | 61.9 | 40.3 | 50.9 | 86 / 202 / 53 |
| precision | core | 31.5 | 58.9 | 41.1 | 50.2 | 93 / 202 / 65 |
| precision | all | 32.4 | 56.1 | 41.1 | 48.9 | 97 / 202 / 76 |
| balanced | strict | 25.9 | 68.3 | 37.5 | 51.5 | 95 / 272 / 44 |
| balanced | core | 27.7 | 65.8 | 39.0 | 51.6 | 104 / 272 / 54 |
| balanced | all | 28.4 | 62.4 | 39.1 | 50.4 | 108 / 272 / 65 |
| recall | strict | 21.4 | 71.2 | 32.9 | 48.6 | 99 / 363 / 40 |
| recall | core | 22.9 | 68.4 | 34.3 | 49.0 | 108 / 363 / 50 |
| recall | all | 23.7 | 65.3 | 34.8 | 48.4 | 113 / 363 / 60 |

## 2. balanced / recall 相对 precision 的 Δ（pp）

| 臂 | profile | ΔP | ΔR | ΔF1 | ΔF2 |
|---|---|---:|---:|---:|---:|
| balanced | strict | -4.0 | 6.5 | -2.7 | 0.5 |
| balanced | core | -3.9 | 7.0 | -2.1 | 1.4 |
| balanced | all | -4.0 | 6.4 | -2.0 | 1.4 |
| recall | strict | -8.4 | 9.4 | -7.3 | -2.3 |
| recall | core | -8.6 | 9.5 | -6.7 | -1.2 |
| recall | all | -8.7 | 9.2 | -6.3 | -0.6 |

## 3. 按文件数桶（官方 all profile，F1 / F2）

| bucket | precision F1/F2 | balanced F1/F2 | recall F1/F2 |
|---|---|---|---|
| 1 | 80.0 / 90.9 | 50.0 / 50.0 | 50.0 / 50.0 |
| 2-10 | 35.5 / 39.8 | 36.3 / 43.7 | 34.2 / 44.9 |
| 11-20 | 49.2 / 60.9 | 39.7 / 55.4 | 31.4 / 47.5 |
| 21+ | 40.8 / 51.3 | 41.9 / 55.9 | 38.7 / 54.3 |
| ALL | 41.1 / 48.9 | 39.1 / 50.4 | 34.8 / 48.4 |

## 4. 成本

| 臂 | PRs | findings | token | 均时(s) |
|---|---:|---:|---:|---:|
| precision | 50 | 334 | 43,829,446 | 200 |
| balanced | 50 | 409 | 41,808,368 | 196 |
| recall | 50 | 515 | 43,863,873 | 215 |

## 5. 与历史 CRB DSV41（balanced + noskip，同单判官）对照

| profile | 历史 balanced+noskip P/R/F1/F2 | 本次 balanced+skip P/R/F1/F2 | ΔF2 |
|---|---|---|---:|
| strict | 24.3 / 69.1 / 36 / 50.5 | 25.9 / 68.3 / 37.5 / 51.5 | 1.0 |
| core | 26.2 / 67.1 / 37.7 / 51.1 | 27.7 / 65.8 / 39.0 / 51.6 | 0.5 |
| all | 26.9 / 63.6 / 37.8 / 50 | 28.4 / 62.4 / 39.1 / 50.4 | 0.4 |

## 读法

- 同条件三臂（同模型/同 skip/同 CRB baseline/单判官单次）：档位越宽 → findings 越多（334 → 409 → 515，+22% / +54%）→ P 降、R 升；
- F1（以 P/R 等权）上 precision 最高（all 41.1 vs 39.1 vs 34.8）；**F2（官方 Overall 口径，更重召回）上 balanced 三个 profile 均最高**（strict 51.5 / core 51.6 / all 50.4），recall 在 F2 上三 profile 均最低（更多 FP 拖累）；
- 与 AACR-108 三档对照同向：balanced 相对 precision 是 P↓R↑、B/F2↑；recall 进一步拉 R 但 F2 反降；
- 历史 CRB DSV41 是 balanced+noskip，本次三臂均为 skip=true——skip 维度不同，跨版只作方向参考；本次 balanced+skip 的 F2 三 profile 略高于历史 balanced+noskip（+0.4 ~ +1.0pp）；
- 单 rep / 单判官、采样与判官方差存在；recall 臂的 step3 判分比另两臂快（40s/review vs ~100s）。
