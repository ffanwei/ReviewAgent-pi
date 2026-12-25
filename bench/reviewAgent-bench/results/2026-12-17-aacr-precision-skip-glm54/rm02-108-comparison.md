# AACR-Bench v2 · 108 整体汇总（RM-02 近期实验 vs glm-5.4）

> 108 = 主集 39（`iterF91-108-c14def.jsonl`）+ 小集 69（`iterF91-108-small69.jsonl`，含 21+ 的 4 条）。
> 判分口径：仅 `deepseek-v4-pro` 单判官（thinking disabled / 8k），单轮文件级语义匹配。
> 历史 RM-02 为 4.1-flash；主集 3 reps 与同一份 small69 分别组合后取均值。
> glm-5.4 为本次 1 rep。

| 实验 | P | R | B | 生成意见 | 覆盖 GT / 总 GT |
|---|---:|---:|---:|---:|---:|
| RM-02 precision（4.1-flash） | 35.0 | 29.5 | 32.0 | 515 | 200 / 676 |
| RM-02 balanced（4.1-flash） | 33.8 | 35.4 | 34.6 | 633 | 239 / 676 |
| RM-02 recall（4.1-flash） | 26.5 | 39.2 | 31.6 | 906 | 265 / 676 |
| RM-02 combo（4.1-flash） | 27.8 | 40.7 | 33.0 | 902 | 275 / 676 |
| RM-02 precision-skip（4.1-flash） | 42.0 | 28.3 | 33.8 | 420 | 191 / 676 |
| **glm-5.4 precision-skip（本次）** | **42.7** | **24.3** | **30.9** | **370** | **164 / 676** |

## glm-5.4 precision-skip 的三组拆分（参考）

| 数据集 | 条数 | findings | P | R | B |
|---|---:|---:|---:|---:|---:|
| main | 39 | 190 | 39.5 | 23.5 | 29.5 |
| small69 | 69 | 180 | 46.1 | 25.1 | 32.5 |
| 21+ 专项（small69 的 4 条子集，单独复跑） | 4 | 29 | 51.7 | 30.2 | 38.1 |

## 读法

- 108 整体上，历史 4.1-flash 的 **balanced B 34.6** 最高，**precision-skip B 33.8** 次高（P 42.0 / R 28.3）；glm-5.4 precision-skip B **30.9**（P 42.7 / R 24.3），precision 略高但 recall 低 4pp。
- 与同配置的 4.1-flash precision-skip（B 33.8）相比，glm-5.4 在 108 整体上 B 低约 2.9pp，主要来自 recall（28.3→24.3）；生成意见 420→370 更少。
- 近期 S-09 loose / S-08 commit / C-14 等实验只覆盖主集 39（或更小），没有 108 完整口径，因此未并入本表；其主集 39 结果见各自 metrics 与 `RM-02` 汇总。
- 单 rep / 单判官，存在采样与判官方差；历史主集 3 reps、glm 1 rep。
