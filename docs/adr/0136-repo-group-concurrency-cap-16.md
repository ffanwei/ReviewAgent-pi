# 0136. 全仓检视组并发上限 5 → 16

**后续修订**（[ADR-0141](0141-accuracy-first-defaults.md)，2026-12-08）：
`limits.repoScan.groupConcurrency` 缺省由 1 改为 5；合法区间（1–16）不变。

**状态**：已接受（2026-12-07）
**关联**：[ADR-0121](0121-repo-review-large-file-solo-and-80k-120k.md)（全仓上限）、[ADR-0126](0126-repo-review-retry-budget.md)（组重试与预算）、R-04（执行层 v1 上限 5）
**范围**：只改 `limits.repoScan.groupConcurrency` 与 `--group-concurrency` 的合法区间；缺省值仍为 1，运行时调度逻辑不变。

## Context

R-04 的执行层 v1 把组并发硬限制为 1–5。这个 5 是当时按网关余量与宿主内存
留的安全余量（全仓实跑并发 3 稳定，3 组 + OCR 2 子任务总并发 5 可共存），
不是调度器或模型侧的能力上限。

后续使用中，5 组并发在长任务上仍显不足；运行时 worker 池本身没有第二个
上限（只按待跑组数收缩），所以瓶颈实际来自两处入参校验：
`limits.repoScan.groupConcurrency` 的 `intOr(..., 1, 5, ...)` 与
`--group-concurrency` 的 `parseOptionalSpikeInt(..., 1, 5)`。

## Decision

1. 两处上限统一放宽到 **16**（含 16）：`limits.repoScan.groupConcurrency`
   与 `--group-concurrency` 的合法区间改为 1–16。
2. 缺省值保持 1（串行），不改变现有任务的计费与延迟特性。
3. 运行时调度不变：并发数仍按 `min(groupConcurrency, 待跑组数)` 收缩；
   不引入自适应并发、令牌桶或按 provider 限流。
4. 文档同步：设计契约表、流程图、`config init` 注释与 `PiAgent.example.jsonc`
   的区间说明。

## Consequences

- **正**：需要高吞吐时可按机器与网关余量显式调高，不必改代码。
- **负 / 风险**：上限只是护栏，不代表安全值。并发越高，网关 429 / 5xx、
  宿主内存与单组上下文压力越大；全仓实跑曾在 253 组时被宿主内存保护停止。
  限流与容量仍由调用方按环境自行控制（服务端重试 / 预算 / 并发数组合）。
- **不做**：不提供自适应并发；不同步放宽 PR 分片并发
  `limits.split.concurrency`（仍是 1–8，见 ADR-0112）；不改 `job.json`
  指纹语义（`configHash` 仍包含 `groupConcurrency`）。

## 验收标准

1. **配置单测**：`groupConcurrency: 16` 通过并解析为 16；`17` 抛
   `repoScan.groupConcurrency` 配置错误。
2. **CLI 单测**：`--group-concurrency 16` 解析成功；`17` 报
   `expected 1..16`。
3. **回归**：缺省仍为 1；1–5 的旧配置行为不变。

## 实施记录（2026-12-07）

| 文件 | 内容 |
|---|---|
| `src/shared/config-limits.ts` | `intOr` 上限 5 → 16 |
| `src/cli/args.ts` | `--group-concurrency` 上限 5 → 16 |
| `src/shared/config.ts` / `PiAgent.example.jsonc` | 注释补区间 1–16 |
| `docs/design/全仓扫描-方案与契约.md` / `docs/design/assets/repo-review-flow/01-global.dot` | 契约与流程图同步 |
| 测试 | config / args 边界单测 |
