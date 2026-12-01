# 判官校准：deepseek-v4-pro vs glm-5.3-flash（2026-11-30）

> 目的：评估把评测判官默认从 `deepseek-v4-pro` 换成 `glm-5.3-flash` 的影响
> 结论：**维持 `deepseek-v4-pro`**；`.env` 已回退。GLM 在综合分上稳定低约 2.7pp B。

## 方法

- 样本：iterF91-108（r24 那轮的 108 条结果）中固定种子抽 20 / 50 例；
- 比对对象：同一批**生成意见**的 deepseek 判定（已归档）vs 用 `glm-5.3-flash` 重判；
- 指标：逐条 `matched_gt_indices` 是否完全一致；汇总 P / R / B；
- 单轮判定，判官 temperature=0。

## 结果

| 样本 | 意见数 | 逐条一致 | Precision | Recall | Balanced |
|---|---:|---:|---|---|---|
| 20 例 | 74 | **71/74 = 95.9%** | 43.2% → 43.2% | 32.0% → 28.1% | 36.8% → **34.1%**（−2.7pp） |
| 50 例 | 169 | **160/169 = 94.7%** | 37.9% → 36.1% | 27.9% → 24.8% | 32.1% → **29.4%**（−2.7pp） |

两次抽样给出**一致的 −2.7pp B**，且偏差集中在召回（−3.1 ~ −3.9pp）——GLM 判定更严格。

## 不一致样例（20 例）

| 实例 | 路径 | deepseek | glm | 说明 |
|---|---|---|---:|---|
| `FreeCAD@699b45c` | `src/Base/StackWalker.cpp` | 覆盖 6 个 GT | 0 | GLM 认为同一模式但不同调用点，不算同一问题 |
| `appwrite@710b8bd` | `app/controllers/general.php` | 覆盖 1 个 GT | 0 | GLM 判不匹配 |
| `symfony@6478705` | `src/TypeInfo/TypeFactoryTrait.php` | 0 | 覆盖 1 个 GT | GLM 更宽松的一例 |

单条多 GT 意见的判定差异就能带来数个百分点，说明「逐条一致率 95%」不等于「综合分不变」。

## 决策与后续

- 默认判官保持 `deepseek-v4-pro`；
- 若未来仍想换，需先把所有对照臂用新判官统一重判，不能新旧混表；
- `evaluate.py` 已在 `ex_info` 记录 `judge_model` / `judge_mock`，之后的评测文件可自证判官口径（历史文件该字段为空）。

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 两次校准的样本、逐条一致率、P/R/B、不一致明细 |
