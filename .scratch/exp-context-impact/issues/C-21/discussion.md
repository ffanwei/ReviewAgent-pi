# C-21 讨论归档

## 2026-12-07 · 严格提示词与 verification 门

**问题**：precision preset 下，提示词要求「已确认 + 可执行」能否提升 P？再加 `verification` 字段和 Phase 6 代码门禁是否进一步提升？

**设置**：12 个实例（21+ 4、11–20 8；174 GT），三臂同配置，仅 `limits.promptMode` 不同；1 次生成、3 轮判官；12 并发。

**结果（3 轮均值）**：

| 臂 | P | R | B | generated | FP/PR | 误杀 baseline GT | unverified |
|---|---:|---:|---:|---:|---:|---:|---:|
| baseline | 42.7% | 8.4% | 14.1% | 32 | 1.53 | — | — |
| A | **55.0%** | 6.3% | 11.3% | 20 | 0.75 | 9（新增 5，净 −4） | — |
| B | 52.6% | 5.7% | 10.3% | 19 | 0.75 | 8（新增 3，净 −5） | 3.7%（1/27） |

**结论**：

- A 的严格提示词方向明确：P +12.3pp、FP/PR −51%，但 R −2.1pp、B −2.8pp；单次生成、20 条候选，P 的抽样误差约 ±11pp，不能当定论。
- B 没有在 A 之上继续提升；代码门禁只拒绝 1 条候选（mudler F001），模型对 `verification` 的遵从度很高。B 的额外字段/门禁不是有效增量。
- 若目标是召回，不要继续收紧提示词：baseline 的 R 已被生成量卡在 18.4% 上限（32 generated / 174 GT），优先补 coverage/second pass。
- 建议：B 不默认开启；A 可在更大样本（≥43 实例、2 次生成）上复跑确认后再决定是否作为 PR precision 的附加开关。

**限制**：12 个实例、单次生成；21+ 仅 4 个；P 提升的统计强度约 1 个标准误。

**产物**：[报告](../../quick-strict-prompt-report.md) · 原始结果 `evaluation/results/iterF91-108/reviewpi/20261207-quick-strict/` · 配置 `~/.PiAgent/benchmark-quick-strict-{baseline,a,b}.jsonc`。
