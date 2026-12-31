# CRB offline 50 PR · CRB precision-neutral noskip r1（不跳过测试文件） · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `priorityExperiment=precision-neutral-scope` + OCR 同步语言清单 + `coverage.repair.enabled=true` + `confidence.min=0` + `testFiles.skip=false` + `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `tencent/deepseek-v4.1-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 92
- 官方 step3 错误数：deepseek-v4-pro=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 19.9 | 74.8 | 31.4 | 48.2 | 104 / 419 / 35 |
| deepseek-v4-pro | core | 22.0 | 74.7 | 34.0 | 50.5 | 118 / 419 / 40 |
| deepseek-v4-pro | all | 23.0 | 72.3 | 34.9 | 50.6 | 125 / 419 / 48 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 40.0 | 100.0 | 57.1 | 76.9 | 2 / 3 / 0 |
| 2-10 | deepseek-v4-pro | 26.5 | 70.4 | 38.5 | 52.9 | 57 / 158 / 24 |
| 11-20 | deepseek-v4-pro | 19.2 | 72.5 | 30.4 | 46.6 | 29 / 122 / 11 |
| 21+ | deepseek-v4-pro | 21.4 | 74.0 | 33.2 | 49.6 | 37 / 136 / 13 |
| ALL | deepseek-v4-pro | 23.0 | 72.3 | 34.9 | 50.6 | 125 / 419 / 48 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 71,491 | 57 |
| 2-10 | 30 | 224 | 15,052,234 | 199 |
| 11-20 | 11 | 173 | 14,267,065 | 222 |
| 21+ | 8 | 186 | 16,568,563 | 309 |
| ALL | 50 | 585 | 45,959,353 | 219 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

