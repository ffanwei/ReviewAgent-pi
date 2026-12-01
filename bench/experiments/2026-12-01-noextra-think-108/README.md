# 五类一次性调用关思考缺省：108 条全量（ADR-0131）

> **后续修订（2026-12-01，见 `../2026-12-01-noextra-think-matched-108/`）**：同配置
> 对照臂（prior 配置 + 五类 off、同构建）测得 **41.3 / 25.0 / 31.2**，与本臂相差
> +2.9pp，而两臂 wire 等价、finding 文本长度相同（中位 264 vs 266）。因此本臂相对
> prior 的 −3.8pp **不能归因于提示词或 thinking**，主因是单 rep 的生成采样波动；
> 下文按当时记录保留。

> 2026-12-01 · 分支 `exp-repo-review` · 判官 `deepseek-v4-pro`（thinking off）
> 原始产物：`evaluation/results/iterF91-108/reviewpi/20261201-noextra-think-108/`
> 日志：`logs/noextra-108.log`、`logs/noextra-rejudge3.log`

## 目的

ADR-0131 把一次性调用的思考开关按类别收进 `limits.thinking.categories`，五类缺省
`off`（coverage-repair / candidate-repair / reply-repair / summary / history-verdict）。
本实验跑满 108 条，确认这组缺省不会伤质量、并记录成本。

## 配置

以 `~/.PiAgent/benchmark-aacr-v2-noextra-think.jsonc` 跑（`benchmark-aacr-v2-repair.jsonc`
+ `limits.thinking` 缺省 + repair 8 请求 / 24,000 字符 / 12 hunk）：

| 项 | 值 |
|---|---|
| 模型 | `deepseek-v4.1-flash` |
| `limits.coverage.repair` | enabled / `maxRequests=8` / `maxChars=24000` / `maxHunksPerRequest=12` |
| `limits.findingScope.enabled` | false（评测专用；产品缺省 true） |
| `reviewer.maxOutputTokens` / `contextWindow` | 32768 / 1,000,000 |
| `limits.thinking.categories` | 五类全部 `off` |
| 判官 | `deepseek-v4-pro`，`thinking.type=disabled`，3 轮独立评测取平均 |

## 运行

| 项 | 值 |
|---|---:|
| 实例 | 108 / 108 `ok`（skipped 0 / failed 0） |
| 总耗时 / 均值 | 20,143.5 s / 186.5 s |
| 生成 findings | 388 |
| 覆盖补漏 | 487 请求 / 候选 310 / 通过验证 75 / 拒绝 235 / 失败 0 |

## 判官结果（3 轮平均）

| 轮次 | P | R | B |
|---|---:|---:|---:|
| 1 | 36.1% | 22.8% | 27.9% |
| 2 | 37.4% | 23.5% | 28.9% |
| 3 | 36.3% | 23.1% | 28.2% |
| **平均** | **36.6%** | **23.1%** | **28.3%** |

对照臂 `2026-11-30-thinkingoff-108`（3 次判定：40.5/40.0/40.3）：

| 臂 | P | R | B | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|
| prior 关思考（repair 12 hunk） | 40.3% | 26.7% | 32.1% | 390 | 157 |
| **本轮五类关思考** | 36.6% | 23.1% | 28.3% | 388 | 142 |

- ΔB −3.8pp，单轮配对的 bootstrap 95% CI [−5.6, +0.8]（`compare_arms.py`，未过显著线，但方向稳定）；
- 逐实例覆盖 GT：**22 升 / 30 降 / 56 平**；净下降由 `cline@d0a8db8`（−7）、
  `lvgl@e526b2a`（−4）、`timescaledb@f84194c`（−2.7）等少数实例主导；
- 生成条数基本不变（388 vs 390），差在「同一条数命中更少」。

## 关键结论：这个差距不能归因于 thinking

日志逐任务核对：108 条里

