# CRB offline 50 PR · CRB precision-neutral noskip r2（不跳过测试文件） · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `priorityExperiment=precision-neutral-scope` + OCR 同步语言清单 + `coverage.repair.enabled=true` + `confidence.min=0` + `testFiles.skip=false` + `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `tencent/deepseek-v4.1-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 91
- 官方 step3 错误数：deepseek-v4-pro=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 18.3 | 67.6 | 28.7 | 43.9 | 94 / 421 / 45 |
| deepseek-v4-pro | core | 20.6 | 69.0 | 31.7 | 46.9 | 109 / 421 / 49 |
| deepseek-v4-pro | all | 22.0 | 68.8 | 33.4 | 48.3 | 119 / 421 / 54 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 24.8 | 65.4 | 35.9 | 49.3 | 53 / 161 / 28 |
| 11-20 | deepseek-v4-pro | 20.8 | 77.5 | 32.8 | 50.2 | 31 / 118 / 9 |
| 21+ | deepseek-v4-pro | 19.4 | 68.0 | 30.2 | 45.3 | 34 / 141 / 16 |
| ALL | deepseek-v4-pro | 22.0 | 68.8 | 33.4 | 48.3 | 119 / 421 / 54 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 96,116 | 67 |
| 2-10 | 30 | 221 | 15,685,407 | 204 |
| 11-20 | 11 | 167 | 14,781,129 | 234 |
| 21+ | 8 | 183 | 15,264,062 | 308 |
| ALL | 50 | 573 | 45,826,714 | 224 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

