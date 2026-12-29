# CRB offline 50 PR · precision neutral + drop style_nit + confidence 0.55 · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `priorityExperiment=precision-neutral-scope` + OCR 同步语言清单 + `coverage.repair.enabled=true` + `findingSelection.dropReasonCodes=["style_nit"]` + `confidence.min=0.55` +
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
| deepseek-v4-pro | strict | 30.7 | 67.6 | 42.2 | 54.5 | 94 / 212 / 45 |
| deepseek-v4-pro | core | 32.3 | 63.9 | 42.9 | 53.4 | 101 / 212 / 57 |
| deepseek-v4-pro | all | 33.1 | 60.7 | 42.9 | 52.0 | 105 / 212 / 68 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 66.7 | 100.0 | 80.0 | 90.9 | 2 / 1 / 0 |
| 2-10 | deepseek-v4-pro | 32.1 | 53.1 | 40.0 | 46.9 | 43 / 91 / 38 |
| 11-20 | deepseek-v4-pro | 35.0 | 70.0 | 46.7 | 58.3 | 28 / 52 / 12 |
| 21+ | deepseek-v4-pro | 32.0 | 64.0 | 42.7 | 53.3 | 32 / 68 / 18 |
| ALL | deepseek-v4-pro | 33.1 | 60.7 | 42.9 | 52.0 | 105 / 212 / 68 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 77,302 | 60 |
| 2-10 | 30 | 140 | 10,999,155 | 170 |
| 11-20 | 11 | 87 | 16,332,029 | 224 |
| 21+ | 8 | 106 | 18,860,999 | 278 |
| ALL | 50 | 335 | 46,269,485 | 197 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

