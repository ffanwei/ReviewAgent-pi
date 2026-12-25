# CRB offline 50 PR · glm-5.4 · balanced + 不跳测试 · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=balanced` + `testFiles.skip=false` + 模型 `tencent/glm-5.4` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `tencent/glm-5.4`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro / tencent/deepseek-v4.1-flash / qwen3.8-flash。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 32
- 官方 step3 错误数：deepseek-v4-pro=0, tencent/deepseek-v4.1-flash=0, qwen3.8-flash=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 22.0 | 58.3 | 32.0 | 43.8 | 81 / 287 / 58 |
| deepseek-v4-pro | core | 24.3 | 58.2 | 34.3 | 45.5 | 92 / 287 / 66 |
| deepseek-v4-pro | all | 25.5 | 56.6 | 35.1 | 45.5 | 98 / 287 / 75 |
| tencent/deepseek-v4.1-flash | strict | 22.6 | 61.2 | 33.0 | 45.6 | 85 / 291 / 54 |
| tencent/deepseek-v4.1-flash | core | 24.8 | 60.8 | 35.2 | 47.1 | 96 / 291 / 62 |
| tencent/deepseek-v4.1-flash | all | 26.0 | 59.0 | 36.0 | 47.0 | 102 / 291 / 71 |
| qwen3.8-flash | strict | 21.5 | 61.2 | 31.8 | 44.6 | 85 / 311 / 54 |
| qwen3.8-flash | core | 23.4 | 60.1 | 33.7 | 45.8 | 95 / 311 / 63 |
| qwen3.8-flash | all | 24.5 | 58.4 | 34.5 | 45.7 | 101 / 311 / 72 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | tencent/deepseek-v4.1-flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 1 | qwen3.8-flash | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 25.5 | 46.9 | 33.0 | 40.2 | 38 / 111 / 43 |
| 2-10 | tencent/deepseek-v4.1-flash | 25.3 | 46.9 | 32.9 | 40.1 | 38 / 112 / 43 |
| 2-10 | qwen3.8-flash | 23.0 | 45.7 | 30.6 | 38.1 | 37 / 124 / 44 |
| 11-20 | deepseek-v4-pro | 25.6 | 75.0 | 38.2 | 54.2 | 30 / 87 / 10 |
| 11-20 | tencent/deepseek-v4.1-flash | 24.8 | 75.0 | 37.3 | 53.4 | 30 / 91 / 10 |
| 11-20 | qwen3.8-flash | 23.6 | 75.0 | 35.9 | 52.3 | 30 / 97 / 10 |
| 21+ | deepseek-v4-pro | 24.8 | 58.0 | 34.7 | 45.7 | 29 / 88 / 21 |
| 21+ | tencent/deepseek-v4.1-flash | 27.5 | 66.0 | 38.8 | 51.6 | 33 / 87 / 17 |
| 21+ | qwen3.8-flash | 27.0 | 66.0 | 38.4 | 51.2 | 33 / 89 / 17 |
| ALL | deepseek-v4-pro | 25.5 | 56.6 | 35.1 | 45.5 | 98 / 287 / 75 |
| ALL | tencent/deepseek-v4.1-flash | 26.0 | 59.0 | 36.0 | 47.0 | 102 / 291 / 71 |
| ALL | qwen3.8-flash | 24.5 | 58.4 | 34.5 | 45.7 | 101 / 311 / 72 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 69,556 | 104 |
| 2-10 | 30 | 150 | 9,262,724 | 342 |
| 11-20 | 11 | 132 | 8,462,314 | 413 |
| 21+ | 8 | 119 | 9,962,920 | 439 |
| ALL | 50 | 403 | 27,757,514 | 369 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

