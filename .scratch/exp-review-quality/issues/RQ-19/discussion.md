# RQ-19 讨论

## 2026-12-29 · 初始立项（上下文成本与软收敛）

- 来源：RQ-18 工具设计分析归档；依据 `research/20261229-aacr-context-sessions-ocr-compression.md`。
- 现象：工具结果占 r2 主会话字符 56.5%，上下文随轮次单调膨胀（max/first p90 10.66×、max 23.99×）；r1 出现 240k 离群任务（119 次工具调用）。
- 现状：无压缩/摘要、无软检查点；`limits.retrieval` 三个护栏缺省全 0；硬预算耗尽后直接报 `TOOL_BUDGET_EXHAUSTED`（每轮约 6 任务）。
- 待办：见 ticket.md（Evidence checkpoint / 工具轮次软收敛、retrieval 软护栏、三区压缩离群保护）。

## 2026-12-29 · r3 验证补记

- AACR r3（修复1 后，benchmark 显式 `contextWindow:null`）出现离群任务 `valkey-io__valkey@8b2137d`：max 上下文 229,305、93 请求 / 154 工具调用（r2 同任务 124,275 / 60 请求 / 74 调用）；r3 ≥200k 请求 9 条、≥120k 48 条（r2 0 / 4）。p50/p90 仍改善（13,587/40,127 vs 14,000/43,118）。
- 含义：工具输出边界修复未解决轮次失控；生产 200k 默认下该任务会触发本地 fail fast/clamp，RQ-19 的软收敛/离群保护优先级上升。

## 2026-12-29 · 软检查点实现与 target10/139 验证

- 实现（`fd43eca`）：新增 `limits.retrieval.softMaxReadsPerFile`（0–100，默认 0）、`softCheckpointSearchCalls`（0–1000，默认 0）、`softCheckpointToolCalls`（0–1000，默认 0）、`softCheckpointMaxPerPhase`（1–10，默认 1）；达到阈值时通过 `agent.steer()` 注入证据检查点提示；`get_file` 重读按精确路径只提示一次并跨阶段保留，搜索/工具调用计数按阶段重置，二者同时达到时搜索提示优先。默认全部关闭（0/0/0/1，阈值 0 不触发），保持既有回放与产品 wire 不变。
- 实验配置 `softMaxReadsPerFile=4` / `softCheckpointSearchCalls=8` / `softCheckpointToolCalls=24` / `softCheckpointMaxPerPhase=1`：target10 R5 24.5/28.7/26.4（98 条/24 命中/27 GT，20.19M token，工具 959，not-reached 95/420）；叠加 `fileCoverage=enforce` 后 R6 25.0/25.5/25.2（84/21/24，16.51M，848，100/420）、同配置 R6-r2 30.2/30.9/30.5（86/26/29，15.79M，845，98/420）、方向 2 promptfix 25.5/33.0/28.8（106/27/31，18.32M，962，101/420）。同配置两轮 B 差 5.3pp，需注意单轮波动。
- 完整 139 拼接（promptfix 配置，含软检查点 4/8/24/1 + `fileCoverage=enforce`）：未过滤 31.3/36.0/33.5（855 条/268 命中/290 GT），token 87.96M，工具调用 5257；相对 R4 工具窗口轮 32.1/38.6/35.1（106.86M，6373 工具）token −17.7%、工具 −17.5%、B −1.6；质量没有稳定增益。
- 结论：软检查点对成本/工具轮次收敛方向有效，但尚未做上下文尾部分布复算、多轮复测与压缩兜底；产品默认仍关闭，状态改 DOING。详细数字、覆盖统计与生产默认离线过滤见 RQ-10 2026-12-29 段及归档 `bench/reviewAgent-bench/results/2026-12-29-aacr-v21-file-coverage-promptfix/`。

## 2026-12-30 · 官方 flash 全量三轮（含软检查点 4/8/24/1）

- 归档：`bench/reviewAgent-bench/results/2026-12-30-aacr-v21-official-flash-3rounds/`。生成配置 `configs/aacr-v21-official-flash-skiptest.jsonc` 含软检查点 4/8/24/1、`contextWindow=200000`、`coverage.repair.enabled=true`、`fileCoverage=off`，产品默认 confidence/selection 设置；官方 DeepSeek `deepseek-flash` 三轮全量 139（138 ok / 1 skipped / 0 failed）。
- 成本：三轮均 token 82.08M（83.57M / 82.00M / 80.68M）、tools 4992（5059 / 4977 / 4939）、均耗时 108.4s（114.1 / 109.4 / 101.8），较 12-29 promptfix 139（87.96M / 5257 / 199.9s）进一步下降；不过滤 B 34.0（逐轮 33.0→34.1→34.9），高于 promptfix 33.5。注：官方接口与历史网关模型服务端不同，且 promptfix 开启了 `fileCoverage=enforce`，非单变量对照。
- 软检查点产品默认仍为 0/0/0/1（关闭），压缩兜底与上下文尾部复算仍未做；状态保持 DOING。
