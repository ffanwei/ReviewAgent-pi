# RQ-19（上下文）工具轮次软收敛、Evidence checkpoint 与压缩兜底

- 来源：2026-12-29 AACR 三轮 session 上下文分析（`research/20261229-aacr-context-sessions-ocr-compression.md`）及 RQ-18 讨论归档。
- 证据：
  - r2 主会话请求消息字符：tool 56.5% / user 28.9% / assistant 7.5% / system 7.1%；工具结果 16.19M 字符。
  - r2 单会话 max/first 上下文比 p50 5.85×、p90 10.66×、max 23.99×；r1 `timescale__timescaledb@f84194c` 单阶段 35 请求 / 119 次工具调用，上下文升至 240,243 token（占 r1 总 token 5.5%）。
  - 主循环无 `transformContext` 压缩、无软检查点；`limits.retrieval` 的 `maxReadsPerFile` / `maxConsecutiveEmptySearches` / `maxReadCharsPerRun` 缺省全 0；只有硬工具预算（单遍 100 / 分片 64 calls），每轮约 6 个任务触发 `TOOL_BUDGET_EXHAUSTED`。
  - OCR v1.15.3 参考：累计 3 轮 code_search 后注入 Evidence checkpoint 要求收敛（新版工具调用轮次 −27.6%）；三区记忆压缩（60% 异步 / 80% 同步，冻结前缀 + 结构化摘要 + 最近轮次，失败回退原历史）。
  - 2026-12-29 r3（修复1 后 AACR）实测：p50 13,587 / p90 40,127（较 r2 改善），但 `valkey-io__valkey@8b2137d` 达 229,305（r2 同任务 124,275；93 请求 / 154 工具调用），r3 有 9 条请求 ≥200k、48 条 ≥120k（r2 为 0 / 4）；benchmark 用显式 `contextWindow:null` 未截断，生产 200k 默认下会本地 fail fast/clamp，说明离群轮次失控仍是首要风险。
- 待分析 / 验证：
  - 先做可配置的 Evidence checkpoint / 工具轮次软收敛（阈值、触发次数、注入文案），测 P/R/B、工具调用数、token、上下文分布；
  - 评估 `retrieval` 软护栏是否应给非 0 缺省或只对离群任务启用；
  - 三区压缩是否作为 200k 上下文的高水位离群保护（注意 append-only 前缀缓存破坏、回放 trace 需重录）。
- 验收方向：不降 P/R/B 或可解释的小幅波动；工具调用数/上下文尾部分布/token 改善；离群任务不触发本地 fail fast；先实验开关默认关闭，验证后再决定转正。
- 2026-12-29 进展：软检查点在 `fd43eca` 已实现（`limits.retrieval.softMaxReadsPerFile` / `softCheckpointSearchCalls` / `softCheckpointToolCalls` / `softCheckpointMaxPerPhase`，默认 0/0/0/1，`agent.steer()` 软提示，按阶段计数、路径重读一次、搜索与工具同时达到时搜索优先），状态改 DOING；实验配置 4/8/24/1 随 RQ-10 target10/139 验证，139 拼接 token 87.96M、工具 5257，相对 R4 工具窗口 token −17.7%、工具 −17.5%，但 B −1.6、质量无稳定增益；归档 `bench/reviewAgent-bench/results/2026-12-29-aacr-v21-file-coverage-promptfix/`。剩余：压缩兜底、上下文尾部分布复算、多轮复测后再决定是否转产品默认。
