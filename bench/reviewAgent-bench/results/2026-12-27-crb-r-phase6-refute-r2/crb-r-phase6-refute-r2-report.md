# CRB offline 50 PR · recall · phase6-refute-ranked 复核轮（2026-12-27）

> 目的：在当前代码上复跑 CRB 的 recall 档并显式开启阶段六，检验 2026-12-23 那轮的回退是否复现，作为「recall 档是否默认启用阶段六」的依据。
> 口径：CRB 50 PR / 173 golden / β=2；生成模型 `tencent/deepseek-v4.1-flash`，`reviewPriority.mr=recall`、`testFiles.skip=true`，单 rep，生成并发 4；单判官 `deepseek-v4-pro`（官方 step2 → step2_5 → step3 → score）。官方指标读取 `reviews_all.json`。
> 配置模板：`configs/crb-default-recall-dsv41.jsonc`（`priorityExperiment=phase6-refute-ranked` + 选择层 `enforce`，阈值为空）。实际使用的配置放宽了重试等待上限与尝试次数（`maxRetryAfterMs` 120000、`reviewTurnAttempts` 6），只影响遇到限流时的重试。
> review-pi 版本：`27c7216`。数据：仓内 `work/` 路径在 Windows 下解包会超出路径长度上限，本轮通过 `CRB_DATA_ROOT` 沿用外部评测目录中已解包的同一份数据包。
> 原始产物：`work/arms/recall-p6-r2/`、`work/official-phase6-refute-r2/`（不入库）；归档：本目录。

## 1. 总体成绩（官方 profile，β=2）

| Profile | 运行 | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| strict | 基线（12-19，未启用阶段六） | 21.4 | 71.2 | 32.9 | 48.6 | 99 / 363 / 40 |
| strict | 启用阶段六（12-23） | 21.1 | 66.2 | 32.1 | 46.4 | 92 / 343 / 47 |
| strict | 启用阶段六（本轮） | 22.5 | 69.8 | 34.0 | 49.1 | 97 / 334 / 42 |
| **core** | 基线（12-19） | **22.9** | **68.4** | **34.3** | **49.0** | 108 / 363 / 50 |
| **core** | 启用阶段六（12-23） | **22.6** | **63.3** | **33.3** | **46.5** | 100 / 343 / 58 |
| **core** | 启用阶段六（本轮） | **24.3** | **67.7** | **35.7** | **49.9** | 107 / 334 / 51 |
| all | 基线（12-19） | 23.7 | 65.3 | 34.8 | 48.4 | 113 / 363 / 60 |
| all | 启用阶段六（12-23） | 23.6 | 61.3 | 34.1 | 46.5 | 106 / 343 / 67 |
| all | 启用阶段六（本轮） | 25.6 | 66.5 | 37.0 | 50.4 | 115 / 334 / 58 |

本轮相对基线（core）：P +1.4、R −0.7、F1 +1.4、F2 +0.9；TP 少 1 条，FP 少 29 条。

## 2. 生成与成本

| 指标 | recall 基线 | 启用阶段六（12-23） | 启用阶段六（本轮） |
|---|---:|---:|---:|
| findings | 515 | 490 | 514 |
| 总 token | 43.86M | 48.55M | 53.15M |
| 平均单 PR 耗时 | 214.9s | 296.8s | 267.5s |

本轮 token 比基线多 21%，比 12-23 那轮多 9%。

## 3. 阶段六核验

- 裁决 537 条：`pass=true` 521、`pass=false` 16（3.0%）；12-23 那轮为 522 条、`pass=false` 24（4.6%）。
- 驳回原因：impossible_failure_path 6、wrong_claim 5、out_of_hunk 3、evidence_insufficient 2。
- light 14 / deep 523；toolCalls 903 / toolBudget 1070；`budgetExhausted` 37/50，`contextTruncated` 10/50。
- 候选拦截留痕 `VERIFICATION_FAILED` 4 条。

## 4. 结论

- **CRB 上 recall 档的回退没有复现**。本轮 core F2 为 49.9，比基线高 0.9；比 12-23 那轮高 3.4，多 7 条 TP。
- **两次启用阶段六的运行之间差异很大**（core TP 100 对 107，召回 63.3 对 67.7），说明 CRB recall 档的单轮结果受运行波动影响明显，12-23 那轮的回退不能当作稳定结论。
- **recall 档的全部证据**：
  - AACR：两轮都高于基线（Balanced +1.6、+0.9）。
  - CRB：一轮低于基线（core F2 −2.5），一轮高于基线（+0.9）。
  - token：AACR 多 21% 和 31%，CRB 多 10% 和 21%。

## 5. 产物

- `crb-r-phase6-refute-r2-summary.json`
- `evaluations-deepseek-v4-pro.json`（官方 evaluations 原样副本）
