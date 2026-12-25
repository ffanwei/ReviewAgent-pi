# CRB filtered-B：B 臂离线去掉 test 路径意见后重判

> B = `reviewPriority.mr=precision` + `testFiles.skip=false`，323 findings。
> Filtered-B = 同一份 B 生成结果，判分前删除落在 test 路径的 findings（323→300，0 条 test 路径），重建官方 `benchmark_data.json` 后完整重跑 step2 → step2_5 → step3 → `score_profiles.py`。
> 三判官各自独立判分、不平均；其余配置与 A/B 两臂一致（deepseek-v4-flash、rep1、50 PR）。

## 1. 总体成绩（B → Filtered-B）

| judge | profile | P | R | F1 | F2 |
|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 30.9 → 32.6 (+1.7) | 60.4 → 60.4 (+0.0) | 40.9 → 42.3 (+1.4) | 50.7 → 51.6 (+0.9) |
| deepseek-v4-pro | core | 33.6 → 34.8 (+1.3) | 60.1 → 58.9 (-1.3) | 43.1 → 43.8 (+0.7) | 51.9 → 51.7 (-0.2) |
| deepseek-v4-pro | all | 34.5 → 36.0 (+1.5) | 57.2 → 56.6 (-0.6) | 43.0 → 44.0 (+1.0) | 50.6 → 50.8 (+0.3) |
| hy4-flash | strict | 29.7 → 30.2 (+0.5) | 62.6 → 57.6 (-5.0) | 40.3 → 39.6 (-0.7) | 51.2 → 48.7 (-2.5) |
| hy4-flash | core | 32.2 → 32.2 (-0.0) | 62.0 → 55.7 (-6.3) | 42.4 → 40.8 (-1.6) | 52.4 → 48.6 (-3.7) |
| hy4-flash | all | 33.1 → 33.2 (+0.1) | 59.0 → 53.2 (-5.8) | 42.4 → 40.9 (-1.5) | 51.0 → 47.5 (-3.5) |
| MiniMax-M3.1-Flash | strict | 30.7 → 31.8 (+1.1) | 66.2 → 63.3 (-2.9) | 41.9 → 42.3 (+0.4) | 53.7 → 52.8 (-0.9) |
| MiniMax-M3.1-Flash | core | 33.1 → 33.7 (+0.6) | 65.2 → 60.8 (-4.4) | 43.9 → 43.3 (-0.6) | 54.6 → 52.3 (-2.3) |
| MiniMax-M3.1-Flash | all | 34.0 → 34.6 (+0.6) | 61.8 → 57.8 (-4.0) | 43.9 → 43.3 (-0.6) | 53.1 → 51.0 (-2.2) |

## 2. all profile TP / FP / FN

| judge | B TP/FP/FN | Filtered-B TP/FP/FN |
|---|---|---|
| deepseek-v4-pro | 99 / 188 / 74 | 98 / 174 / 75 |
| hy4-flash | 102 / 206 / 71 | 92 / 185 / 81 |
| MiniMax-M3.1-Flash | 107 / 208 / 66 | 100 / 189 / 73 |

## 3. 成本

| 臂 | PRs | findings | token | 均时(s) |
|---|---:|---:|---:|---:|
| B | 50 | 323 | 65,988,137 | 434 |
| Filtered-B | 50 | 300 | 65,988,137 | 434 |

## 4. 读法

- 去掉 23 条 test 路径 findings 后，三判官 precision 仅 +0.1～+1.5pp；recall 反而多下降（hy4 −5.8、MiniMax −4.0、deepseek −0.6，all profile）。
- F1/F2 多数下降：hy4 F2 −3.5、MiniMax F2 −2.2、deepseek F2 +0.3；只有 deepseek 的 strict/all F1 小幅上升。
- 说明这些 test 路径 findings 并非纯 FP：三判官 TP 分别减少 1 / 10 / 7，FP 减少 14 / 21 / 19；因此“统一不报 test”不是提分杠杆，B 臂相对 A 的 precision 提升不来自 test 文件。
- **注意**：Filtered-B 重新跑了官方 step2，候选会被判官模型重新抽取，步骤本身有随机性（B 候选 315/331/346 → Filtered 299/304/333，并非严格 −23），所以差值不能逐条归因。
- 要拆分 `precision` 与 `testFiles.skip` 两个变量，仍需补 `balanced+不跳 test` 和 `precision+跳 test` 两臂。

