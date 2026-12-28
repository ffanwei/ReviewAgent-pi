# CRB offline 50 PR · precision neutral (repair on) · 官方 judge 管线（RM-04）

> 生成：`config init` 缺省 + `priorityExperiment=precision-neutral-scope` + OCR 同步语言清单 + `coverage.repair.enabled=true` +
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
| deepseek-v4-pro | strict | 21.8 | 68.3 | 33.1 | 47.9 | 95 / 340 / 44 |
| deepseek-v4-pro | core | 23.3 | 65.2 | 34.3 | 47.9 | 103 / 340 / 55 |
| deepseek-v4-pro | all | 24.8 | 64.7 | 35.8 | 49.0 | 112 / 340 / 61 |

## 2. 按文件数桶（官方 all profile，β=2）

| bucket | judge | P | R | F1 | F2 | TP / FP / FN |
|---|---|---|---|---|---|---|
| 1 | deepseek-v4-pro | 33.3 | 50.0 | 40.0 | 45.5 | 1 / 2 / 1 |
| 2-10 | deepseek-v4-pro | 28.1 | 55.6 | 37.3 | 46.5 | 45 / 115 / 36 |
| 11-20 | deepseek-v4-pro | 21.8 | 72.5 | 33.5 | 49.5 | 29 / 104 / 11 |
| 21+ | deepseek-v4-pro | 23.7 | 74.0 | 35.9 | 52.0 | 37 / 119 / 13 |
| ALL | deepseek-v4-pro | 24.8 | 64.7 | 35.8 | 49.0 | 112 / 340 / 61 |

## 3. 成本

| bucket | PRs | findings | token | 均时(s) |
|---|---|---|---|---|
| 1 | 1 | 3 | 75,176 | 65 |
| 2-10 | 30 | 172 | 11,533,060 | 177 |
| 11-20 | 11 | 155 | 15,929,604 | 220 |
| 21+ | 8 | 171 | 17,364,084 | 277 |
| ALL | 50 | 501 | 44,901,924 | 200 |

## 4. 口径说明

- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；
- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；
- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；
- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。


## 5. 与 12-19 CRB precision 基线对照

| Profile | 12-19 precision 基线 F2（P / R） | 本轮 neutral + repair F2（P / R） | ΔF2 |
|---|---:|---:|---:|
| strict | 50.9（29.9 / 61.9） | 47.9（21.8 / 68.3） | -3.0 |
| core | 50.2（31.5 / 58.9） | 47.9（23.3 / 65.2） | -2.3 |
| all | 48.9（32.4 / 56.1） | 49.0（24.8 / 64.7） | +0.1 |

- 12-19 precision 基线：334 findings，43.8M token（旧代码口径，未启用阶段六 / 覆盖补漏，部分默认项不同）；本轮：501 findings，44.90M token，均时 200s。
- 变化方向与 AACR 一致：召回上升（core +6.3）、精确率下降（core −8.2），CRB 上 strict/core F2 回退、all 持平。因基线不是同代码单变量对照，该结果仅作跨 benchmark 参考，不能单独归因于 neutral 范围句或语言清单。
- 配置：neutral 模板 `configs/crb-precision-neutral-dsv41.jsonc`（基于 `aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc`，按 CRB 历史口径放宽 `boundary` / `mrSkip`=null、`maxShards=40`、`maxFilesPerShardLite=10`）。
