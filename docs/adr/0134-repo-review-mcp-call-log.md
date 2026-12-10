# 0134. 全仓检视补写 mcp.json

**状态**：已接受（2026-12-07）
**关联**：[ADR-0117](0117-full-repo-mcp-reporting.md)（全仓 MCP 四工具）、[ADR-0045](0045-mcp-business-task-tools.md)（PR 的 `mcp.json` 留痕）、[ADR-0081](0081-delivery-module.md)（PR 收尾 finalize）
**范围**：只给 `repo-review` 增加业务调用留痕文件；MCP 调用顺序、重试、沉降、退出码与结果产物不变。

## Context

PR 检视的四个业务调用会落到 `<tasks 根>/<taskId>/runs/mcp.json`
（tool / 时间 / 输入 / 输出 / 成败），事后可以直接核对「平台到底收到了什么」。
全仓检视在 ADR-0117 的 v1 中明确**不写**这个文件，只在
`<out>/runs/review-pi.log` 留下部分 stderr 摘要——按文件上千条
`fullRepoReportReviewResult` 的入参与回包无法复盘，排障成本高。

## Decision

1. `repo-review` 使用与 PR 相同的 `McpCallLog` / `writeMcpCallLog`
   （schema version 1：`{ version, taskId, calls[] }`）。
2. `createMcpReporter` 传入 `onTaskCall`，收集四个全仓工具：
   `fullRepoStartTask` / `fullRepoReportReviewResult` /
   `fullRepoFilerCurrentTips` / `fullRepoEndTask`——**按文件的上报也全量记录**，
   不做采样或只记汇总。
3. 写入时机：`lifecycle.finish()`（终态 `fullRepoEndTask`）之后、
   `reporter.close()` 之前；目录 = `<out>/runs/`（与 `review-pi.log` 同目录）。
4. 写盘失败只落一行 stderr，不改退出码；只在 `mcp.report.task` 开启且
   确实发生过业务调用时写（MCP 关闭 / dry-run / 零调用不产文件）。
5. 并发安全：`McpCallLog.record` 只做同步 push；组并发完成时同一进程内累积，
   收尾一次性原子写。

## Consequences

- **正**：全仓与 PR 的 MCP 留痕形态一致；按文件意见的原始入参 / 回包 / 耗时
  可逐条复盘；失败调用可按 `output.ok === false` 直接筛选。
- **负 / 风险**：全仓按文件上报，1600 文件仓库的 `mcp.json` 可能达到
  MB 级（每文件一条完整 input/output）。这是「全量记录」的显式选择；
  若后续需要控制体积，再加采样 / 汇总开关，而不是改变现有形态。
- **中性**：不改变 `job.json`、`repo-review-result.json`、`review-pi.log`
  的内容与写入时机。

## 验收标准

1. **进程测试**：`repo-review` + MCP 开启 → `<out>/runs/mcp.json` 存在，
   `taskId` 正确，`calls[].tool` 与四个全仓工具顺序一致，按文件上报的 input
   含 `filePath` / `reviewTips`，成功调用的 `output.response` 保留。
2. **边界**：MCP 关闭 / `mcp.report.task=false` / dry-run 不产 `mcp.json`。
3. **旁路**：写盘失败只落 stderr 一行，exit 0 不变。

## 实施记录（2026-12-07）

| 文件 | 内容 |
|---|---|
| `src/cli/repo-spike-command.ts` | `McpCallLog` + `onTaskCall`；`finish()` 后写 `<out>/runs/mcp.json` |
| `src/cli/mcp-call-log.ts` | 模块注释覆盖全仓四工具 |
| 测试 | 既有 `repo-review MCP` 进程用例补 `mcp.json` 断言 |
