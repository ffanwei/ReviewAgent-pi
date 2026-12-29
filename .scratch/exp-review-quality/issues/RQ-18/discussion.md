# RQ-18 讨论

## 2026-12-29 · 初始立项（上下文 session 分析 → 修复1）

- 用户要求：先更新 todo，然后修复 1（工具输出长行/检索窗口），然后在 AACR 跑一轮看效果。
- 依据：`research/20261229-aacr-context-sessions-ocr-compression.md`；OCR v1.15.3 `internal/tool/file_read.go`（单行 ≤2048 bytes / 结果 ≤256KB）与 `code_search.go`（长行围绕首个匹配 512-byte 窗口）；本仓现有 `tools/result-budget.ts` 8k 字符总预算、`tools/get-file.ts`、`tools/search-code.ts`。
- 计划：
  - `get_file` 增加单行字符上限（UTF-8/代理对安全截断 + 显式省略标记），再套原有 8k 结果预算；
  - `search_code` 从 ripgrep `submatches[0].start` 取命中的字节偏移并换算字符位置，长行展示首个命中附近窗口而非前 200 字符；
  - 补单测、typecheck、全量测试、build/replay；
  - 用 neutral + repair 开的 AACR v2.1 配置跑 139 PR 生成 + deepseek-v4-pro 单轮判分，对照 2026-12-29 r2（B 35.11，867 findings，108.58M token）。

## 2026-12-29 · 工具设计遗留问题归档

- 用户要求：把当前工具设计仍存在的问题归档，作为接下来具体分析和解决的任务。
- 补充证据（r2；注意主会话/分片 message 日志与全量 tool.call 统计口径不同）：
  - 全量 r2：6,665 次工具调用 / 16.19M 结果字符；`get_file` 3,601 次 / 11.78M 字符（72.8%），`search_code` 2,042 次 / 2.86M；≥7,900 字符结果 463 条（6.9%），`get_file` 352 条。
  - 主会话/分片 message 日志（4,963 次可见调用）：`get_file` 2,538 次仅覆盖 1,144 个唯一路径，520 个路径被读 >1 次（多出 1,394 次），117/138 任务同路径重复读；同 session 完全相同参数重复 45 次；`get_file` 可见结果截断 258/2,359（10.9%）；`search_code` 1,477 条结果中空结果 90（6.1%）、截断 30；`get_diff`/`find_references`/`get_call_chain` 截断分别 5/21/21。
  - 过程/验证：r2 上下文 max/first 比 p50 5.85× / p90 10.66× / max 23.99×；r1 timescale 240k/119 工具调用；`limits.retrieval` 三护栏缺省 0；Phase 6 VerificationPack 截断 26/138、验证工具预算耗尽 84/138 任务（135/147 shard audit），23/26 重合；cacheBreak `CONTEXT_REORDERED` 89 任务/133 shard audit 为跨会话误报，实际缓存命中 90.63%。
  - 符号/调用链工具仅支持 Java、TS/JS、Python、Go、C/C++，C#/Rust/PHP 等明确回退 `search_code`。
- 归档拆分（均 TODO，细节见各 ticket/discussion）：
  - RQ-19（上下文）工具轮次软收敛、Evidence checkpoint 与压缩兜底；
  - RQ-20（工具）`get_file` 重复读取与导航粒度；
  - RQ-21（工具）`search_code` 上下文片段、分页与空结果反馈；
  - RQ-22（工具）符号/调用链语言覆盖（Rust/C#/PHP 等）；
  - RQ-23（阶段六）VerificationPack 与验证工具预算失衡；
  - RQ-24（观测）cacheBreak 跨会话误报修复。
