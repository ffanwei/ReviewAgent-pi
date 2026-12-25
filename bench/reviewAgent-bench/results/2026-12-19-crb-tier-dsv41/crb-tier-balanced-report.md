# CRB offline 50 PR · tier-balanced + 跳测试（tencent/dsv41） · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=balanced` + `testFiles.skip=true` + CRB baseline (`mrSkip=null`, `boundary.maxFiles/maxDiffLines=null`, `split.maxShards=40`) +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `tencent/deepseek-v4.1-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 0
- 官方 step3 错误数：deepseek-v4-pro=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 25.9 | 68.3 | 37.5 | 51.5 | 95 / 272 / 44 |
| deepseek-v4-pro | core | 27.7 | 65.8 | 39.0 | 51.6 | 104 / 272 / 54 |
| deepseek-v4-pro | all | 28.4 | 62.4 | 39.1 | 50.4 | 108 / 272 / 65 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 28.3 | 50.6 | 36.3 | 43.7 | 41 / 104 / 40 |
| 11-20 | deepseek-v4-pro | 27.0 | 75.0 | 39.7 | 55.4 | 30 / 81 / 10 |
| 21+ | deepseek-v4-pro | 29.5 | 72.0 | 41.9 | 55.9 | 36 / 86 / 14 |
| ALL | deepseek-v4-pro | 28.4 | 62.4 | 39.1 | 50.4 | 108 / 272 / 65 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 73,863 | 89 |
| 2-10 | 30 | 151 | 10,361,047 | 174 |
| 11-20 | 11 | 126 | 13,383,705 | 225 |
| 21+ | 8 | 130 | 17,989,753 | 250 |
| ALL | 50 | 409 | 41,808,368 | 196 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

