# RQ-11 阶段六驳回候选判官补标（full139 三轮）

数据：full139 官方 flash 三轮 audit 中 `verification.verdicts[pass=false]` 的候选，按原 VerificationPack 提取为 AACR result 目录后用 deepseek-v4-pro 单轮 judge；映射按提取顺序与 metrics generated_comments 对齐。

| 轮次 | 驳回候选 | 命中 GT | 精确率 |
|---|---:|---:|---:|
| r1 | 89 | 27 | 30.3% |
| r2 | 98 | 30 | 30.6% |
| r3 | 83 | 28 | 33.7% |
| **合计** | **270** | **85** | **31.5%** |

- 提取/映射对齐失败 0 条；匹配 GT 指数覆盖 91 个（三轮去重）。

## 按 reasonCode

| reasonCode | 总数 | 命中 | 精确率 |
|---|---:|---:|---:|
| wrong_claim | 107 | 35 | 32.7% |
| not_introduced | 69 | 18 | 26.1% |
| impossible_failure_path | 51 | 22 | 43.1% |
| out_of_hunk | 36 | 8 | 22.2% |
| evidence_insufficient | 7 | 2 | 28.6% |

## 按 severity

| severity | 总数 | 命中 | 精确率 |
|---|---:|---:|---:|
| P0 | 2 | 1 | 50.0% |
| P1 | 27 | 13 | 48.1% |
| P2 | 146 | 46 | 31.5% |
| P3 | 95 | 25 | 26.3% |

## 对照：保留候选精确率（官方 unfiltered judge）

| 轮次 | findings | 命中 | 精确率 |
|---|---:|---:|---:|
| r1 | 874 | 265 | 30.3% |
| r2 | 874 | 276 | 31.6% |
| r3 | 873 | 280 | 32.1% |

## 结论

- 阶段六驳回候选补标精确率 85/270 = 31.5%，与保留候选的官方 unfiltered 精确率约 31.3–32.1% 基本一致：在该口径下驳回没有区分度，硬丢会损失约三分之一的真实命中候选。
- 按 reasonCode 分层：`out_of_hunk` 命中率最低（8/36=22.2%）可作为硬丢的主要保留项，但仍有 8 条命中；`impossible_failure_path` 最高（22/51=43.1%），`wrong_claim` 32.7%、`evidence_insufficient` 28.6%、`not_introduced` 26.1%，均不应无条件硬丢，建议降权保留/shadow 或二次复核。
- 按 severity：驳回候选里 P1 命中率 13/27=48.1%、P2 46/146=31.5%、P3 25/95=26.3%（P0 仅 2 条）；高严重级驳回候选的命中率并不低，不能按 severity 直接放行丢弃。
- 限制：这是生成候选后的 judge 补标，不是端到端重跑的真实 P/R/B；judge 单轮有噪声，reasonCode 由阶段六模型给出。
