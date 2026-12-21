# 0156. 统一检视会话（Unified Review Session）：一次逻辑检视一个 JSONL 文件

**状态**：已接受（2026-12-19，用户决策）
**范围**：会话留痕与产物开关。不改判分口径、审计文件、finding schema、模型请求字节。

## Context

一次检视的动作分散在多处留痕：原生 `session-*.json`（主/Skill/分片）、OpenCode 兼容
`opencode/session-*.json`、`opencode-trace/`、cwd `.review-pi-session.json`、审计
`audit/*.json`、`request-timeline.jsonl`、`mcp.json` 与 one-shot 生命周期。没有单文件
能回答“这次检视从开始到结束按时间发生了什么、数据经过哪些过滤与门控”。同时
OpenCode 兼容、trace、cwd 索引属于派生副本，默认全部落盘造成冗余。

## Decision

1. **统一文件**：一次逻辑检视调用生成 `runs/session-<aggRunId>.jsonl`（MR 单遍 =
   主 runId，分片 = `executed[0].pass.runId`，REPO = 任务级 aggRunId）。所有主会话、
   Skill、分片、REPO group/attempt 作为子会话嵌入同一个文件，不按片拆分。
2. **JSONL 逐事件一行**：首行 `meta`（`schemaVersion: 1`、`kind: "review-session"`、
   `runId`/`taskId`/`caseId`/`source`/`command`/`repo`/`model`/`config`/`startedAt` 等），
   `session` 头行 + `event` 事件行（`seq` 全局递增、`eventId`、`ts`、`kind`、payload），
   末尾 `snapshot`（最终 findings/tips/coverage/usage/files/outputs/counts）与 `run.end`。
3. **保留 pi 原生消息形状**：`message` 事件使用原生 `AgentMessage`；会话头 `info`
   为 OpenCode 风格超集；不承担 OpenCode 导入兼容。
4. **自包含与脱敏**：`llm.request` 保存完整 wireBody，`llm.response` 保存 Agent 响应
   索引或 one-shot 全文；工具入参/结果、MCP 入参/回包、过滤/门控/覆盖率事件完整
   记录；`apiKey`、`Authorization`、Cookie、Bearer 等凭据禁止落盘。
5. **ID 方案**：保留原始局部 ID，同时提供文件内全局 `eventId`/`spanId` 与
   `requestKey = <sessionId>:r<requestId>`，前端按 ID 关联数据流。
6. **并发与数据流**：运行时在阶段、分片/组并发 worker（`slot`）、LLM attempt、
   tool、Skill、one-shot、MCP 上记录事件/span；输入过滤 `filter.file` 记录全部被
   过滤文件（不受审计 paths 前 20 条截断）；审计派生的候选拦截/归一化/抑制/预算等
   以 `candidate.*`/`evidence.check`/`generic.suppress`/`tips.filter`/`severity.filter`/
   `coverage.*`/`skill.merge`/`budget.skip` 等事件写入。
7. **失败/跳过**：JSONL 追加写（`writeSync`），首次模型请求确定 runId 前内存缓冲；
   失败/中断保留已写内容并写 `run.end(status:"failed"/"aborted")`；预期跳过路径用
   run 启动时刻生成 runId 并写最小文件（`status:"skipped"`）；首个请求前的异常不造空文件。
8. **开关**：新增 `limits.sessionArtifacts`，默认全部 `false`：
   `opencodeCompat`、`opencodeTrace`、`cwdIndex`、`legacyNativeTranscripts`；
   统一 JSONL 始终生成。`run.json` 新增相对 `runs/` 的 POSIX `sessionFile` 作为入口；
   旧 `transcriptPath`/`transcriptFile` 仅在 `legacyNativeTranscripts=true` 时写。
   `review-pi export` 缺省返回统一文件，`--native` / `--opencode` 按需返回旧形态；
   `clean --only-logs` 同步覆盖 `session-*.jsonl`。

## Consequences

- 默认每次检视只多一份统一 JSONL 会话（外加审计/运行产物），旧会话副本按需开启。
- 文件自包含且可能较大（完整 wireBody/消息/工具结果）；按内部敏感资料管理。
- `DEFAULT_REVIEW_RUNTIME`（内核直调/测试）保留旧产物开关开启以维持既有测试语义，
  CLI 生产缺省通过 `reviewRuntimeOf(config)` 使用全关开关。
- 前端泳道页面直接消费 `session-<aggRunId>.jsonl` 的 `seq`/`ts`/`span`/`sessionId`。


## 补充（2026-12-21）：导出格式与单文件回放页

- `review-pi export` 缺省返回统一 JSONL（单文件一个路径）；`--jsonl` 显式要求统一 JSONL，缺失即报错，不回退旧格式。
- 新增 `--html`：把统一 JSONL 包装成单文件离线回放页 `runs/<taskId>_session.html`（内嵌 gzip+base64 原始 JSONL；页面可查看原始 JSON 行并原样导出 `<taskId>_session.jsonl`）。`--path <dir>` 改写目标目录。
- 统一 JSONL 通过 `--path` 复制时命名为 `<taskId>_session.jsonl`；旧 `--native` / `--opencode` 保留原文件名与多文件形态。
- `--jsonl` / `--html` 互斥，且与 `--native` / `--opencode` / `--trace` 互斥；旧旗标保留兼容。
- 回放模板 `packages/review-pi/assets/session-replay.html` 随包发布；数据完整性以原始 JSONL 为准，页面规范化视图不丢原始数据。
