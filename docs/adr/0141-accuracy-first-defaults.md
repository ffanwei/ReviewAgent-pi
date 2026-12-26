# 0141. 准确率优先的缺省参数

**状态**：已接受（2026-12-08）
**后续修订**（2026-12-26）：[ADR-0157](0157-phase6-refutation-and-finding-selection.md)「置信度门并入选择层」——`limits.confidence.min` 缺省由 0.5 改为 0，并在选择层生效的 MR diff 主路径上由 `findingSelection` 执行；本表其余缺省值不变。
**关联**：[ADR-0114](0114-retrieval-budget-and-defaults.md)（confidence 缺省）、[ADR-0118](0118-language-defect-checklists.md)（语言缺陷清单）、[ADR-0136](0136-repo-group-concurrency-cap-16.md)（组并发上限）、[ADR-0139](0139-large-mr-admission-sharding-budget.md)（分片上限）
**范围**：只改下列配置缺省值与 `config init` 模板；显式配置项与运行时算法不变。

## Context

产品默认面此前偏「省成本 / 保守观察」：置信度下限 0.3、语言缺陷清单全关、全仓组并发 1、分片硬上限 30、模型 id 缺省不剥前缀。准确率优先的使用场景需要更激进的上下文与过滤缺省，同时把 `config init` 生成值与运行期缺省保持一致。

## Decision

以下缺省值统一改为：

| 键 | 新缺省 | 旧缺省 |
|---|---|---|
| `reviewer.stripModelPrefix` | `true` | `false` |
| `limits.confidence.min` | `0.5` | `0.3` |
| `limits.repoScan.groupConcurrency` | `5` | `1` |
| `limits.languageRules` | `{ "mr": true, "repo": true }` | `{ "mr": false, "repo": false }` |
| `limits.split.maxShards` | `15` | `30` |

`limits.split.maxShardsWarn` 保持 12（仍满足 `maxShardsWarn ≤ maxShards`）。

## Consequences

- `config init` 模板与 `PiAgent.example.jsonc` 同步为上述值；
- 置信度 0.5 会在中文 tips / MCP 上报中丢弃 Low 档意见；`reviews_all.json` / stdout 仍全量；
- 语言缺陷清单默认开启会改变 MR 的 Phase 5 请求字节；冻结 trace 的回放 lane 显式钉住旧值（`languageRules` 全关、`confidence.min=0.3`），避免历史回放失配；
- 全仓组并发缺省 5 会提高同时在飞的模型请求数与内存峰值；
- 分片硬上限 15 比 30 更早触发 `too-many-shards` 跳过；
- 模型 id 缺省剥前缀；网关需要完整 `vendor/model` id 时显式设 `stripModelPrefix=false`。
