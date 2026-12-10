# 0148. 流级空闲超时与全仓组硬时限

**状态**：已接受（2026-12-09）
**关联**：[ADR-0051](0051-llm-call-retry-and-timeout.md)（请求建立超时）、[ADR-0076](0076-request-timeline-for-model-calls.md)（请求时间线：空闲 / 总时长的观测依据）、[ADR-0077](0077-buffered-stream-replay.md)（流中断重放）、[ADR-0126](0126-repo-review-retry-budget.md)（组墙钟预算）、[ADR-0139](0139-large-mr-admission-sharding-budget.md)（MR 时间预算）
**范围**：Agent 内会话（主检视 + 流程 / 规则 Skill）的流读取；全仓检视（`repo-review` / `repo-spike`）的组调度。不改 wire 字节、审计 / `run.json` 键集、退出码语义；MR 的单遍 / 分片路径行为不变。

## Context

2026-12 的线上全仓任务出现「job 永久 running」：若干组的
`runs/request-timeline.jsonl` 只有 `kind:"attempt"`（HTTP 200 响应头已到），
没有对应的 `kind:"request"` 完成行、没有 `firstDeltaAt`，也没有
`session/run.json` / audit 落盘。即网关返回 200 后 SSE body 一个字节都不发，
也不结束。

现有超时都覆盖不到这种形态：

- `limits.timeouts.reviewTurnMs` 与 OpenAI SDK 的 `timeout` 只包到**响应头到达**；
  `fetch` resolve 后 SDK 就清掉计时器，SSE body 永久静默也不会报错；
- `skillPassMs` 只给 Skill 会话一个总时长硬上限，主会话没有等价的「存活但静默」检测；
- `limits.repoScan.groupTimeBudgetMs`（ADR-0126）只在捕获到错误后决定「还重不重试」，
  不是 watchdog；`mrHardMs` 的 `Promise.race`（ADR-0139）也只在 MR 分片路径生效；
- 组调度器的 job 收敛条件是「全部组 finished」，一条永久挂起的流会让该组永远
  `running`，job 永远不能收尾。

## Decision

### 1. 流级空闲超时 `limits.timeouts.reviewTurnIdleMs`

- 新配置键，缺省 **180,000 ms**（3 分钟），范围 `0 … 3,600,000`；`0` = 关闭。
- 实现在 `reviewStreamFn` 的 `fetch` 包装层（`withIdleTimeout`）：
  - 响应头到达后开始计时；**每读到一个 body chunk 重置**；
  - 连续 `reviewTurnIdleMs` 没有新字节 → abort 底层请求，并让 body 读取以
    `stream idle timeout after Nms` 错误结束；
  - 计时器在 `reader.read()` 挂起期间保持武装——不能用「读之前清、读到再装」，
    否则静默流永远不触发；
  - 外部 `AbortSignal`（Agent 取消）原样转发到同一个 controller。
- 错误进入既有 `observeResponseBody` 的 `bodyError`，因此仍走 ADR-0077 的
  **缓冲重放**（受 `streamAttempts` / `streamReplayBudgetMs` 约束）；重放耗尽后
  以 provider `error` 收尾，绝不静默成成功。
- 覆盖主检视与流程 / 规则 Skill 会话（两者共用 `reviewStreamFn`）；核外一次性
  调用（片级报文 / 总结 / smoke / 裁决）已有自己的 `oneShotMs` / `probe*Ms`，不变。

### 2. 全仓组硬时限 `limits.repoScan.groupMaxMs`

- 新配置键，缺省 **2,400,000 ms**（40 分钟），范围 `0 … 86,400,000`；`0` = 不限。
- 从该组**第一次尝试开始累计**（组级重试共享同一个 40 分钟预算；不是每次尝试
  重新计时）；到点：
  1. 先 abort 该组的 `AbortController`，主 / Skill Agent 会话调 `agent.abort()`，
     在飞流式请求真正停下；
  2. 再以 `GroupTimeoutError("group timed out after Nms")` reject；
  3. 该组**不做组级重试**，直接记 `status:"failed"`、写 `error` 与 `finishedAt`；
  4. 其他组照常调度；job 收敛为 `partial`，退出码沿用「有失败组 = 2」。
- `job.json` 的组条目就是可见性载体：失败组有 `error` 与 `finishedAt`，不会
  再出现 `runId=null / finishedAt=null / error=null` 的永久 running 形态。
- 该时限与 ADR-0126 的 `groupTimeBudgetMs`（10 分钟，只控制「是否再重试」）
  并存：前者是单次尝试的硬墙，后者是组级重试预算。

### 3. 取消链路（内部 API，不进契约）

- `ReviewRunInput.abortSignal` → `ReviewRunContext.abortSignal` →
  `ReviewPassInput.abortSignal` → `AgentReviewLoopInputs.abortSignal` →
  `SkillPassOptions.abortSignal`。
- 主会话在 `agent.prompt()` 期间绑定 signal；Skill 会话在整段会话期间绑定，
  函数返回时解绑。取消后回合以 `review run aborted` 失败，由组级 catch 收口。
- 字段全部可选；CLI / MR / 测试不传 = 行为不变（零 wire 漂移）。

## Consequences

- 「200 + 永不发字节」从永久挂起变成最多 `reviewTurnIdleMs` 后报错并进入重放；
- 全仓最坏耗时从「组无限挂起」收敛到 `groupMaxMs`；job 一定能收敛并留下失败组证据；
- 40 分钟是**单组累计**的上限（含重试），不是整个 job 的上限；并发组仍按 worker 池推进；
- 空闲超时对**慢但持续输出**的流无影响（每 chunk 重置），只在真空档触发；
- 回放 trace 的请求时序在静默流场景变短，但正常流逐字节不变；不需要重录常规场景。

## Verification

- `provider/pi-client.test.ts`：200 后 body 静默 → 25ms idle 超时，`stream.result()`
  以 `error` 收尾且 `errorMessage` 含 `stream idle timeout`；
- `provider/review-turn-policy.test.ts`：`reviewTurnIdleMs` 从 runtime 映射到
  `reviewStreamFn`；
- `repo-spike/run.test.ts`：`groupMaxMs=400`，第一组请求永不返回、第二组正常；
  断言 exit 2、job `partial`、一组 `failed` 且 error 含 `group timed out`、
  另一组 `done`，以及底层 fetch 收到 abort（`signal.aborted === true`）；
- `shared/config.test.ts` / `cli/config.process.test.ts`：新键缺省值、范围校验、
  digest、`config init/show`；
- `run/review-run.test.ts`、`loop/agent-review-loop.test.ts`、
  `knowledge/skill-pass.test.ts`、`run/pass-runner.test.ts`：可选 signal 不改变
  既有路径。
