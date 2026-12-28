# AACR-Bench v2 · balanced / recall 档在默认参数下的结果（2026-12-26）

> 目的：补齐 balanced 和 recall 两档在产品默认参数下的数据，与同日的 precision 档、以及 2026-12-19 未启用阶段六的三档基线对比。
> 口径：AACR-Bench v2 iterF91-108（main 39 + small69 69 = 108），v2 数据集，676 条参考意见；生成 `tencent/deepseek-v4.1-flash`，生成与判分并发均为 5；单判官 `deepseek-v4-pro` 单轮。官方指标读取 `reviews_all.json`；默认参数下 `reviews_eval.json` 的意见集合与之完全相同（已逐任务核对）。
> 配置：`reviewPriority.mr` 分别为 balanced、recall，其余为产品默认的筛选参数（阶段六开启、选择层 `enforce`、不设 salience 与原因码阈值、不限数量、`confidence.min=0`、不抑制 genericReview）。评测设置（如跳过测试文件）沿用 bench 固定配置，与 2026-12-19 基线一致。
> review-pi 版本：`a834425`。配置模板：`configs/aacr-default-balanced-dsv41.jsonc`、`configs/aacr-default-recall-dsv41.jsonc`。
> 原始结果：`work/aacr/results/iterF91-108/reviewpi/20261226-tier-{b,r}-{main,small69}/`（不入库）；归档：本目录。

## 1. 三档对比

| 档位 | 运行 | P | R | Balanced | 意见数 | 命中 | 命中 GT / 676 | token |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| precision | 基线（12-19，未启用阶段六） | 40.4 | 28.0 | 33.0 | 436 | 176 | 189 | 70.52M |
| precision | 默认参数（12-26） | 42.15 | 30.47 | 35.37 | 446 | 188 | 206 | 72.56M |
| balanced | 基线（12-19） | 38.3 | 34.2 | 36.1 | 548 | 210 | 231 | 67.10M |
| balanced | 默认参数（12-26） | 37.60 | 30.18 | 33.48 | 500 | 188 | 204 | 91.65M |
| recall | 基线（12-19） | 33.5 | 37.6 | 35.4 | 693 | 232 | 254 | 63.50M |
| recall | 默认参数（12-26） | 34.46 | 39.94 | 37.00 | 708 | 244 | 270 | 76.94M |

相对基线的变化：

| 档位 | P | R | Balanced | 意见数 | 命中 | 命中 GT |
|---|---:|---:|---:|---:|---:|---:|
| precision | +1.75 | +2.47 | +2.37 | +10 | +12 | +17 |
| balanced | −0.70 | −4.02 | −2.62 | −48 | −22 | −27 |
| recall | +0.96 | +2.34 | +1.60 | +15 | +12 | +16 |

- precision 档的收益在三次独立运行中一致（Balanced 比基线高 1.2 到 2.4）。
- balanced 档的回退在两次独立运行中一致（12-25 为 35.4 / 29.1 / 32.0）。
- recall 档另有同配置的第二轮结果，见第 2 节补充说明。
- token 消耗相对基线：precision +3%，balanced +37%，recall +21%。

## 2. 分桶

| 档位 | 数据集 | findings | 命中生成 | 命中 GT / expected | P | R | Balanced | token |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| balanced | main | 267 | 95 | 102 / 341 | 35.60 | 29.90 | 32.50 | 45.70M |
| balanced | small69 | 233 | 93 | 102 / 335 | 39.91 | 30.45 | 34.59 | 45.95M |
| recall | main | 381 | 120 | 133 / 341 | 31.50 | 39.00 | 34.85 | 38.64M |
| recall | small69 | 327 | 124 | 137 / 335 | 37.92 | 40.90 | 39.35 | 38.31M |

对应基线：balanced main 36.4 / 32.8 / 34.5、small69 40.3 / 35.5 / 37.7；recall main 32.5 / 39.0 / 35.5、small69 34.6 / 36.1 / 35.3。balanced 档两个子集都下降，recall 档第一轮两个子集都略升。

### recall 档第二轮

配置与第一轮相同（阶段六显式开启），生成并发为 2。实际使用的配置放宽了重试等待上限（`maxRetryAfterMs` 120000）与尝试次数（`reviewTurnAttempts` 6），只影响遇到限流时的重试。

| recall 档 | P | R | Balanced | 意见数 | 命中 | 命中 GT / 676 | token |
|---|---:|---:|---:|---:|---:|---:|---:|
| 基线（12-19，未启用阶段六） | 33.5 | 37.6 | 35.4 | 693 | 232 | 254 | 63.50M |
| 启用阶段六，第一轮 | 34.46 | 39.94 | 37.00 | 708 | 244 | 270 | 76.94M |
| 启用阶段六，第二轮 | 34.54 | 38.17 | 36.26 | 689 | 238 | 258 | 83.29M |

第二轮相对基线：P +1.04、R +0.57、Balanced +0.86。分桶：main 33.33 / 39.00 / 35.95（363 条，GT 133/341），small69 35.89 / 37.31 / 36.59（326 条，GT 125/335）。阶段六审计：裁决 748 条，驳回 36 条（4.8%），原因 wrong_claim 21、impossible_failure_path 13、out_of_hunk 2。

