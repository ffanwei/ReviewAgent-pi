# RQ-24 讨论

## 2026-12-29 · 初始立项（cacheBreak 跨会话误报）

- 来源：RQ-18 工具设计分析归档；r2 audit/session 分析见 `research/20261229-aacr-context-sessions-ocr-compression.md`。
- 现象：r2 顶层 audit 89 任务、shard audit 133 条 `CONTEXT_REORDERED`，均为 main 会话→独立 Phase 6 验证会话的跨会话比较误报；真实缓存命中率 90.63%。
- 待办：见 ticket.md（按会话/phase 分组比较、保留同会话真实检测、补测试）。
