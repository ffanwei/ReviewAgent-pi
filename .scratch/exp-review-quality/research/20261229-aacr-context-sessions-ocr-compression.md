# AACR 最新几轮 session 上下文分析与 OCR 上下文压缩技术评估（2026-12-29）

> 数据：AACR v2.1 runnable 139 PR（138 ok + 1 skipped）的 `session-*.jsonl` 与 audit。
> 分析轮次：neutral full r1（`20261228-p-prompt-neutral-full`）、r2（`20261229-p-prompt-neutral-full-r2`）、repair 关（`20261229-p-prompt-neutral-full-norepair`）。
> 口径：单请求上下文 token = `inputTokens + cacheReadTokens`；不重跑 judge。

## 1. 上下文窗口压力

| 运行 | LLM 请求 | p50 | p90 | p99 | max | ≥120k | ≥200k | finish=length |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| neutral full r1 | 5,283 | 13,983 | 40,810 | 81,217 | **240,243** | 24 | 10 | 1 |
| neutral full r2 | 5,349 | 14,000 | 43,124 | 75,934 | 128,674 | 4 | 0 | 0 |
| neutral repair 关 | 4,438 | 16,403 | 44,107 | 88,250 | 134,199 | 8 | 0 | 2 |

- 所有请求 `llm.attempt` 均 HTTP 200，无重放、无上下文溢出 400；r2 无 `MODEL_MAX_TOKENS_REACHED`（r1 1 个任务、repair 关 2 个任务有 output length 截断）。
- r2：≥60k 171 请求（3.20%，24 任务）、≥90k 27（0.50%，4 任务）、≥100k 15（0.28%，2 任务）。
- **r1 离群任务 `timescale__timescaledb@f84194c`**：Deep Reasoning 单阶段 35 请求、119 次工具调用（67 get_file + 46 search_code），上下文从 47.5k 涨到 240.2k；该任务 5.90M token（占 r1 总 106.71M 的 5.5%）。新的 200k 缺省下，其 ≥200k 的 10 个请求会触发本地 fail fast/clamp，属于真实风险。
- 无历史压缩/裁剪：`agent-review-loop.ts` 明确 `transformContext` 不设（消息前缀 append-only）。主会话 session 最大/首请求上下文比：r2 p50 5.85×、p90 10.66×、max 23.99×，随工具轮次单调增长。

## 2. 上下文构成与工具输出

r2 全部 main 请求（4,518 条）的消息字符构成：

| 角色 | 字符占比 |
|---|---:|
| tool（工具结果） | **56.53%** |
| user（初始 diff + 阶段指令） | 28.88% |
| assistant | 7.54% |
| system | 7.05% |

- 工具调用合计 6,665 次、结果 16.19M 字符；`review.get_file` 3,601 次 / 11.78M 字符（占结果字符 72.8%，调用 54.0%），`review.search_code` 2,042 次 / 2.86M（17.6%）。
- r2 单任务工具结果字符：p50 75.5k、p90 271k、max 716k；工具输出是上下文增长与缓存读取成本的主要来源。
- 接近 8k 字符结果预算（≥7900 字符）的结果 463 条（6.9%）：get_file 352/3,601（9.8%）、find_references 25/322（7.8%）、get_call_chain 21/166、get_diff 16/111、search_code 44/2,042。
- 现有保护：单工具结果字符预算 8,000（`tools/result-budget.ts`）、工具调用预算（singlePass 100 / fullShard 64）、`reviewer.contextWindow` 200k 收窄输出 + 400 降预算重试；**没有上下文压缩/裁剪**。
- 具体工具边界问题：
  - `get_file` 只按行边界套 8k 字符预算，没有单行上限；单行超过预算时会把该行整体截掉（首行无法显示，只剩 header + 截断提示）。
  - `search_code` 命中行固定取前 200 字符，不是围绕命中的窗口；命中列号靠后时可见片段不含命中文本。

## 3. Phase 6 验证与缓存观测问题

