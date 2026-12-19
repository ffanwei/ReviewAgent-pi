# 快速验证：严格提示词 / verification 门对 P/R 的影响

> 日期：2026-12-07
> 实例集：21+ 4 个 + 11–20 抽 8 个，共 12 个 / 174 GT
> 生成：1 次/臂，12 并发；判官：deepseek-v4-pro，3 轮
> 结果目录：`D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi/20261207-quick-strict/`

## 1. 结论

在这 12 个实例上：

- **A（只改提示词）把 P 从 42.7% 提到 55.0%（+12.3pp）**，但 R 从 8.4% 降到 6.3%（-2.1pp），B 从 14.1% 降到 11.3%，generated 从 32 降到 20，FP/PR 从 1.53 降到 0.75。
- **B（A + verification 字段 + Phase 6 门禁）没有在 A 之上继续提升**：P 52.6%、R 5.7%、B 10.3%，三项都略低于 A。
- B 的代码门禁只拒绝了 **1 条候选**（mudler F001），到达候选门的 27 条候选里 unverified 占比 **3.7%**；模型基本都按要求输出了 `verification.status=confirmed`。**B 的差异主要来自提示词本身，verification 门禁不是有效增量。**
- 方向判断：严格提示词确实能用召回换准确率，但在这批数据上**净 B 变差**；如果目标是 PR 准确率优先，A 可作为候选开关继续验证；B 不建议默认开启。

## 2. 三臂设置

三臂共用同一份配置（`reviewPriority.mr=precision`、`findingScope=false`、thinking off、coverage repair 关闭、maxRounds=1、evidence drop、confidence 0.5、severity P2），唯一变量是 `limits.promptMode`：

| 臂 | promptMode | 变更 |
|---|---|---|
| baseline | `default` | 当前提示词，零改动 |
| A | `confirmed` | 系统提示 + Phase 5/6 追加“已确认 + 可执行”纪律；不要求额外字段 |
| B | `confirmed-gated` | A + 候选必须带 `verification.status=confirmed`、`checked` 非空、`unknowns` 为空；Phase 6 后代码门禁以 `VERIFICATION_FAILED` 拒绝不满足者 |

A/B 的提示词是追加段落，默认提示词与默认阶段指令字节不变。实验改动未提交。

## 3. 主结果（3 轮判官均值）

| 指标 | baseline | A | B |
|---|---:|---:|---:|
| P | 42.7% | **55.0%** | 52.6% |
| R | **8.4%** | 6.3% | 5.7% |
| B（harmonic） | **14.1%** | 11.3% | 10.3% |
| generated | 32 | 20 | 19 |
| matched GT | 14.7 | 11.0 | 10.0 |
| FP/PR | 1.53 | **0.75** | **0.75** |
| missed GT | 159.3 | 163.0 | 164.0 |
| 到达候选门 | 47 | 31 | 27 |
| evidence drop | 15 | 10 | 7 |
| verification 门禁拒绝 | — | — | 1 |
| unverified 占比 | — | — | 3.7% |

逐轮 P/R/B：

| 轮次 | baseline | A | B |
|---|---|---|---|
| 1 | 43.8 / 8.6 / 14.4 | 55.0 / 6.3 / 11.3 | 52.6 / 5.7 / 10.3 |
| 2 | 40.6 / 8.0 / 13.4 | 55.0 / 6.3 / 11.3 | 52.6 / 5.7 / 10.3 |
| 3 | 43.8 / 8.6 / 14.4 | 55.0 / 6.3 / 11.3 | 52.6 / 5.7 / 10.3 |

判官 `judge_mock=false`，`missing_instances=0`。

## 4. 被误杀的 GT

以“3 轮中至少 2 轮命中”为基准：

| 指标 | baseline | A | B |
|---|---:|---:|---:|
| 命中 GT 总数 | 15 | 11 | 10 |
| 丢失 baseline GT | — | 9 | 8 |
| 新增 baseline 没命中的 GT | — | 5 | 3 |
| 净变化 | — | -4 | -5 |

主要丢失：

