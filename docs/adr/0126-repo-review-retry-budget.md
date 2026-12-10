# 0126. 全仓检视的三级重试与组墙钟预算

**后续修订**（[ADR-0148](0148-stream-idle-timeout-and-repo-group-hard-deadline.md)，2026-12-09）：
新增 `limits.repoScan.groupMaxMs`（缺省 40 分钟）作为**单组累计**（含重试）的硬时限，到点
abort 在飞 Agent 流、记该组 `failed`、job 记 `partial`。`groupTimeBudgetMs`（10 分钟）
保留，仍只决定临时错误是否再做组级重试。

**状态**：已接受（2026-12-01）
**关联**：[ADR-0051](0051-llm-retry.md)（LLM 重试）、[ADR-0077](0077-stream-replay.md)（流中断重放）、R-09（job 续跑）
**范围**：只改全仓扫描（`repo-review` / `repo-spike`）的运行时重试参数与组重试条件；MR 路径不变。

## Context

全仓组多，早期为了控制最坏耗时，把组内 runtime 压成 `reviewTurnAttempts: 1`、
`streamAttempts: 1`：单次模型请求失败 → 整个组中止 → 外层整组重试一次
（`groupAttempts=2`）。带来的问题：

- 一次网络抖动就丢掉整组已完成的阶段与 token；
- 流已开始后断开（ADR-0077 能重放）也被关掉；
- `isTransientError` 只按错误文本匹配，pi-ai 给空 `errorMessage` 时会被当成永久错误，不重试。

## Decision

1. **请求级重试**：全仓 runtime 恢复为 `reviewTurnAttempts: 4`（首次 + 3 次重试），
   单请求超时保持 90s；
2. **流重放**：`streamAttempts: 4`，重放总预算 `streamReplayBudgetMs: 180_000`；
3. **组级重试**：`limits.repoScan.groupAttempts` 缺省 2 → **3**，仍只对临时错误重试；
4. **组墙钟预算**：新增 `limits.repoScan.groupTimeBudgetMs`（缺省 600,000 = 10 分钟，
   0 = 不限）与 CLI 覆盖 `--group-time-budget <minutes>`。从该组第一次尝试起算，
   超预算后不再做组级重试，直接记 failed，避免坏组拖垮整轮；优先级
   **CLI > 配置 > 内置缺省**（与 R-12 一致）；
5. **临时错误分类**：空错误信息按临时失败处理；补 `ECONNREFUSED / EPIPE / ENOTFOUND /
   overloaded / rate limit / premature close / empty response / 检视回合失败`；
   上下文超限、鉴权、4xx、配置、schema 错误仍不重试。

## Consequences

- 常见网关抖动在**请求内**消化，不再触发「整组从头再来」；
- 单组最坏耗时由墙钟预算封顶：请求级 4×90s 仍在预算内，超时后退化为组失败；
- 组重试次数增加，但只在请求级重试耗尽后才发生，且有预算兜底；
- MR 路径不受影响（仍为 `reviewTurnAttempts: 3` / `streamAttempts: 3`）。

## Validation

- `packages/review-pi` 全量测试：**131 files / 1,451 passed / 1 skipped**；
- 新增/更新测试：
  - runtime 断言 `reviewTurnAttempts=4`、`streamAttempts=4`、重放预算 180s、单请求 90s；
  - 组内一次 500 被请求级重试消化，组 `attempts=1` 且状态 done；
  - 组墙钟预算耗尽时，临时错误不再触发组重试（`attempts=1`、failed）；
  - `isTransientError`：空消息、`检视回合失败`、ECONNREFUSED/premature close 为临时；
    401、配置、上下文超限为永久。
