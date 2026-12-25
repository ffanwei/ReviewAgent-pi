# 跨 benchmark selection 规则离线校准（CRB R / CRB small12 / AACR P 108）

- 日期：2026-12-25
- 脚本：`20261225-cross-benchmark-selection-calibration.py`
- 原始网格：`20261225-cross-benchmark-selection-calibration.json`
- 口径：离线回放持久化 `audit.verification.verdicts[]` + 已判分标签，无模型/API 调用。
  - CRB R：50 PR，490 条 pass=true findings；core profile，β=2。
  - CRB small12：12 PR，95 条；core profile，β=2。
  - AACR P：108 instance（676 条 expected GT），429 条 findings；文件级 semantic judge，P=hit/gen，R=唯一匹配 GT / expected GT，Balanced=谐波平均。
  - selection 模拟顺序与产品一致：`dropReasonCodes` → `minSalience` → 默认 score 降序/确定性 tie-break → 精确 `findingMergeKey` 去重（保留最高分）→ `maxPerPr` 截断。

## 1. 基线

| 数据集 | Precision | Recall | F1 / F2 或 Balanced | TP / hit | FP / generated | 备注 |
|---|---:|---:|---:|---:|---:|---|
| CRB R core | 22.6 | 63.3 | F2 46.5 | TP 100 | FP 343 | FN 58 |
| CRB small12 core | 34.1 | 76.3 | F2 61.2 | TP 29 | FP 56 | FN 9 |
| AACR P 108 | 42.2 | 29.4 | Balanced 34.7 | hit 181 | gen 429 | matched GT 199 / 676 |

校验：离线 `eval_crb` 基线与 `20261223-verdict-threshold-calibration.py` / 归档报告逐项一致；AACR 离线基线与官方 `reviews_all` 判分一致。

## 2. 精确去重 / findingMergeKey

`findingMergeKey = normalize(file) + line + normalize(title)`。

| 数据集 | findings | 重复额外条目 |
|---|---:|---:|
| CRB R | 490 | 0 |
| CRB small12 | 95 | 0 |
| AACR P | 429 | 0 |

结论：三份数据的 pass=true findings 已无精确重复键；精确去重规则**当前不能再过滤任何条目**，保留它作为确定性防线即可，不产生额外收益。

## 3. 现有配置项：`dropReasonCodes` + `minSalience`

### 3.1 reasonCode 的 salience 分布（三份合并）

| reasonCode | findings | 正向（TP/hit） | 非正向 | 正向最小 salience | 非正向 salience 范围 |
|---|---:|---:|---:|---:|---:|
| `duplicate_root_cause` | 91 | 14 | 77 | 0.30 | 0.20–0.80 |
| `low_salience` | 192 | 44 | 148 | 0.22 | 0.15–0.48 |
| `style_nit` | 55 | 5 | 50 | 0.25 | 0.18–0.35 |
| `generic_advice` | 17 | 5 | 12 | 0.20 | 0.20–0.35 |
| `none` | 659 | 242 | 417 | 0.35 | 0.32–0.95 |
| `out_of_hunk` | 0 | 0 | 0 | — | — |

关键差异：CRB 把 `duplicate_root_cause` 判为误报（R 29 条 0 TP，S12 12 条 0 TP），但 AACR 文件级 judge 把其中 14 条计为命中；因此“无条件丢 duplicate_root_cause”在 CRB 有利、在 AACR 伤召回。

### 3.2 纯 `minSalience`（dropReasonCodes 为空）

| minSalience | ZERO loss? | R P / R / F2（dTP, dFP） | S12 P / R / F2（dTP, dFP） | AACR P / R / Balanced（dHit, dGT, gen） |
|---:|---|---|---|---|
| 0.00 | 是 | 22.6 / 63.3 / 46.5（0, 0） | 34.1 / 76.3 / 61.2（0, 0） | 42.2 / 29.4 / 34.7（0, 0, 429） |
| 0.18 | 是 | 22.7 / 63.3 / 46.6（0, 2） | 34.1 / 76.3 / 61.2（0, 0） | 42.2 / 29.4 / 34.7（0, 0, 429） |
| **0.20** | **是** | **22.8 / 63.3 / 46.7（0, 4）** | **34.1 / 76.3 / 61.2（0, 0）** | **42.3 / 29.4 / 34.7（0, 0, 428）** |
| 0.22 | 否 | 23.4 / 63.3 / 47.2（0, 15） | 34.9 / 76.3 / 61.7（0, 2） | 42.6 / 29.1 / 34.6（2, 2, 420） |
| 0.25 | 否 | 23.8 / 62.7 / 47.2（1, 26） | 34.9 / 76.3 / 61.7（0, 2） | 43.1 / 29.0 / 34.7（3, 3, 413） |
| 0.28 | 否 | 25.4 / 62.0 / 48.1（2, 55） | 36.7 / 76.3 / 62.8（0, 6） | 43.8 / 28.7 / 34.7（5, 5, 402） |
| 0.30 | 否 | 26.1 / 61.4 / 48.3（3, 68） | 36.7 / 76.3 / 62.8（0, 6） | 43.8 / 27.5 / 33.8（11, 13, 388） |
| 0.35 | 否 | 29.4 / 58.2 / 48.7（8, 122） | 39.4 / 73.7 / 62.8（1, 13） | 44.5 / 25.4 / 32.4（24, 27, 353） |

