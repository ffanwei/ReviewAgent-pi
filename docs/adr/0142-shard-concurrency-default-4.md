# 0142. 分片并发缺省 2 → 4

**状态**：已接受（2026-12-08）
**关联**：[ADR-0112](0112-shard-concurrency.md)（分片并发机制与合法区间）、[ADR-0139](0139-large-mr-admission-sharding-budget.md)（大 MR 分片与时间预算）
**范围**：只改 `limits.split.concurrency` 缺省值；1–8 的合法区间、按片序聚合与回调语义不变。

## Context

50 文件 / 5 文件每片的 MR 最少 10 片；2 并发意味着 5 波，长行 diff 到 13–15 片时是 7–8 波。配合 85 分钟停派与 110 分钟中止，尾部片容易变成 `not-reached`。准确率优先场景下，提高分片并发比单纯调大 `maxShards` 更能减少尾部未覆盖。

## Decision

`limits.split.concurrency` 缺省值由 **2** 改为 **4**：

- 合法区间仍为 1–8；
- 达到或超过片数时自动收窄到片数（现有调度逻辑）；
- 聚合顺序、事件片标签、MCP 片级上报顺序仍按片号，不因并发改变；
- 回放 lane 固定为 2（或场景覆盖值），保持历史 trace 的请求/回调形态。

## Consequences

- 15 片的 50 文件 MR 从 8 波降到 4 波；
- 同时在飞的模型流从 2 条增到 4 条，网关限流、内存峰值与请求建立超时压力上升；
- 片级 `request-timeline` 仍按 AsyncLocalStorage 隔离，审计与聚合口径不变；
- 需要更保守时可显式设回 2。
