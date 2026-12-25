# AACR-Bench v2 · precision · phase6-refute-ranked + calibrated shadow 验证（2026-12-25）

> 目的：在独立 AACR P 108 上验证推荐 shadow 参数 `dropReasonCodes=["duplicate_root_cause"] + minSalience=0.30`，并与 2026-12-19 precision 基线、2026-12-23 phase6-refute 对比。
> 口径：AACR-Bench v2 iterF91-108（main 39 + small69 69 = 108），生成 `tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`）、`reviewPriority.mr=precision`、`priorityExperiment=phase6-refute-ranked`；单 rep、单判官 `deepseek-v4-pro`（thinking disabled / max_tokens 8000）、`--eval-rounds 1`；官方 eval 读取 `reviews_all.json`。
> 配置模板：`configs/aacr-phase6-refute-precision-dsv41.jsonc`（`findingSelection={enabled:true, mode:"shadow", minSalience:0.30, dropReasonCodes:["duplicate_root_cause"]}`）。
> 原始结果：`work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-calibrated-{main,small69}/`；归档：本目录。

## 1. 总体结果

| 臂 | P | R | Balanced | findings | 命中生成 / 生成 | 命中 GT / 676 | token |
|---|---:|---:|---:|---:|---:|---:|---:|
| precision 基线（2026-12-19） | 40.4 | 28.0 | 33.0 | 436 | 176 | 189 | 70.52M |
| phase6-refute（2026-12-23） | 41.8 | 29.0 | 34.2 | 431 | 180 | 196 | 76.17M |
| **本次 calibrated shadow 验证** | **42.2** | **29.4** | **34.7** | 429 | **181** | **199** | 74.23M |
| 相对基线 | +1.8 | +1.4 | +1.7 | −7 | +5 | +10 | +5.3% |
| 相对上次 phase6 | +0.4 | +0.4 | +0.5 | −2 | +1 | +3 | −2.5% |

- 生成 108/108 ok，判分 108/108，缺失样本 0；平均任务时长 245.35s（基线 231.4s、上次 252.3s）。
- `small69` 的 `vllm-project__vllm@a800045` 首次在并发 8 下遇 429 失败，单实例并发 1 重试成功（224.3s）。

## 2. 分桶

| 数据集 | 条数 | findings | P | R | Balanced | expected GT | matched GT | matched gen |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| main | 39 | 227 | 38.8 | 28.2 | 32.7 | 341 | 96 | 88 |
| small69 | 69 | 202 | 46.0 | 30.7 | 36.8 | 335 | 103 | 93 |
| 合计 | 108 | 429 | 42.2 | 29.4 | 34.7 | 676 | 199 | 181 |

对应上次 phase6：main 38.7/27.3/32.0（230 findings）、small69 45.3/30.7/36.6（201 findings）；本次两桶均不低于上次。

## 3. Phase 6 与 shadow 审计（108 任务）

- verdicts 496：`pass=true` 443、`pass=false` 53（10.7%）；`coerced=0`、`synthetic=0`。
- 验证深度：light 9 / deep 487；toolCalls 930 / toolBudget 1070；`budgetExhausted` 任务 74/108、`contextTruncated` 任务 14/108。
- pass=true reasonCode：none 295、duplicate_root_cause 51、low_salience 76、style_nit 12、generic_advice 6、out_of_hunk 3。
- shadow 选择层（仅写 shadow，不影响上表官方分数）：429 → 343，丢弃 86 条：
  - `duplicate_root_cause` 50 条
  - `minSalience=0.30` 36 条

## 4. 关键结论：calibrated shadow 在 AACR P 上**会误伤命中，不能 enforce**

将本次 shadow selected 集合按同一份 judge 标签离线重算：

| 集合 | 生成 | 命中生成 | 命中 GT | P | R | Balanced |
|---|---:|---:|---:|---:|---:|---:|
| 官方全部 findings | 429 | 181 | 199 | 42.2 | 29.4 | 34.7 |
| shadow selected（343） | 343 | 156 | 169 | 45.5 | 25.0 | 32.3 |
| 变化 | −86 | −25 | −30 | +3.3 | −4.4 | −2.4 |

- 被丢弃的 86 条中，25 条是 judge 命中的生成评论（对应 30 个唯一 GT）；按原因拆分：
  - `duplicate_root_cause`：丢 50 条，其中 **14 条命中**（丢 GT 约 20）
  - `minSalience=0.30`：丢 36 条，其中 **11 条命中**（丢 GT 约 15）
- AACR 的 judge 是文件级语义匹配，且 `duplicate_root_cause` 评论可能仍分别匹配不同 golden；这与 CRB R/small12 上 `duplicate_root_cause` 0 TP 的标签结构不一致。
- **结论：Phase 6 本体在 AACR P 108 上仍为正收益（42.2/29.4/34.7，相对基线 +1.8/+1.4/+1.7），但校准后的 selection 参数不能推广到 AACR P，不应从 shadow 切换到 enforce。**

## 5. 产物

- `aacr-p-phase6-refute-calibrated-summary.json`
- `metrics-calibrated-main-deepseek-v4-pro.json`
- `metrics-calibrated-small69-deepseek-v4-pro.json`
- 原始生成/审计（不入库）：`work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-calibrated-{main,small69}/`