- 现有配置项里唯一零 TP/hit/GT 损失的全局阈值是 **`minSalience=0.20`**，但只多过滤 R 4 个 FP、AACR 1 条 finding，收益很小。
- 0.22/0.25/0.28 主要收益在 CRB，AACR Balanced 持平或下降；0.30+ 起 AACR 命中损失扩大。

### 3.3 无条件 `dropReasonCodes` 与旧的“校准方案”

| 配置 | R P / R / F2（dTP, dFP） | S12 P / R / F2（dTP, dFP） | AACR P / R / Balanced（dHit, dGT, gen） | 结论 |
|---|---|---|---|---|
| `drop=[duplicate_root_cause]` | 23.8 / 63.3 / 47.5（0, 22） | 37.2 / 76.3 / 63.0（0, 7） | 44.1 / 26.9 / 33.4（14, 17, 379） | AACR Balanced −1.3 |
| 旧校准 `drop=[duplicate_root_cause] + minSalience=0.30` | 27.1 / 61.4 / 49.0（3, 82） | 39.7 / 76.3 / 64.4（0, 12） | 45.5 / 25.0 / 32.3（25, 30, 343） | AACR −2.4、丢 25 hit/30 GT，不可用 |
| 现有网格总分最高 `drop=[duplicate_root_cause] + minSalience=0.28` | 26.3 / 62.0 / 48.8（2, 69） | 39.7 / 76.3 / 64.4（0, 12） | 45.9 / 26.2 / 33.3（19, 22, 353） | R+S12 高收益，但 AACR −1.4、丢 19 hit/22 GT |

Bootstrap（2000 次，PR/instance 级）：
- 旧校准：R ΔF2 +2.44 [0.42, 4.25]、S12 ΔF2 +3.36 [1.19, 6.43]、AACR ΔBalanced **−2.41 [−4.37, −0.68]**（AACR 负向 CI 不跨 0）。
- `minSalience=0.28` 单独：R ΔF2 +1.60 [−0.01, 2.97]、S12 +1.66 [0.0, 4.07]、AACR 0.00 [−0.80, 0.72]，AACR 无稳健收益且丢 5 hit/5 GT。

结论：**现有无条件 reasonCode 丢弃 + 全局 salience 阈值无法同时优化三套 benchmark**；旧校准配置在 AACR P 上明确回退，不应进入 enforce。

## 4. 建议的条件规则扩展：`minSalienceByReasonCode`

把全局阈值细化为“按 reasonCode 的 salience 下限”（仍用 `<` 判断，`salience < threshold` 才丢）：

```jsonc
"findingSelection": {
  "enabled": true,
  "mode": "shadow",
  "minSalience": 0.0,
  "dropReasonCodes": [],
  "minSalienceByReasonCode": {
    "duplicate_root_cause": 0.30,
    "style_nit": 0.25,
    "low_salience": 0.22,
    "none": 0.35
  },
  "maxPerPr": null
}
```

阈值取法：每个 reasonCode 在所有三份数据中“正向样本的最小 salience”。因为用严格 `<`，等于该值的正向样本仍保留，因此这组阈值在当前数据上**零 TP、零 hit、零 GT 损失**，同时达到每个码的最大零损失过滤量。

### 4.1 各条件规则的边际效果（均 ZERO loss）

| 规则 | CRB R | CRB small12 | AACR P |
|---|---:|---:|---:|
| 基线 | FP 343, F2 46.5 | FP 56, F2 61.2 | gen 429, B 34.7 |
| `style_nit < 0.25` 单独 | −13 FP, F2 47.1 | −2 FP, F2 61.7 | −4 gen, B 34.8 |
| `duplicate_root_cause < 0.30` 单独 | −8 FP, F2 46.9 | −1 FP, F2 61.4 | −5 gen, B 34.9 |
| `low_salience < 0.22` 单独 | −3 FP, F2 46.6 | 0, F2 61.2 | −3 gen, B 34.8 |
| `none < 0.35` 单独 | −3 FP, F2 46.6 | 0, F2 61.2 | 0, B 34.7 |
| **最小核心 `duplicate<0.30 + style<0.25`** | **−21 FP, F2 47.4** | **−3 FP, F2 62.0** | **−9 gen, B 35.0** |
| **全部四条（推荐完整零损失版）** | **−27 FP, F2 47.7** | **−3 FP, F2 62.0** | **−12 gen, B 35.1** |