- `candidate-repair` 调用 **0 次**、`reply-repair` 调用 **0 次**（无 schema / JSON 修复需求）；
- `summary` 未调用（MR 评测未开 MCP 上报）；
- `history-verdict` 只属于全仓检视；
- `coverage-repair` 在对照臂**本来就是关的**。

因此两臂发往模型的请求在 thinking 维度完全一致；关掉五类在本 benchmark 上是
**不可测量的空操作**。本轮与对照臂的 −3.8pp 来自同批引入的其它差异：

| 差异 | prior | 本轮 |
|---|---|---|
| `limits.findingScope.enabled` | true | false（实测 `OUT_OF_SCOPE` 拦截两臂均为 0，无效果） |
| `reviewer.maxOutputTokens` | 自动 | 32768 |
| `reviewer.contextWindow` | 自动 | 1,000,000 |
| `limits.timeouts.oneShotMs` | 600 s | 300 s |
| 提示词 | ADR-0127 之前 | ADR-0127 通俗化之后 |

最可疑的是 ADR-0127：finding 文本显著变短——

| 字段均长（字符） | prior | 本轮 |
|---|---:|---:|
| `summary` | 50 | 43 |
| `failure_scenario` | 428 | 283 |

判官按语义比对；描述更短、更少术语时，命中同文件参考意见的机会变小。这与
「通俗化」的产品取向是权衡关系，不是 thinking 配置的回归。

## 成本

| | prior 关思考 | 本轮 | Δ |
|---|---:|---:|---:|
| 计费 token（非缓存输入 + 输出） | 5.636M | 6.264M | **+11.1%** |
| 输出 token | 2.741M | 2.612M | −4.7% |
| 非缓存输入 | 2.895M | 3.652M | +26.2% |
| 缓存读取 | 57.22M | 50.25M | −12.2% |
| 补漏输出 | 203.9k | 196.6k | −3.6% |

计费上涨来自缓存命中率下降（95.2% → 93.2%）而非输出变多；这在两臂请求序列
近似（rounds 109 / 109，toolCalls 2,645 / 2,598）的情况下更像供应商缓存行为
或提示词前缀变化，不能归因于 thinking。**本 benchmark 也无法度量另外四类的成本
收益**：bridge 的 `token_usage_breakdown` 只记 `agent` 与 `coverage_repair` 两路，
候选修复 / 回复修复 / 总结 / 历史裁决的 usage 不在其中。

## 结论

- 五类关思考缺省**不能**用 108 条 MR benchmark 证明收益或风险——四类根本不会被调用；
- 本轮相对 11-30 对照臂的 −3.8pp B 是配置与提示词差异的混合结果，**不可当作
  thinking 退化**；若要把这个差距归因清楚，需要一个与 prior 完全同配置
  （scope on / maxOutputTokens 自动 / contextWindow 自动 / oneShotMs 600 s）的对照臂；
- 真正需要复核的是 ADR-0127 通俗化对判官命中率的影响：描述变短 34% 与命中率
  下降方向一致，建议后续单独做「通俗化 on/off」对照。

## 注意事项

- 判官 3 轮平均仍在 ±1pp 内波动；单 rep 的生成采样差异与判官采样叠加，不能把
  0.5pp 级差异当结论；
- `metrics.json` 是 3 轮平均（`eval_rounds=3`）；`per-instance.json` 是逐实例
  多轮平均；`comparison.json` 是汇总与 CI；
- 审查耗时与缓存命中受供应商时段负载影响，不作归因。

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 3 轮平均 summary |
| `comparison.json` | 两臂汇总、Δ、CI、配置差异与调用计数 |
| `per-instance.json` | 逐实例 covered / matched 多轮平均与 Δ |
| `audit-summary.json` | 108 条精简审计（config 快照已脱敏） |
| `results/` | 108 条 top-level 结果 JSON |
| `logs/` | bridge 全量日志 + 3 轮判官日志 |
