# CRB offline 50 PR · DeepSeek-v4.1-flash · balanced + 不跳测试 · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `reviewPriority.mr=balanced` + `testFiles.skip=false` + 模型 `tencent/deepseek-v4.1-flash` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `tencent/deepseek-v4.1-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 44
- 官方 step3 错误数：deepseek-v4-pro=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 24.3 | 69.1 | 36.0 | 50.5 | 96 / 299 / 43 |
| deepseek-v4-pro | core | 26.2 | 67.1 | 37.7 | 51.1 | 106 / 299 / 52 |
| deepseek-v4-pro | all | 26.9 | 63.6 | 37.8 | 50.0 | 110 / 299 / 63 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 26.9 | 53.1 | 35.7 | 44.4 | 43 / 117 / 38 |
| 11-20 | deepseek-v4-pro | 27.8 | 75.0 | 40.5 | 56.0 | 30 / 78 / 10 |
| 21+ | deepseek-v4-pro | 25.9 | 72.0 | 38.1 | 53.1 | 36 / 103 / 14 |
| ALL | deepseek-v4-pro | 26.9 | 63.6 | 37.8 | 50.0 | 110 / 299 / 63 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 72,999 | 55 |
| 2-10 | 30 | 167 | 14,924,009 | 179 |
| 11-20 | 11 | 125 | 16,705,587 | 228 |
| 21+ | 8 | 153 | 25,384,738 | 281 |
| ALL | 50 | 447 | 57,087,333 | 203 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

