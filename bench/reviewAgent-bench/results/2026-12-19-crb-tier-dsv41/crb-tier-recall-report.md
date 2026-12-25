# CRB offline 50 PR · tier-recall + 跳测试（tencent/dsv41） · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=recall` + `testFiles.skip=true` + CRB baseline (`mrSkip=null`, `boundary.maxFiles/maxDiffLines=null`, `split.maxShards=40`) +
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
| deepseek-v4-pro | strict | 21.4 | 71.2 | 32.9 | 48.6 | 99 / 363 / 40 |
| deepseek-v4-pro | core | 22.9 | 68.4 | 34.3 | 49.0 | 108 / 363 / 50 |
| deepseek-v4-pro | all | 23.7 | 65.3 | 34.8 | 48.4 | 113 / 363 / 60 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 24.5 | 56.8 | 34.2 | 44.9 | 46 / 142 / 35 |
| 11-20 | deepseek-v4-pro | 20.0 | 72.5 | 31.4 | 47.5 | 29 / 116 / 11 |
| 21+ | deepseek-v4-pro | 26.2 | 74.0 | 38.7 | 54.3 | 37 / 104 / 13 |
| ALL | deepseek-v4-pro | 23.7 | 65.3 | 34.8 | 48.4 | 113 / 363 / 60 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 77,887 | 50 |
| 2-10 | 30 | 195 | 10,726,366 | 175 |
| 11-20 | 11 | 164 | 11,720,574 | 263 |
| 21+ | 8 | 154 | 21,339,046 | 321 |
| ALL | 50 | 515 | 43,863,873 | 215 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