- **Checkmate**：baseline 命中 GT 14/15/18，A/B 都丢了，只保留 16/19；
- **ollama**：baseline 命中 1/6，A/B 都丢了；A 保留 5，B 没有命中；
- **mudler**：baseline 命中 6/7，A/B 都丢了；
- **keycloak**：baseline 9/10，A/B 只保留 10。

主要新增：

- **lvgl**：A 新增 GT 1/15，B 新增 4/10；
- **appwrite**：A 新增 GT 10（但丢了 baseline 的 7）；
- **typescript-go**：A 新增 GT 3；
- **react / unionlabs**：B 各新增 1 / 2 条，A 没有。

## 5. 为什么 baseline 召回只有 8.4%

baseline 的瓶颈不是判官，而是**生成量和大 MR 覆盖**：

- 174 GT 只生成 32 条，`R` 的理论上限就是 `32/174=18.4%`；实际 8.4%。
- 12 个实例共 544 个 hunk：candidate 32（5.9%）、noIssue 0、notReached 511（94%）。
- 4 个 21+ 实例：GT 53，generated 12，matched 3，R=5.7%；8 个 11–20：GT 121，generated 20，matched 12，R=9.9%。
- precision preset 主动关掉了补漏：maxRounds=1、coverage repair off、phase5Sweep off；evidence drop 又删了 15 条候选（47→32）。
- 同样的 21+/11–20 在更接近 balanced/default 的 A′ 上 R 约 17.0%/22.9%，差距主要来自这些开关，而不是模型突然不会检视。

## 6. 判读与限制

- **P 的提升主要来自少报**：A 的 20 条里 11 条命中；baseline 的 32 条里 14 条命中。A 删掉了更多低质量候选，所以 P 升、R 降。
- **A 的 P 提升方向明确，但统计上不硬**：单次生成、20 条候选，P 的抽样误差约 ±11pp；12.3pp 的提升约 1 个标准误，不能当成定论。
- **B 的验证门几乎没工作**：模型对 `verification` 的遵从度很高，门禁只删了 1 条。B 与 A 的差异更像生成噪声，而不是门禁收益。
- **成本**：A/B 的 generated 和 FP 都下降，拒答更多；如果产品目标是“少打扰”，这是正收益；如果目标是召回，这是负收益。
- 12 个实例是小样本；21+ 只有 4 个，不能按桶下结论。

## 7. 建议

1. **不要把 B 作为默认方案**：`verification` 字段 + 门禁没有带来额外 P，反而多一段提示和一次字段检查；目前只在 1 条候选上生效。
2. **A 可以继续验证**：如果 PR 检视确实要“准确率优先”，A 的提示词值得在更大样本（至少 43 个 6–10/11–20/21+ 实例）上复跑 2 次生成，确认 P 提升是否稳定、R 损失是否可接受。
3. **若目标是召回，不要继续收紧提示词**：baseline 的 R 已被生成量卡在 18.4% 上限；优先补 coverage/second pass（分片、coverage repair、phase5Sweep），而不是加确认门槛。
4. **A 与 B 的取舍**：当前证据支持“提示词严格化有效、结构化验证字段无效”。如果只想加一个开关，选 A；B 的字段和门禁可以留作后续实验，不建议进入产品默认。

## 8. 复现

```bash
# 生成（12 并发）
cd D:/Project/bench/aacr-bench/evaluation
./.venv/Scripts/python.exe D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/run_quick_strict_12.py --concurrency 12

# 评测（每臂 3 轮判官）
for arm in baseline a b; do
  ./.venv/Scripts/python.exe -m pipeline run --stage eval --reviewer claude \
    --dataset data/iterF91-108-quick-strict-12.jsonl \
    --results-dir results/iterF91-108/reviewpi/20261207-quick-strict/$arm \
    --eval-rounds 3
done

# 汇总
./.venv/Scripts/python.exe D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/analyze_quick_strict.py
./.venv/Scripts/python.exe D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/analyze_quick_strict_gt.py
```

配置：`~/.PiAgent/benchmark-quick-strict-{baseline,a,b}.jsonc`。
