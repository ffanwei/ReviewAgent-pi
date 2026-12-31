# CRB offline 50 PR · CRB precision-neutral noskip r3（不跳过测试文件） · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `priorityExperiment=precision-neutral-scope` + OCR 同步语言清单 + `coverage.repair.enabled=true` + `confidence.min=0` + `testFiles.skip=false` + `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40` +
> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；
> 模型 `tencent/deepseek-v4.1-flash`，rep1。
>
> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →
> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成
> deepseek-v4-pro。

- 生成状态：ok=50 failed=0 timeout=0；skip=0
- 测试路径 findings = 89
- 官方 step3 错误数：deepseek-v4-pro=0

## 1. 总体成绩（官方 profile，β=2）

| judge | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| deepseek-v4-pro | strict | 21.7 | 79.9 | 34.1 | 52.0 | 111 / 401 / 28 |
| deepseek-v4-pro | core | 23.9 | 79.7 | 36.8 | 54.4 | 126 / 401 / 32 |
| deepseek-v4-pro | all | 25.2 | 78.0 | 38.1 | 55.0 | 135 / 401 / 38 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 50.0 | 50.0 | 50.0 | 50.0 | 1 / 1 / 1 |
| 2-10 | deepseek-v4-pro | 28.1 | 75.3 | 40.9 | 56.4 | 61 / 156 / 20 |
| 11-20 | deepseek-v4-pro | 24.4 | 82.5 | 37.7 | 55.9 | 33 / 102 / 7 |
| 21+ | deepseek-v4-pro | 22.0 | 80.0 | 34.5 | 52.4 | 40 / 142 / 10 |
| ALL | deepseek-v4-pro | 25.2 | 78.0 | 38.1 | 55.0 | 135 / 401 / 38 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 2 | 81,781 | 56 |
| 2-10 | 30 | 230 | 15,340,085 | 191 |
| 11-20 | 11 | 156 | 15,183,227 | 220 |
| 21+ | 8 | 189 | 16,352,786 | 305 |
| ALL | 50 | 577 | 46,957,879 | 213 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。