完整版精确指标：
- CRB R：P 24.0（22.6→），R 63.3（不变），F2 **47.7（+1.2）**；TP 100/FP 316，dropped findings 30（其中 27 FP，0 TP）。
- CRB small12：P 35.4，R 76.3（不变），F2 **62.0（+0.8）**；TP 29/FP 53，dropped findings 2（3 个 FP entries，0 TP）。
- AACR P：P **43.4**，R 29.4（不变），Balanced **35.1（+0.4）**；gen 429→417，hit 181 不变，matched GT 199 不变，dropped 12 条全部非命中，dropped hit=0、dropped GT=0。

Bootstrap（2000 次）：
- 完整版：R ΔF2 **+1.19 [0.61, 1.89]**；S12 ΔF2 **+0.87 [0.00, 3.02]**；AACR ΔBalanced **+0.41 [0.19, 0.68]**。
- 最小核心两规则：R ΔF2 +0.93、S12 +0.79、AACR +0.30，收益约完整版的 75%–100%，复杂度更低。

风险说明：这些阈值正好压在观测正向最小 salience 上，属于“当前三集零损失”的经验上界，不代表新数据一定零损失；上线前应先用 `shadow` 在独立集验证（尤其是 `duplicate_root_cause` 在 AACR 上的正向样本较多）。若不新增字段，只调现有配置，则只有 `minSalience=0.20` 是无损的，但收益很小。

## 5. `maxPerPr`

按默认 score 排序后每 PR/instance 截断（`maxPerPr=null` 为基线）：

| maxPerPr | CRB R F2（dTP） | CRB S12 F2（dTP） | AACR Balanced（dHit / dGT） | 三集 Δ 总分 |
|---:|---:|---:|---:|---:|
| 3 | 32.9（50） | 46.5（12） | 26.2（68 / 74） | −36.3 |
| 5 | 40.6（32） | 55.0（7） | 30.2（40 / 41） | 大幅负 |
| 8 | 45.1（18） | 57.9（4） | 32.8（18 / 19） | 负 |
| 10 | 45.5（14） | 60.5（2） | 33.5（11 / 12） | 负 |
| 12 | 47.3（8） | 61.1（1） | 34.2（5 / 6） | R +0.8 但 AACR −0.5 |
| 15 | 46.7（6） | 62.0（0） | 34.1（4 / 5） | 负 |
| 20 | 47.3（1） | 61.2（0） | 34.4（1 / 2） | AACR −0.3 |
| **null** | **46.5（0）** | **61.2（0）** | **34.7（0 / 0）** | **0** |

- 没有任何 `maxPerPr` 值在三套数据上同时正向；CRB R 在 N=12/20 有轻微 F2 收益，但 AACR Balanced 下降且丢命中/GT。
- score 权重变体（salience_only、salience_heavy、salience_confidence、confidence_heavy、severity_heavy、duplicatePenalty 0/0.35）在 `maxPerPr=3/5/8/10/15/null` 下都无法把任一截断预算变回无损；例如 N=8 时 aggregate 最好的 `confidence_heavy` 仍是 R 43.5（<46.5）、S12 60.2（<61.2）、AACR 32.6（<34.7）。
- 结论：**继续 `maxPerPr=null`**；当前信号（salience/confidence/severity）不足以安全地做 per-PR 硬截断，截断造成的 recall/GT 损失远大于 precision 收益。

## 6. 最终建议

1. **不改产品代码时的最安全配置**：`dropReasonCodes=[]`、`minSalience=0.20`、`maxPerPr=null`、保持 `shadow`。收益很小（R −4 FP、AACR −1 finding，F2/Balanced 基本持平），但三集零损失。
2. **推荐的小改动方案**：给 `findingSelection` 增加 `minSalienceByReasonCode`（或等价条件规则），先采用最小核心 `{duplicate_root_cause: 0.30, style_nit: 0.25}`；若 shadow 独立集验证无命中损失，再加 `{low_salience: 0.22, none: 0.35}`。三集指标提升且零 TP/hit/GT 损失，是当前数据上最优的折中。
3. **不要采用**：无条件 `dropReasonCodes=["duplicate_root_cause"]` + `minSalience=0.30/0.28`（AACR P 丢 19–25 个 hit、22–30 个 GT，Balanced −1.4～−2.4pp）；任何 `maxPerPr` 截断（recall/GT 损失过大）。
4. **精确去重**：三集无重复键，保留即可，不期待额外过滤收益。
5. **配置清理**：bench 的 Phase 6 配置模板目前仍带旧校准参数（`minSalience=0.30`、`dropReasonCodes=["duplicate_root_cause"]`），在新一轮实验前应改回无过滤或替换成新的条件规则；在条件字段实现前不要切 `enforce`。
