# 基于持久化 verdict 的 findingSelection 离线阈值校准（2026-12-23）

> 数据：CRB recall 50 PR（`official-phase6-refute-r` / `tier-recall-phase6-refute`）与 precision small12（`official-phase6-refute-small12` / `tier-precision-phase6-refute-small12`），读取 `audit.verification.verdicts[]` 与官方 judge `evaluations.json`。
> 脚本：`research/20261223-verdict-threshold-calibration.py`；完整网格：`research/20261223-verdict-threshold-calibration.json`。
> 口径：官方 CRB profile（strict/core/all，β=2），主看 core；`minSalience` 按持久化 verdict 的 `salience` 过滤（缺失时回落 `confidence`），`dropReasonCodes` 按 verdict 的 `reasonCode` 过滤；仅离线重放，不改产品代码、不发模型请求。

## 1. 方法校验（baseline 精确复现）

- R：490 条 `pass=true` 导出 findings；S12：95 条。
- 官方 step2 是对整 PR 合并评论做候选抽取，候选与 finding 非严格 1:1。用保序序列对齐（代码 token + 中文 bigram）回映射到 finding；官方 TP/FP 标签按候选文本精确匹配回映射，**未映射 TP/FP = 0/0**。
- 复现 baseline 与归档报告逐项一致：
  - R core：P 22.6 / R 63.3 / F1 33.3 / F2 46.5（TP 100 / FP 343 / FN 58）
  - S12 core：P 34.1 / R 76.3 / F1 47.2 / F2 61.2（TP 29 / FP 56 / FN 9）
- 注：judge 对「无明确匹配」的候选不写入 `false_positives`，官方 `score_profiles.py` 的 FP 以该列表为准；本报告严格沿用该口径。

## 2. reasonCode 信号（导出 findings 级）

| reasonCode | R findings | R TP entries | R FP entries | S12 findings | S12 TP entries | S12 FP entries |
|---|---:|---:|---:|---:|---:|---:|
| none | 304 | 93 | 185 | 68 | 24 | 36 |
| low_salience | 106 | 10 | 92 | 12 | 4 | 10 |
| style_nit | 42 | 2 | 36 | 1 | 0 | 2 |
| **duplicate_root_cause** | **29** | **0** | **22** | **12** | **0** | **7** |
| generic_advice | 9 | 1 | 8 | 2 | 1 | 1 |

结论：只有 `duplicate_root_cause` 在两个数据集都 0 TP 丢失；`style_nit` 仍含 TP（R 2 条），`generic_advice` 两份数据各 1 条 TP，`low_salience` 直接丢会带走 R 9 TP / S12 4 TP。

## 3. 单因子阈值扫描（core）

### minSalience（不叠加 reasonCode）

| minSalience | R P / R / F2 | R dTP / dFP | S12 P / R / F2 | S12 dTP / dFP |
|---:|---|---|---|---|
| 0.00 | 22.6 / 63.3 / 46.5 | 0 / 0 | 34.1 / 76.3 / 61.2 | 0 / 0 |
| 0.25 | 23.8 / 62.7 / 47.2 | 1 / 26 | 34.9 / 76.3 / 61.7 | 0 / 2 |
| 0.30 | 26.1 / 61.4 / 48.3 | 3 / 68 | 36.7 / 76.3 / 62.8 | 0 / 6 |
| 0.35 | 29.4 / 58.2 / 48.7 | 8 / 122 | 39.4 / 73.7 / 62.8 | 1 / 13 |
| 0.40 | 31.0 / 55.7 / 48.0 | 12 / 147 | 38.5 / 65.8 / 57.6 | 4 / 16 |
| 0.50 | 39.2 / 46.8 / 45.1 | 26 / 228 | 45.8 / 57.9 / 55.0 | 7 / 30 |

### confidence（独立扫描）

| minConfidence | R P / R / F2 | R dTP / dFP | S12 P / R / F2 | S12 dTP / dFP |
|---:|---|---|---|---|
| 0.50 | 23.9 / 63.3 / 47.6 | 0 / 25 | 35.4 / 76.3 / 62.0 | 0 / 3 |
| 0.55 | 26.5 / 55.1 / 45.3 | 13 / 102 | 38.2 / 68.4 / 59.1 | 3 / 14 |
| 0.60 | 29.6 / 50.6 / 44.3 | 20 / 153 | 44.9 / 57.9 / 54.7 | 7 / 29 |

`confidence>=0.5` 在两者都零 TP 损失，但当前 `findingSelection` 配置**没有** `minConfidence` 字段；作为可选后续 knob，不能直接通过现有配置启用。

### maxPerPr（按默认 selection score 排序截断）

无正向校准价值：R 截到 12 条时 F2 47.3，低于 minSalience 0.30 的 48.3 / 叠加 duplicate 后的 49.0；截到 5 条时 R F2 仅 40.6，S12 55.0 < 61.2。**不建议启用 maxPerPr**。

## 4. 组合方案（core，主对比）

