# 0132. 跳过检视的终态上报改用 mrReviewSkip

**状态**：已接受（2026-12-04）
**关联**：[ADR-0075](0075-diff-too-large-skip-with-report.md)（diff 超界跳过仍上报）、[ADR-0119](0119-report-every-file-when-skipped.md)（跳过也逐文件空 tips）、[ADR-0045](0045-mcp-business-task-tools.md)（MCP 业务 tool 生命周期）、[ADR-0081](0081-delivery-module.md)（交付 module）、[ADR-0086](0086-task-lifecycle-facade.md)（生命周期 facade）
**范围**：只改两条跳过路径的**终态调用**；`startTask`、逐文件 `mrReviewResult`、`saveReviewSummary`、固定沉降、stdout、退出码全部不变。

## Context

平台此前只能从 `saveReviewSummary` 的文案（「Diff 超大，跳过检视。」/「无可检视文件，跳过检视。」）推断这次任务是被跳过，而不是正常结束——两条跳过路径的终态调用都是 `endTask`，与正常检视没有区别。

业务新增跳过专用 tool `mrReviewSkip`：

```json
{
  "name": "mrReviewSkip",
  "inputSchema": {
    "type": "object",
    "properties": { "taskId": { "type": "string" } },
    "required": ["taskId"]
  }
}
```

参数只有 `taskId`；`taskId` 与 `startTask` 同值（一次 `--taskId` = 一次任务的既有口径）。

## Decision

1. **业务 tool 面新增 `mrReviewSkip`**：名字来自服务端契约，硬编码进
   `MCP_TASK_TOOL_NAMES`、不开配置面；走与其它业务 tool 相同的传输、重试
   与 `onTaskCall` 留痕（`mcp.json` / lifecycle trace 自动包含）。
2. **两条跳过路径的终态统一改为 `mrReviewSkip`**：`diff-too-large` 与
   `no-reviewable-files` 在 `saveReviewSummary` 之后发 `mrReviewSkip`，
   **不再发 `endTask`**。正常检视（非跳过）仍走 `endTask`。
3. **位置与时序不变**：`endTask` 原本由 `main` 的 `finally` →
   `finalizeDelivery` → `TaskLifecycle.finish()` 发出；现在 facade 增加
   `markSkipped()` 状态位，`main` 在跳过分支标记，`finish()` 按状态位选择
   终态 tool。`saveReviewSummary` 之后的第二段固定沉降保留（ADR-0053）。
4. **失败语义不变**：`startTask` 失败时仍零业务调用；`mrReviewSkip` 失败
   只落一行 stderr，不改退出码；`finish()` 仍幂等。
5. **全仓检视不涉及**：`fullRepo*` 四工具没有 diff 体积门跳过路径，本次不改。

## Consequences

- **正**：平台可确定性识别「跳过检视」，不再依赖总结文案；跳过与正常结束
  在调用序列上可区分。
- **负 / 风险**：`mcp.json` / lifecycle trace 的终态 tool 名变成
  `mrReviewSkip`；把「出现 `endTask`」当作任务结束信号的消费方需同时识别
  这两个 tool。
- **中性**：业务调用次数不变（`endTask` 一一替换为 `mrReviewSkip`）；跳过
  路径仍是串行 await。

## 验收标准

1. **单测（facade）**：`markSkipped()` 后 `finish()` 发 `mrReviewSkip`、
   不发 `endTask`；`startTask` 失败零调用；幂等；第二段沉降与日志边界文案
   正确。
2. **单测（reporter）**：`mrReviewSkip` 以平铺 `{ taskId }` 直发。
3. **进程测试**：`diff-too-large` 与 `no-reviewable-files` 两条路径的业务
   调用序列均为 `startTask → mrReviewResult × N → saveReviewSummary →
   mrReviewSkip`，无 `endTask`，exit 0。

## 实施记录（2026-12-04）

| 文件 | 内容 |
|---|---|
| `src/mcp/task-tools.ts` | `MCP_TASK_TOOL_NAMES` 增加 `mrReviewSkip` |
| `src/mcp/report.ts` | `McpReporter.task` 增加 `mrReviewSkip`（复用 `callTaskTool`） |
| `src/mcp/task-lifecycle.ts` | `TaskTransport` / `TaskLifecycle` 增加跳过能力；`finish()` 按状态位选终态 tool |
| `src/cli/main.ts` | 跳过分支调用 `taskLifecycle.markSkipped()` |
| 测试 | facade / reporter 单测 + 两条跳过路径的进程测试 |
