# 0129. 仓检视历史意见按批次上报 currentTips

**状态**：已接受（2026-12-01）
**关联**：[ADR-0122](0122-history-tips-invalidation.md)（本 ADR 修订其「单次全量上报」）、[ADR-0117](0117-full-repo-mcp-reporting.md)（repo 四工具）、[ADR-0053](0053-task-tool-settle.md)（沉降）
**范围**：只影响 `repo-review` 的 `fullRepoFilerCurrentTips` 调用时机；MR / PR 路径不变。

## Context

ADR-0122 把历史意见失效清单定为「收尾 drain → 合并 → 单次 currentTips →
endTask」，原因是当时服务端契约把调用位置钉死在「全部组上报之后」，且
实现上 LLM 语义裁决是异步队列，收尾统一 drain 最简单。

平台随后确认：`fullRepoFilerCurrentTips` 允许同一个 `taskId` 在一次任务内
**多次调用**，服务端按 `tipsId` 累积（重复/乱序可容忍）。希望缩短反馈延迟：
一批检视完成、失效结论出来后就上报，而不是等全部批次跑完。

## Decision

1. **批次句柄**：`HistoryInvalidationRunner.enqueueBatch` 返回
   `{ done, markReported }`；`done` 等**本批** LLM 裁决跑完后返回本批
   **新增**失效条目（`decidedThisRun`，不含续跑缓存）。
2. **按批上报**：`onGroupReviewed` 上报完本批检视结果后，把句柄挂到一条
   **串行链**上；链上 `await done` → 若本批有失效，调用
   `fullRepoFilerCurrentTips({ invalidatedTips })`；成功后
   `markReported(tips)`。串行链保证 MCP 调用不并发，但不阻塞 worker 取下一组。
3. **收尾补发**：`finalize()` 只返回**尚未成功上报**的失效条目——
   end-sweep（文件已删除 / 续跑补判）、续跑缓存、以及批次上报失败的条目；
   成功上报过的批次不重复。
4. **lifecycle 允许多次调用**：`reportCurrentTips` 每次调用都真正发送；
   只有第一次调用承担「最后一批上报 → currentTips」的 5s 沉降，后续不再等。
   `finish()` 仅在**从未调用过**时补发一次（保持零失效 run 的旧顺序），
   然后沉降 → `endTask`。
5. **失败语义不变**：单批失败只打一行 stderr，不 markReported，留给收尾补发；
   收尾补发再失败也只留痕，`endTask` 与退出码不受影响。

## Consequences

- 正：失效结果一批一报，平台侧延迟从「整轮结束」降到「该批裁决完成」；
  worker 不被 LLM 裁决阻塞；失败批次有收尾兜底。
- 负：`currentTips` 调用次数从 1 次变为「有失效的批次数 + 收尾补发」；
  服务端必须按 `tipsId` 累积/去重；串行链在极端多批场景会拉长收尾等待
  （`finalize` 前会 `await` 整条链）。
- 零失效 run 保持一次空数组 `currentTips`（`finish()` 补发），调用顺序不变。

## Validation

- `history-invalidation.test.ts`：批次 `done` 只返回本批新增；`markReported`
  后 `finalize` 不重复补发；
- `full-repo-lifecycle.test.ts`：多次调用都发送、首段沉降只付一次、
  `finish()` 不重复；
- `bin.process.test.ts` R-21 端到端：`currentTips` 两次——批次上报「重复」，
  收尾补发「文件已删除」；
- `packages/review-pi` 全量测试通过。
