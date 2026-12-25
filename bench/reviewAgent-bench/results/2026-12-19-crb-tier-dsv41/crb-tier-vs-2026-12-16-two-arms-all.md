# CRB `all` profile · 两次对照（2026-12-16 两臂 vs 2026-12-19 三档）

> 历史：`results/2026-12-16-crb-two-arms/` —— 生成 `deepseek-v4-flash`，3 判官（`deepseek-v4-pro` / `hy4-flash` / `MiniMax-M3.1-Flash`），1 rep；
> A = balanced+skip；B = precision+noskip；filtered-B = B 判分前离线删 test 路径意见（323→300）。两臂同时变 priority 与 skip 两个变量。
> 本次：`results/2026-12-19-crb-tier-dsv41/` —— 生成 `tencent/deepseek-v4.1-flash`，单判官 `deepseek-v4-pro`，`testFiles.skip=true`，三臂只差 `reviewPriority.mr`，1 rep。
> 同判官对照取 `deepseek-v4-pro` 列；两次生成模型不同（v4-flash vs tencent 4.1-flash），跨次差异混模型/判官维度，只作方向参考。

## 1. 历史 · all profile（三判官）

| 臂 | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| A balanced+skip | deepseek-v4-pro | 31.8 | 61.8 | 42.0 | 52.0 | 107 / 230 / 66 |
| A balanced+skip | hy4-flash | 29.8 | 61.8 | 40.2 | 50.9 | 107 / 252 / 66 |
| A balanced+skip | MiniMax-M3.1-Flash | 29.7 | 64.2 | 40.6 | 52.1 | 111 / 263 / 62 |
| B precision+noskip | deepseek-v4-pro | 34.5 | 57.2 | 43.0 | 50.6 | 99 / 188 / 74 |
| B precision+noskip | hy4-flash | 33.1 | 59.0 | 42.4 | 51.0 | 102 / 206 / 71 |
| B precision+noskip | MiniMax-M3.1-Flash | 34.0 | 61.8 | 43.9 | 53.1 | 107 / 208 / 66 |
| filtered-B (=B 离线去 test) | deepseek-v4-pro | 36.0 | 56.6 | 44.0 | 50.8 | 98 / 174 / 75 |
| filtered-B (=B 离线去 test) | hy4-flash | 33.2 | 53.2 | 40.9 | 47.5 | 92 / 185 / 81 |
| filtered-B (=B 离线去 test) | MiniMax-M3.1-Flash | 34.6 | 57.8 | 43.3 | 51.0 | 100 / 189 / 73 |

## 2. 本次 · all profile（单判官 deepseek-v4-pro）

| 臂 | P | R | F1 | F2 | TP / FP / FN |
|---|---:|---:|---:|---:|---|
| precision + skip | 32.4 | 56.1 | 41.1 | 48.9 | 97 / 202 / 76 |
| balanced + skip | 28.4 | 62.4 | 39.1 | 50.4 | 108 / 272 / 65 |
| recall + skip | 23.7 | 65.3 | 34.8 | 48.4 | 113 / 363 / 60 |

## 3. 同判官（deepseek-v4-pro）逐对（all profile）

| 近似同配置 | 历史 P/R/F1/F2 | 本次 P/R/F1/F2 | ΔP | ΔR | ΔF1 | ΔF2 |
|---|---|---|---:|---:|---:|---:|
| balanced + skip | 31.8 / 61.8 / 42.0 / 52.0 | 28.4 / 62.4 / 39.1 / 50.4 | -3.3 | 0.6 | -2.9 | -1.6 |
| precision + skip ≈ filtered-B | 36.0 / 56.6 / 44.0 / 50.8 | 32.4 / 56.1 / 41.1 / 48.9 | -3.6 | -0.6 | -2.9 | -1.9 |
| precision + noskip | 34.5 / 57.2 / 43.0 / 50.6 | （本次无 noskip 臂） | — | — | — | — |
| recall + skip | （历史无 recall 臂） | 23.7 / 65.3 / 34.8 / 48.4 | — | — | — | — |

## 4. 读法

- **方向一致**：两次都是 balanced 相对 precision 的 P↓、R↑；历史里 balanced+skip 的 F2（52.0）高于 precision+noskip（50.6），本次 balanced 的 F2（50.4）也高于 precision（48.9）；
- **数值差**：同判官下本次比历史低约 1.6–1.9pp F2（balanced+skip：52.0→50.4；precision+skip≈filtered-B：50.8→48.9），F1 低约 2.9pp；差异混了生成模型（deepseek-v4-flash → tencent/deepseek-v4.1-flash）与判官数（3 → 1，历史 hy4/MiniMax 判官的分数与 dsv4-pro 略有出入）；
- 历史 B（precision+noskip）为 50.6 F2；本次三臂均为 skip=true，没有同口径的 noskip 臂；
- 本次 recall 臂（历史无对应）：R 最高 65.3 但 FP 363，F2 48.4 为三臂最低。
