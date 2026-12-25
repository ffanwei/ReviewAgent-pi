# CRB offline 50 PR · tier-precision + 跳测试（tencent/dsv41） · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=precision` + `testFiles.skip=true` + CRB baseline (`mrSkip=null`, `boundary.maxFiles/maxDiffLines=null`, `split.maxShards=40`) +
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
| deepseek-v4-pro | strict | 29.9 | 61.9 | 40.3 | 50.9 | 86 / 202 / 53 |
| deepseek-v4-pro | core | 31.5 | 58.9 | 41.1 | 50.2 | 93 / 202 / 65 |
| deepseek-v4-pro | all | 32.4 | 56.1 | 41.1 | 48.9 | 97 / 202 / 76 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 66.7 | 100.0 | 80.0 | 90.9 | 2 / 1 / 0 |
| 2-10 | deepseek-v4-pro | 30.2 | 43.2 | 35.5 | 39.8 | 35 / 81 / 46 |
| 11-20 | deepseek-v4-pro | 37.2 | 72.5 | 49.2 | 60.9 | 29 / 49 / 11 |
| 21+ | deepseek-v4-pro | 30.4 | 62.0 | 40.8 | 51.3 | 31 / 71 / 19 |
| ALL | deepseek-v4-pro | 32.4 | 56.1 | 41.1 | 48.9 | 97 / 202 / 76 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 89,261 | 58 |
| 2-10 | 30 | 127 | 10,374,269 | 169 |
| 11-20 | 11 | 93 | 14,311,750 | 244 |
| 21+ | 8 | 112 | 19,054,166 | 275 |
| ALL | 50 | 334 | 43,829,446 | 200 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