- **VerificationPack 截断**：`limits.verification.contextPackMaxChars=32000`，r2 有 26/138 任务命中 `verification.contextTruncated`（r1 25、norepair 28）；r2 明细：10 任务仅 diff 截断、9 任务 diff+phase4Facts 截断、7 任务走极端紧凑候选兜底。
- **验证工具预算耗尽**：r2 84/138 任务（r1 85、norepair 87）；按 shard audit 135/147 个（91.8%）。23/26 个 pack 截断任务同时预算耗尽；r2 全部 942 个候选仍有真实裁决（0 synthetic），但预算耗尽后按默认 KEEP 收口。
- **cacheBreaks 误报**：r2 顶层 audit 89 任务记录 `CONTEXT_REORDERED`（shard audit 133 条），全部发生在主会话→Phase 6 独立验证会话的相邻请求（前一个请求是多条历史，后一个请求仅 2 条 clean-pack 消息 + Phase 6 指令）。`loop/cache-break.ts` 把不同会话的请求当同一序列比较，属于观测误报；r2 实际输入侧缓存命中率 90.63%、cache read 占总 token 85.13%。

## 4. OCR v1.15.3 的上下文技术与本仓适配

OCR 代码：`D:/Project/open-code-review` @ `v1.15.3`（`internal/llmloop/compression.go`、`loop.go`、`internal/tool/file_read.go`、`code_search.go`）。

| OCR 技术 | 机制要点 | 本仓适配判断 |
|---|---|---|
| 工具结果字节/窗口上限 | file_read 单行 ≤2048 bytes、单结果 ≤256KB；code_search 长行只给首个匹配附近 512-byte 窗口 | **立即可用**：补 `get_file` 单行上限（UTF-8 安全截断）和 `search_code` 命中窗口；本仓 8k 字符总预算已更严，无需放宽 |
| Evidence checkpoint | 主循环累计 3 轮 code_search 后追加用户消息，要求基于现有证据收敛提交；OCR 新版本工具调用轮次 -27.6% | **高价值可实验**：本仓无轮次软检查点；r1 timescale 单阶段 119 次工具调用、r2 平均 48 次/任务。需在 AACR/CRB 上 A/B 验证 recall 不降 |
| 三区记忆压缩 | 冻结前 2 条（system+初始 user），中段由压缩任务生成结构化摘要并附加到冻结 user，保留最近完整轮次；60% 阈值异步压缩、80% 阈值同步压缩；预留摘要生成预算；重建历史必须更小且低于阈值；失败保留原历史 | **可用但当前优先级低**：r2 最大 128.7k，按 200k 的 60%/80% 仅 2 任务/4 请求触发 soft、0 触发 hard；但可防止 r1 timescale 这类 240k 离群/新任务超窗。实现需处理 `transformContext` 破坏 append-only 前缀的缓存代价与回放 trace 重录 |
| 计划关闭 / 证据分组 | planning 默认关闭、按 diff 证据文件关系分组 | 本仓无独立 planning 请求，已有确定性分片，二者不可直接迁移 |
| 压缩结果校验与回退 | summary 必须更小、重建上下文 <80%、错误时保留原消息不丢历史 | 若实现压缩，必须继承这些不变量 |
| 工具无调用重试也走上下文限制 / 排队后重查预算 | OCR 修补上下文预算漏洞 | 本仓可在以后接入压缩/预算时同步考虑；当前无压缩故无直接对应 |

## 5. 建议顺序

1. **先修工具上下文边界**（小改动、无行为风险）：`get_file` 单行上限；`search_code` 命中窗口；同步更新相关测试/回放 trace。
2. **加 Evidence checkpoint / 工具轮次软收敛**：先作为可配置项，在 Phase 4/5 达到 3 轮 search_code 或总工具轮次阈值时注入提示；AACR/CRB 验证 P/R/B 与工具调用数。
3. **评估 VerificationPack 预算**：`contextPackMaxChars` 32k 截断 18.8% 任务且与验证工具预算耗尽高度重叠；可试 48k/64k 或优先保留候选 hunk 窗口，验证验证质量与成本。
4. **三区压缩作为离群保护/可选项**：等 200k 缺省稳定后，以高水位（如 60%/80% 或按有效 prompt 预算）实现，沿用 OCR 的冻结前缀、摘要预留、重建校验、失败保留原历史；注意缓存前缀破坏与 trace 重录。
5. **修 cacheBreak 观测**：按会话/phase 分组比较，避免主会话→独立验证会话被记为 `CONTEXT_REORDERED`。