| 方案 | R P | R R | R F1 | R F2 | R dTP/dFP | S12 P | S12 R | S12 F1 | S12 F2 | S12 dTP/dFP |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| baseline（当前默认空 drop + shadow） | 22.6 | 63.3 | 33.3 | 46.5 | 0 / 0 | 34.1 | 76.3 | 47.2 | 61.2 | 0 / 0 |
| `duplicate_root_cause` | 23.8 | 63.3 | 34.5 | 47.5 | 0 / 22 | 37.2 | 76.3 | 50.0 | 63.0 | 0 / 7 |
| `duplicate` + `minSalience=0.25` | 24.9 | 62.7 | 35.7 | 48.1 | 1 / 45 | 38.2 | 76.3 | 50.9 | 63.6 | 0 / 9 |
| **`duplicate` + `minSalience=0.30`** | **27.1** | **61.4** | **37.6** | **49.0** | **3 / 82** | **39.7** | **76.3** | **52.3** | **64.4** | **0 / 12** |
| `duplicate` + `minSalience=0.35` | 30.4 | 58.2 | 39.9 | 49.2 | 8 / 132 | 41.2 | 73.7 | 52.8 | 63.6 | 1 / 16 |
| `duplicate` + `minSalience=0.40` | 31.9 | 55.7 | 40.6 | 48.5 | 12 / 155 | 40.3 | 65.8 | 50.0 | 58.4 | 4 / 19 |
| `duplicate` + `style_nit` + `minSalience=0.30` | 27.7 | 60.8 | 38.1 | 49.1 | 4 / 93 | 39.7 | 76.3 | 52.3 | 64.4 | 0 / 12 |
| `duplicate` + `low_salience` + `minSalience=0.30` | 31.2 | 57.0 | 40.4 | 48.9 | 10 / 145 | 40.0 | 65.8 | 50.5 | 58.7 | 4 / 20 |
| 旧默认 `generic_advice` + `style_nit` | 24.7 | 62.0 | 35.3 | 47.6 | 2 / 44 | 34.6 | 73.7 | 47.1 | 60.1 | 1 / 3 |

额外（profile 稳健性，`duplicate` + `minSalience=0.30`）：

| Profile | R baseline P/R/F2 → 实验 | S12 baseline P/R/F2 → 实验 |
|---|---|---|
| strict | 21.1/66.2/46.4 → 25.4/64.0/49.1 | 31.7/76.5/59.6 → 37.1/76.5/63.1 |
| core | 22.6/63.3/46.5 → 27.1/61.4/49.0 | 34.1/76.3/61.2 → 39.7/76.3/64.4 |
| all | 23.6/61.3/46.5 → 28.1/59.0/48.3 | 34.1/72.5/59.2 → 39.7/72.5/62.2 |

## 5. 推荐阈值与理由

**建议现有配置（继续保持 `mode=shadow`）**：

```jsonc
"findingSelection": {
  "enabled": true,
  "mode": "shadow",
  "minSalience": 0.30,
  "dropReasonCodes": ["duplicate_root_cause"],
  "maxPerPr": null
}
```

理由：

1. `duplicate_root_cause` 在两个数据集零 TP 损失，单独就能 +1.0~1.8pp F2；且它语义上是重复根因，风险低于按风格/泛化建议。
2. `minSalience=0.30` 是唯一同时改善两份数据 F2 且精度提升明显的保守点：R P +4.5pp / R −1.9pp / F2 +2.5pp（仅丢 3 TP）；S12 P +5.6pp / R 不变 / F2 +3.2pp（0 TP 损失）。
3. 若严格按 `reviewPriority` 分档，可考虑：
   - **recall 档**：`minSalience=0.25`（只丢 1 TP、F2 +1.6pp），或至少 0.30；
   - **precision 档**：`minSalience=0.35`（S12 P +7.1pp、R −2.6pp、只丢 1 TP），但跨数据集稳健性不如 0.30。
4. **不要把** `style_nit` / `generic_advice` / `low_salience` 放进无条件 `dropReasonCodes`：收益边际，且 R/S12 仍存在 TP，历史 AACR P shadow 也证明 `style_nit`/`generic_advice` 会误伤命中。
5. **可选后续**：若新增 `minConfidence=0.50` 并在 `duplicate + minSalience=0.30` 上叠加，R 再 +1.2pp P / +0.7pp F2（无额外 TP 损失），S12 再 +1.1pp P / +0.6pp F2；但需要产品代码支持新字段，并先在更多数据上验证。

## 6. 局限与下一步

- 只覆盖有持久化 verdict 的 R 与 S12；**AACR P 的 run 在 verdict 持久化前产生，无法离线重放 minSalience**，需下一轮带持久化复跑验证。
- S12 是特意挑选的 12 PR 分层子集、单 rep，方差大，不能外推为全量效果；R/S12 有 12 个 PR 重叠但为不同 priority 配置与独立生成。
- pass=false 的 24（R）/6（S12）条已由 Phase 6 拦截，未进入官方 judge 标签，阈值校准只针对 `pass=true` 的导出 findings。
- 下一步：将上述推荐以 `shadow` 写入下一轮实验配置，先在 CRB P/R 与 AACR P（带 verdict 持久化）复跑 shadow，确认离线收益未被 AACR 的 reasonCode/低 salience 误伤后，再考虑 `enforce` 与默认值收敛。
