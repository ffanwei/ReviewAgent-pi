# CRB offline 50 PR · 现行方案 balanced + 跳过测试 · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=balanced` + `testFiles.skip=true` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `deepseek-v4-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro / hy4-flash / MiniMax-M3.1-Flash。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 0（应为 0）
- 官方 step3 错误数：deepseek-v4-pro=0, hy4-flash=0, MiniMax-M3.1-Flash=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 28.8 | 66.9 | 40.3 | 52.9 | 93 / 230 / 46 |
| deepseek-v4-pro | core | 30.7 | 64.6 | 41.6 | 52.9 | 102 / 230 / 56 |
| deepseek-v4-pro | all | 31.8 | 61.8 | 42.0 | 52.0 | 107 / 230 / 66 |
| hy4-flash | strict | 27.0 | 66.9 | 38.4 | 51.6 | 93 / 252 / 46 |
| hy4-flash | core | 28.8 | 64.6 | 39.8 | 51.7 | 102 / 252 / 56 |
| hy4-flash | all | 29.8 | 61.8 | 40.2 | 50.9 | 107 / 252 / 66 |
| MiniMax-M3.1-Flash | strict | 26.7 | 69.1 | 38.6 | 52.5 | 96 / 263 / 43 |
| MiniMax-M3.1-Flash | core | 28.3 | 65.8 | 39.6 | 52.1 | 104 / 263 / 54 |
| MiniMax-M3.1-Flash | all | 29.7 | 64.2 | 40.6 | 52.1 | 111 / 263 / 62 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | hy4-flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | MiniMax-M3.1-Flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 29.3 | 50.6 | 37.1 | 44.2 | 41 / 99 / 40 |
| 2-10 | hy4-flash | 29.7 | 53.1 | 38.1 | 45.8 | 43 / 102 / 38 |
| 2-10 | MiniMax-M3.1-Flash | 29.6 | 55.6 | 38.6 | 47.3 | 45 / 107 / 36 |
| 11-20 | deepseek-v4-pro | 33.3 | 70.0 | 45.2 | 57.4 | 28 / 56 / 12 |
| 11-20 | hy4-flash | 31.5 | 70.0 | 43.4 | 56.2 | 28 / 61 / 12 |
| 11-20 | MiniMax-M3.1-Flash | 28.1 | 67.5 | 39.7 | 52.7 | 27 / 69 / 13 |
| 21+ | deepseek-v4-pro | 33.3 | 74.0 | 46.0 | 59.5 | 37 / 74 / 13 |
| 21+ | hy4-flash | 28.5 | 70.0 | 40.5 | 54.2 | 35 / 88 / 15 |
| 21+ | MiniMax-M3.1-Flash | 30.6 | 76.0 | 43.7 | 58.6 | 38 / 86 / 12 |
| ALL | deepseek-v4-pro | 31.8 | 61.8 | 42.0 | 52.0 | 107 / 230 / 66 |
| ALL | hy4-flash | 29.8 | 61.8 | 40.2 | 50.9 | 107 / 252 / 66 |
| ALL | MiniMax-M3.1-Flash | 29.7 | 64.2 | 40.6 | 52.1 | 111 / 263 / 62 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 85,066 | 93 |
| 2-10 | 30 | 149 | 11,857,040 | 324 |
| 11-20 | 11 | 93 | 14,433,669 | 427 |
| 21+ | 8 | 122 | 21,560,961 | 499 |
| ALL | 50 | 366 | 47,936,736 | 370 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

