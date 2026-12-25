# CRB offline 50 PR · 现行方案 precision + 不跳测试 · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=precision` + `testFiles.skip=false` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `deepseek-v4-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro / hy4-flash / MiniMax-M3.1-Flash。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 23（应为 0）
- 官方 step3 错误数：deepseek-v4-pro=0, hy4-flash=0, MiniMax-M3.1-Flash=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 30.9 | 60.4 | 40.9 | 50.7 | 84 / 188 / 55 |
| deepseek-v4-pro | core | 33.6 | 60.1 | 43.1 | 51.9 | 95 / 188 / 63 |
| deepseek-v4-pro | all | 34.5 | 57.2 | 43.0 | 50.6 | 99 / 188 / 74 |
| hy4-flash | strict | 29.7 | 62.6 | 40.3 | 51.2 | 87 / 206 / 52 |
| hy4-flash | core | 32.2 | 62.0 | 42.4 | 52.4 | 98 / 206 / 60 |
| hy4-flash | all | 33.1 | 59.0 | 42.4 | 51.0 | 102 / 206 / 71 |
| MiniMax-M3.1-Flash | strict | 30.7 | 66.2 | 41.9 | 53.7 | 92 / 208 / 47 |
| MiniMax-M3.1-Flash | core | 33.1 | 65.2 | 43.9 | 54.6 | 103 / 208 / 55 |
| MiniMax-M3.1-Flash | all | 34.0 | 61.8 | 43.9 | 53.1 | 107 / 208 / 66 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 100.0 | 50.0 | 66.7 | 55.6 | 1 / 0 / 1 |
| 1 | hy4-flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | MiniMax-M3.1-Flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 34.7 | 50.6 | 41.2 | 46.4 | 41 / 77 / 40 |
| 2-10 | hy4-flash | 33.6 | 51.9 | 40.8 | 46.8 | 42 / 83 / 39 |
| 2-10 | MiniMax-M3.1-Flash | 35.2 | 54.3 | 42.7 | 49.0 | 44 / 81 / 37 |
| 11-20 | deepseek-v4-pro | 32.9 | 65.0 | 43.7 | 54.4 | 26 / 53 / 14 |
| 11-20 | hy4-flash | 34.2 | 67.5 | 45.4 | 56.5 | 27 / 52 / 13 |
| 11-20 | MiniMax-M3.1-Flash | 33.3 | 67.5 | 44.6 | 56.0 | 27 / 54 / 13 |
| 21+ | deepseek-v4-pro | 34.8 | 62.0 | 44.6 | 53.6 | 31 / 58 / 19 |
| 21+ | hy4-flash | 31.4 | 64.0 | 42.1 | 53.0 | 32 / 70 / 18 |
| 21+ | MiniMax-M3.1-Flash | 32.7 | 70.0 | 44.6 | 57.0 | 35 / 72 / 15 |
| ALL | deepseek-v4-pro | 34.5 | 57.2 | 43.0 | 50.6 | 99 / 188 / 74 |
| ALL | hy4-flash | 33.1 | 59.0 | 42.4 | 51.0 | 102 / 206 / 71 |
| ALL | MiniMax-M3.1-Flash | 34.0 | 61.8 | 43.9 | 53.1 | 107 / 208 / 66 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 80,233 | 124 |
| 2-10 | 30 | 126 | 22,127,255 | 408 |
| 11-20 | 11 | 94 | 15,566,094 | 424 |
| 21+ | 8 | 101 | 28,214,555 | 586 |
| ALL | 50 | 323 | 65,988,137 | 434 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

