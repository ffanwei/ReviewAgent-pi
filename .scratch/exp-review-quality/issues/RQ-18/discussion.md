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

## 2026-12-29 · 修复1 / r3 AACR 实测与归档

- 用户要求：先更新 todo，然后修复 1，然后在 AACR 跑一轮看效果；随后归档并更新 todo。
- 实现：`review.get_file` 单行上限 `GET_FILE_LINE_MAX_CHARS=2048`（代理对安全 + 省略字符数标记）；`review.search_code` 从 ripgrep `submatches[0].start` 取字符偏移，长行围绕首个命中截取 200 字符窗口；全量测试 156 文件 / 1795 通过 / 1 skipped，typecheck/build/replay 6/6 通过。
- AACR r3（同 neutral full r2 配置，显式 `contextWindow:null`，139 PR / 805 GT，138 ok + 1 skipped + 0 failed，单判官 deepseek-v4-pro 单轮）：
  - P/R/B **32.1 / 38.6 / 35.1**（873 findings，命中 280，覆盖 311/805）；对照 r2 32.2 / 38.6 / 35.1（867，命中 279，覆盖 311/805）：质量持平，P −0.1 点仅因 findings +6。
  - 总 token **106.86M vs 108.58M（−1.59%）**；输入 100.51M vs 101.99M（−1.45%）、输出 6.35M vs 6.58M（−3.63%）；平均耗时 195.4s vs 186.7s。
  - 工具调用 6,373 vs 6,665（−4.38%）；工具结果字符 15.30M vs 16.19M（−5.49%）；`get_file` 3,370 次 / 11.12M vs 3,601 次 / 11.78M；`search_code` 2,016 次 / 2.70M vs 2,042 次 / 2.86M；≥7,900 字符结果 416 vs 463（−10.2%）。
  - 上下文分布：p50 13,587 vs 14,000、p90 40,127 vs 43,118 改善；但尾部离群 `valkey-io__valkey@8b2137d` max **229,305**（r2 同任务 124,275；93 请求 / 154 工具调用），r3 p99 115,373 vs 75,678、≥120k 请求 48 vs 4、≥120k 任务 3 vs 2。benchmark 配置显式 `contextWindow:null`（1M 目录）所以未截断；生产默认 200k 下该任务 9 条 ≥200k 请求会本地 fail fast/clamp，须由 RQ-19 软收敛/离群保护处理。
- 归档：`bench/reviewAgent-bench/results/2026-12-29-aacr-v21-tool-window/`（报告、summary、metrics），README 历史表已登记；代码/跟踪提交 `8bce38e`、`a394344` 已推送。
- 状态：RQ-18 本轮修复 1 + AACR 验证完成，标记 DONE；工具设计后续问题继续由 RQ-19–RQ-24 跟踪。
