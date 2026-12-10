# 0150. 单遍硬截止外层 race 与 Skill abort 有界等待

**状态**：已接受（2026-12-09）
**关联**：[ADR-0148](0148-stream-idle-timeout-and-repo-group-hard-deadline.md)（流 idle / 组硬时限）、[ADR-0149](0149-mr-hard-deadline-true-cancel-and-job-timeout-reason.md)（MR 总硬截止 / 真取消）
**范围**：MR 单遍超时的强制收口；Skill 会话 abort 后等待落定的上界。不改正常请求字节、审计键集或退出码语义。

## Context

ADR-0149 把 MR 总硬截止与取消信号传到了 Agent / one-shot，但还有两个等待点只靠
「abort 后底层会很快落定」这一假设：

1. **MR 单遍没有外层 race**：分片有 `awaitWithAbort`，repo 组有
   `withGroupTimeout`，单遍是直接 `await runPasses`。deadline 到点只
   `agent.abort()`；若 provider / 内核不响应 abort，run 仍会挂住。
2. **Skill 会话超时后无界等待**：`runWithTimeout` 在 `skillPassMs` 到点后
   `agent.abort()` 然后 `await running`；同样假设 abort 必然让 prompt 落定。

## Decision

### 1. MR 单遍外层 race

- `RunDeadline` 增加 `hardDeadlineAt` / `budgetMs`；只有真实 MR deadline 才有。
- 单遍执行改为 `executeSinglePassWithDeadline`：
  - deadline 到点后最多再等 `deadlineAbortGraceMs`（缺省 **5,000 ms**）；
  - 宽限内底层落定：正常返回或原样抛错；
  - 宽限耗尽：以 `MrHardDeadlineError` 失败返回；
  - deadline 之后才返回的“成功”也算失败（硬截止已生效）。
- 底层 promise 的 rejection 在 race 中显式转成结果，race 胜出后不会产生
  unhandled rejection。
- **只对真实 MR deadline 生效**；repo 组已有 `withGroupTimeout`，不重复套一层。
- `deadlineAbortGraceMs` 是测试 / 嵌入形状，CLI 不传；不新增用户配置键。

### 2. Skill abort 有界等待

- 新增 `settleWithinGrace(promise, graceMs)`：最多等指定毫秒，原 promise 的
  rejection 被吞掉。
- `runWithTimeout` 在 `skillPassMs` 到点后：
  - `agent.abort()`；
  - 最多等 `ABORT_SETTLE_GRACE_MS = 5,000 ms`；
  - 仍未落定就返回 `"timeout"`，由既有 failure 记录收口。
- 实际会话上限变为 `skillPassMs + 5s`；正常 abort 路径不增加等待。

### 3. 进程层兜底不变

CLI 的 `exitGracefully` 仍有 8 秒强退兜底。外层 race / 有界等待只保证
**检视结果收敛**；若底层连接连 abort 都不响应，最后由强退兜底处理。
直接调用库的宿主没有该兜底，需要自行管理进程生命周期。

## Consequences

- provider 不响应 abort 的最坏额外等待：单遍 5 秒、Skill 5 秒；
- race 返回后底层仍可能在后台收尾（已挂 catch），正常 abort 下很快结束；
- 病态情况下可能出现“run 已失败、底层稍后写了部分产物”的窗口，CLI 强退会
  截断；这是用 5 秒宽限换确定收敛的取舍；
- 正常完成、正常失败、回放 lane 的请求字节与产物不变。

## Verification

- `run/review-admission.test.ts`：单遍 deadline + 底层忽略 abort → 宽限后以
  `MR hard deadline exceeded` 失败；
- `knowledge/skill-pass.test.ts`：`settleWithinGrace` 对永不 settle 的 promise
  在宽限后返回，且 rejection 不泄漏；
- 全量：143 files / **1637 passed / 1 skipped**；`typecheck` + `build` 通过；
  `test:replay` **6/6 PASS**。
