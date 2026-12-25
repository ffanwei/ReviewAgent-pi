# AACR P 108 · `reviews_eval` 口径离线校准（2026-12-25）

- 脚本：`20261225-aacr-p-eval-calibration.py`
- 网格：`20261225-aacr-p-eval-calibration.json`
- 数据：2026-12-25 P 档 phase6 calibrated run（`deepseek-v4-pro` 判分，`reviews_all` 429 findings / `reviews_eval` 391 tips）。
- 口径：selection 模拟在呈现层过滤之前；eval 口径只统计同时满足 `eval_ok`（出现在 `reviews_eval.json` 的 tip id 中）且未被 selection 丢弃的 findings。`expected GT=676` 不变。

## 1. 基线

| 口径 | gen | hit | 覆盖 GT | P | R | Balanced |
|---|---:|---:|---:|---:|---:|---:|
| `reviews_all` | 429 | 181 | 199 | 42.19 | 29.44 | 34.68 |
| `reviews_eval` | 391 | 169 | 187 | 43.22 | 27.66 | 33.73 |

eval 相对 all 少 38 条（genericReview 7、confidence<0.5 32，其中 1 条重叠；这些 finding 中 12 条是 judge 命中/覆盖 12 GT）。

## 2. 现有配置项（仅 dropReasonCodes + 全局 minSalience）

| 方案 | eval gen | eval hit | eval GT | eval P | eval R | eval Balanced | 命中/GT 损失 |
|---|---:|---:|---:|---:|---:|---:|---|
| 基线 | 391 | 169 | 187 | 43.22 | 27.66 | 33.73 | 0 |
| 零损失最优：`minSalience=0.21`（或 0.22），`dropReasonCodes=[]` | 388 | 169 | 187 | 43.56 | 27.66 | 33.84 | 0 |
| 原始 Balanced 最高：`minSalience=0.26/0.27` | 376 | 167 | 185 | 44.41 | 27.37 | 33.87 | 丢 2 hit/2 GT |

现有配置项在 eval 口径下收益有限；`minSalience=0.21/0.22` 可无损多过滤 3 条非命中。

## 3. 条件阈值最优（`minSalienceByReasonCode`）

eval 口径穷举 129,024 种 per-reason 阈值组合，最优为零 eval 命中/GT 损失：

```jsonc
"minSalienceByReasonCode": {
  "duplicate_root_cause": 0.30,
  "low_salience": 0.22,
  "style_nit": 0.28,
  "generic_advice": 0.35
}
```

| 方案 | eval gen | eval hit | eval GT | eval P | eval R | eval Balanced |
|---|---:|---:|---:|---:|---:|---:|
| eval 基线 | 391 | 169 | 187 | 43.22 | 27.66 | 33.73 |
| **eval 最优**（四条） | **381** | **169** | **187** | **44.36** | **27.66** | **34.07** |
| 跨口径版（去掉 `generic_advice`，即之前 P/all 最优） | 383 | 169 | 187 | 44.13 | 27.66 | 34.01 |

- eval 最优相对基线：P +1.14pp、Balanced +0.34pp，eval 命中/GT 零损失（多过滤 10 条 eval 非命中）。
- 新增 `generic_advice<0.35` 只影响全部范围里 5 条 `generic_advice`：其中 2 条在 eval 口径内（均非命中，帮助 eval），另外 3 条不在 eval 口径（其中 2 条是 confidence 低于 0.5 的命中）。
  - 因此该配置在 `reviews_all` 口径会丢 2 hit/2 GT：`reviews_all` 从 42.19/29.44/34.68 到 43.77/29.14/34.99（Balanced 仍 +0.31pp）；
  - 如果只看生产 `reviews_eval`，该取舍没有命中损失，是 eval 口径最优。
- `maxPerPr`：eval 口径下最佳为 `null`（N≥21 与 null 等价，N<21 降分）；保持 `null`。

## 4. 结论

- 以 `reviews_eval` 为生产测评口径，P 档最优配置为：
  - `reviewPriority.mr=precision`
  - `priorityExperiment=phase6-refute-ranked`
  - `findingSelection.enabled=true`、`mode=enforce`（才会进入 eval）、`dropReasonCodes=[]`、`minSalience=0`、`maxPerPr=null`
  - `minSalienceByReasonCode={duplicate_root_cause:0.30, low_salience:0.22, style_nit:0.28, generic_advice:0.35}`
- 若仍需兼顾 `reviews_all`（避免丢那 2 条 all-only 命中），使用去掉 `generic_advice` 的三条版本：eval `44.13/27.66/34.01`，all `43.72/29.44/35.18`。
- 以上为对 P run 标签的离线重算；切 enforce 前仍需在独立数据 shadow 验证（B 档已证明阈值不可跨档迁移）。
