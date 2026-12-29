# RQ-24（观测）cacheBreak 跨会话误报修复

- 来源：2026-12-29 AACR r2 audit 分析（`research/20261229-aacr-context-sessions-ocr-compression.md`）。
- 证据：
  - r2 顶层 audit 89 个任务记录 `CONTEXT_REORDERED`，shard audit 133 条；全部发生在主会话→Phase 6 独立验证会话的相邻请求比较（前一请求为多条历史，后一请求仅 2 条 clean-pack 消息 + Phase 6 指令）。
  - `loop/cache-break.ts` 把不同会话的请求当作同一序列比较；r2 实际输入侧缓存命中率 90.63%，cacheRead 占总 token 85.13%。
- 待分析 / 验证：
  - 按 session/phase/site 分组或携带会话标识比较请求，跨会话不产生 `CONTEXT_REORDERED`；
  - 确认主会话内真实前缀破坏仍能被检出，补单测覆盖 main→Phase 6 独立会话场景；
  - 验证 audit 中 cacheBreak 记录归零且真实缓存命中率指标不变。
- 验收方向：r2/新跑 audit 不再出现跨会话 `CONTEXT_REORDERED` 误报；真实同会话 reorder 检测保留；补测试。
