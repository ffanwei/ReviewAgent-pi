# 0149. MR 总硬截止、真取消与全仓 job 超时原因

**状态**：已接受（2026-12-09）
**关联**：[ADR-0039](0039-sharded-review-for-large-mrs.md)（分片检视）、[ADR-0077](0077-buffered-stream-replay.md)（流中断重放）、[ADR-0126](0126-repo-review-retry-budget.md)（组墙钟预算）、[ADR-0139](0139-large-mr-admission-sharding-budget.md)（MR 时间预算）、[ADR-0148](0148-stream-idle-timeout-and-repo-group-hard-deadline.md)（流 idle / 组硬时限）、[ADR-0150](0150-single-pass-deadline-race-and-skill-settle-grace.md)（单遍外层 race / Skill 有界等待）
**范围**：MR 单遍与分片的总硬截止、取消链路真正到达 Agent / one-shot；repo job 的结构化超时原因。不改 wire 字节、审计键集或正常路径的结果。

## Context

ADR-0148 已解决「200 后永不发字节」与 repo 组单组挂死，但 MR 侧仍有两个缺口：

1. **单遍没有总硬截止**：`mrHardMs` / `mrWrapUpMs` 只被分片路径的
   `runPasses` 使用；`split.enabled=false` 或小 MR 走单遍时，只有每请求
   `reviewTurnMs` 与轮次上限，没有整体 deadline。
2. **分片「中止」不是真取消**：R-31 的 `awaitWithAbort` 只 `Promise.race`
   丢弃结果，底层 pass 没有取消令牌，仍会继续请求 / 消耗 token。

repo job 侧则只有 `status:"failed"` + `error` 文本；调用方要区分「硬超时」
和普通错误只能匹配字符串。

## Decision

### 1. MR 总硬截止

- 在 `executeReview` 统一创建 deadline：`mrHardMs - mrWrapUpMs` 后
  `AbortController.abort(new MrHardDeadlineError(...))`。
- 单遍与分片共用：单遍到点以硬截止错误失败；分片到点由 `runPasses`
  停派未开始片、在飞片记 `aborted`，保留已完成片的 partial 聚合。
- repo 模式**不套用**（组级 `groupMaxMs` 才是全仓的墙）。
- 注入 `now` 的确定性测试沿用 `runPasses` 的预算时钟，不额外起真实定时器；
  生产不传 `now`，使用真实墙钟。
- 定时器 `unref`，run 结束在 `finally` 清理。

### 2. 取消链路真正到达执行层

`ReviewRunInput.abortSignal` 继续透传到 `ReviewRunContext` / `ReviewPassInput`
/ `AgentReviewLoopInputs` / `SkillPassOptions`；MR deadline 的 signal 即通过
该链路传入：

- 主 / Skill Agent：`agent.abort()`，在飞流式请求由 provider 取消；
- `runPasses`：若在飞分片因取消而抛错，按 `aborted` 跳过，不升级为整次失败；
- 取消错误带原始原因（`review run aborted: <reason>`），便于定位 deadline /
  group timeout。

### 3. one-shot 取消

- `OneShotLlmInput.signal`：与单次 `timeoutMs` 合并（`AbortSignal.any`）；
- 外部 signal 已取消或触发后，本次调用直接返回 `request aborted`，**不重试、
  不降级**；
- `StructuredLlm.signal` 透传，候选修复 / tips 修复 / 补漏 / 阶段回复修复
  从 run 层拿到同一个取消信号；
- 这样组硬时限或 MR deadline 到点后，不再留下最长 `oneShotMs` 的后台调用。

### 4. repo job 结构化超时原因

- `RepoJobGroup` 与 `RepoSpikeGroupOutcome` 新增可选
  `failureReason: "timeout"`；
- 组硬时限 `GroupTimeoutError` 落 `status:"failed"` 时同时写该字段；
- 结果文件 `repo-review-result.json` 的 `groups[]` 同样携带；
- 重试 / 续跑重新派发时清空，避免旧原因污染新 attempt；
- 普通失败仍只有 `error`，不强行编造枚举。

## Consequences

- MR 单遍和分片都有一个与生产 2 小时对齐的墙；到点不再留下在飞请求；
- 分片的「aborted」现在既丢结果，也停请求；已完成片仍保留 partial 语义；
- one-shot 不再成为取消后的资源尾巴；
- job 调用方可直接用 `failureReason:"timeout"` 识别硬超时，不需要解析中文错误；
- 正常路径的请求字节、审计键集、退出码不变；新增字段只在失败组出现。

## Verification

- `run/review-admission.test.ts`：单遍 `mrHardMs=200 / mrWrapUpMs=100` → 硬截止
  错误，底层 fetch 收到 abort；
- `run/pass-runner.test.ts`：外部 signal 取消在飞分片 → `aborted` 跳过，不抛整次失败；
- `provider/one-shot-llm.test.ts`：外部 signal 取消 → 一次请求后失败，不重试；
- `repo-spike/run.test.ts`：组硬超时 → job / 结果文件均带
  `failureReason:"timeout"`，底层 fetch abort；
- 全量：143 files / **1635 passed / 1 skipped**；`typecheck` + `build` 通过；
  `test:replay` **6/6 PASS**。
