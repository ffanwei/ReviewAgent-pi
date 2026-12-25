# CRB offline 50 PR · B 臂离线去 test 路径意见 · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=precision` + `testFiles.skip=false`，判分前离线删除 test 路径 findings（323→300） +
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
| deepseek-v4-pro | strict | 32.6 | 60.4 | 42.3 | 51.6 | 84 / 174 / 55 |
| deepseek-v4-pro | core | 34.8 | 58.9 | 43.8 | 51.7 | 93 / 174 / 65 |
| deepseek-v4-pro | all | 36.0 | 56.6 | 44.0 | 50.8 | 98 / 174 / 75 |
| hy4-flash | strict | 30.2 | 57.6 | 39.6 | 48.7 | 80 / 185 / 59 |
| hy4-flash | core | 32.2 | 55.7 | 40.8 | 48.6 | 88 / 185 / 70 |
| hy4-flash | all | 33.2 | 53.2 | 40.9 | 47.5 | 92 / 185 / 81 |
| MiniMax-M3.1-Flash | strict | 31.8 | 63.3 | 42.3 | 52.8 | 88 / 189 / 51 |
| MiniMax-M3.1-Flash | core | 33.7 | 60.8 | 43.3 | 52.3 | 96 / 189 / 62 |
| MiniMax-M3.1-Flash | all | 34.6 | 57.8 | 43.3 | 51.0 | 100 / 189 / 73 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | hy4-flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | MiniMax-M3.1-Flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 37.0 | 49.4 | 42.3 | 46.3 | 40 / 68 / 41 |
| 2-10 | hy4-flash | 32.4 | 44.4 | 37.5 | 41.4 | 36 / 75 / 45 |
| 2-10 | MiniMax-M3.1-Flash | 34.5 | 49.4 | 40.6 | 45.5 | 40 / 76 / 41 |
| 11-20 | deepseek-v4-pro | 34.2 | 65.0 | 44.8 | 55.1 | 26 / 50 / 14 |
| 11-20 | hy4-flash | 35.6 | 65.0 | 46.0 | 55.8 | 26 / 47 / 14 |
| 11-20 | MiniMax-M3.1-Flash | 34.7 | 65.0 | 45.2 | 55.3 | 26 / 49 / 14 |
| 21+ | deepseek-v4-pro | 36.0 | 62.0 | 45.6 | 54.2 | 31 / 55 / 19 |
| 21+ | hy4-flash | 31.9 | 58.0 | 41.1 | 49.8 | 29 / 62 / 21 |
| 21+ | MiniMax-M3.1-Flash | 34.4 | 66.0 | 45.2 | 55.7 | 33 / 63 / 17 |
| ALL | deepseek-v4-pro | 36.0 | 56.6 | 44.0 | 50.8 | 98 / 174 / 75 |
| ALL | hy4-flash | 33.2 | 53.2 | 40.9 | 47.5 | 92 / 185 / 81 |
| ALL | MiniMax-M3.1-Flash | 34.6 | 57.8 | 43.3 | 51.0 | 100 / 189 / 73 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 80,233 | 124 |
| 2-10 | 30 | 114 | 22,127,255 | 408 |
| 11-20 | 11 | 89 | 15,566,094 | 424 |
| 21+ | 8 | 95 | 28,214,555 | 586 |
| ALL | 50 | 300 | 65,988,137 | 434 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