## 3. 阶段六审计（108 任务）

| 档位 | 裁决数 | pass=true | pass=false | 驳回比例 | 主要驳回原因 |
|---|---:|---:|---:|---:|---|
| precision（12-26） | 501 | 458 | 43 | 8.6% | impossible_failure_path 14、not_introduced 12、wrong_claim 12 |
| balanced（12-26） | 579 | 515 | 64 | 11.1% | wrong_claim 27、out_of_hunk 14、impossible_failure_path 12、not_introduced 10 |
| recall（12-26） | 742 | 709 | 33 | 4.4% | impossible_failure_path 17、wrong_claim 14 |

基线中原来的阶段六（在主会话内）在 108 个任务里只驳回了 4 条（precision）和 2 条（balanced、recall）。recall 档对 `not_introduced` 不作硬性驳回，所以驳回比例最低。

## 4. 观察

- **默认参数下三档的排序变了**。基线是 balanced（36.1）高于 recall（35.4）高于 precision（33.0）；启用阶段六后是 recall（37.00）高于 precision（35.37）高于 balanced（33.48）。
- **balanced 档被另外两档同时超过**。它与 precision 档的命中数相同（都是 188 条），但多 54 条意见、token 多 26%；它的意见数少于 recall 档，命中也更少（188 对 244）。balanced 档多报的存疑意见在启用阶段六后没有带来命中。
- **阶段六对 balanced 档的驳回最多**（11.1%）。被驳回的候选不进入判分，无法直接知道其中有多少是命中；balanced 档召回下降 4 个点与此相符，但因果关系没有单独验证。
- **recall 档在 AACR 上两轮都是正向，但幅度不同**。Balanced 比基线高 1.6 和 0.9，精确率两轮都高约 1.0 个点，召回高 2.3 和 0.6 个点；token 多 21% 和 31%。CRB 的 recall 档在 2026-12-23 的结果是回退的（core F2 49.0 降到 46.5，召回 68.4 降到 63.3）。
- **选择层无法弥补 balanced 档的下降**。离线校准显示，阶段六之后的任何选择层参数配置收益都不超过 0.2 个 Balanced 点（`.scratch/exp-review-quality/research/20261226-aacr-b-selection-calibration.md`，不重跑 judge 的离线重算）。

## 5. balanced 档关闭阶段六的对照

同一天、同一分支（`a834425`）上，balanced 档关闭阶段六与选择层（`priorityExperiment=none`），其余设置相同。模板 `configs/aacr-balanced-no-phase6-dsv41.jsonc`。运行期间模型网关间歇性返回 429，这份配置把 `maxRetryAfterMs` 放宽到 120000、`reviewTurnAttempts` 放宽到 6，只影响重试，不改变检视内容。

| balanced 档 | P | R | Balanced | 意见数 | 命中 | 命中 GT / 676 | token |
|---|---:|---:|---:|---:|---:|---:|---:|
| 基线，未启用阶段六（12-19，旧分支） | 38.3 | 34.2 | 36.1 | 548 | 210 | 231 | 67.10M |
| 关闭阶段六（12-26，当前分支） | 39.93 | 34.47 | 37.00 | 541 | 216 | 233 | 72.27M |
| 启用阶段六（12-26，当前默认） | 37.60 | 30.18 | 33.48 | 500 | 188 | 204 | 91.65M |

- 关闭阶段六后，balanced 档与 12-19 的基线相当（Balanced 高 0.9，在单轮运行的波动范围内）。当前分支上的其他改动没有拉低 balanced 档。
- 同一天、同一分支下，启用阶段六使 balanced 档少 41 条意见、少 28 条命中、少覆盖 29 条参考意见：Balanced 低 3.5，召回低 4.3，token 多 27%。
- 因此 balanced 档相对基线的回退来自阶段六。

## 6. 结论

- **precision 档**：阶段六是稳定收益，三次独立运行的 Balanced 比基线高 1.2 到 2.4。建议默认启用。
- **balanced 档**：阶段六是稳定回退，两次运行比基线低 2.6 和 4.1，同日对照低 3.5；阶段六之后的选择层参数无法弥补。建议默认不启用。
- **recall 档**：AACR 上两轮均为正向（+1.6、+0.9），CRB 上此前为回退（core F2 49.0 降到 46.5）。两个评测集结论相反，建议在当前代码上复跑一轮 CRB 的 recall 档后再决定是否默认启用。
- 关闭阶段六的 balanced 档（37.00）是这批结果里 Balanced 最高的配置之一，与启用阶段六的 recall 档（37.00）相同，两者区别是前者精确率更高、后者召回更高。

## 7. 产物

- `aacr-tier-default-summary.json`
- `metrics-balanced-{main,small69}-deepseek-v4-pro.json`
- `metrics-recall-{main,small69}-deepseek-v4-pro.json`
- `metrics-balanced-nophase6-{main,small69}-deepseek-v4-pro.json`
- `metrics-recall-round2-{main,small69}-deepseek-v4-pro.json`
