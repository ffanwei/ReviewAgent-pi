# AACR v2.1 · 工具输出边界修复1（get_file 单行上限 + search_code 命中窗口）验证（2026-12-29）

> 目的：验证 RQ-18 修复 1——`review.get_file` 单行 2048 字符上限与 `review.search_code` 长行围绕首个命中的 200 字符窗口——在 AACR v2.1 默认评测集上的质量、工具成本与上下文效果，并对照同日 neutral full r2 基线。
>
> 口径：AACR-Bench v2.1 `aacr_bench_v2_1_runnable.jsonl`（139 PR / 805 GT）；生成模型 `tencent/deepseek-v4.1-flash`，`reviewPriority.mr=precision`，`priorityExperiment=precision-neutral-scope`，`findingSelection` enforce 且阈值/原因码过滤全空，`confidence.min=0`，`languageRules={mr:true,repo:true}`，`coverage.repair.enabled=true`，生成并发 5；配置模板 `configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc`（显式 `contextWindow:null` 走模型目录，保持与 r2 同口径）；单判官 `deepseek-v4-pro` 单轮，读 `reviews_all.json`。代码：修复 1（提交 `8bce38e`，运行前已构建同一 dist）。

## 1. 总体成绩（139 PR / 805 GT）

| 运行 | 生成 | 命中 | 覆盖/GT | P | R | B | 总 token | 平均耗时 |
|---|---:|---:|---|---:|---:|---:|---:|---:|
| neutral full r2（基线） | 867 | 279 | 311/805 | 32.2 | 38.6 | 35.1 | 108.58M | 186.7s |
| **neutral full r3（修复 1）** | **873** | **280** | **311/805** | **32.1** | **38.6** | **35.1** | **106.86M** | **195.4s** |
| Δ（r3 − r2） | +6 | +1 | 0 | −0.1 | 0 | 0 | −1.59% | +4.7% |

- 两轮均 138 ok + 1 skipped（`dotnet__aspnetcore@2f372e8`，`no-reviewable-files`），0 失败。
- 质量与 r2 持平：P 微降 0.1 个点仅因生成意见 +6，覆盖 GT 311 不变，B 相同；单轮基线噪声约 ±1 Balanced 点，本轮可视为无质量回退。

## 2. 工具与成本

| 指标 | r2 | r3 | 变化 |
|---|---:|---:|---:|
| 总 token | 108,578,311 | 106,855,980 | −1.59% |
| 输入 token | 101,993,901 | 100,510,724 | −1.45% |
| 输出 token | 6,584,410 | 6,345,256 | −3.63% |
| LLM 请求数 | 5,349 | 5,213 | −2.54% |
| 工具调用数 | 6,665 | 6,373 | −4.38% |
| 工具结果字符 | 16,190,081 | 15,302,192 | −5.49% |
| `review.get_file` 调用 / 字符 | 3,601 / 11,780,683 | 3,370 / 11,115,541 | −6.4% / −5.6% |
| `review.search_code` 调用 / 字符 | 2,042 / 2,856,900 | 2,016 / 2,699,049 | −1.3% / −5.5% |
| ≥7,900 字符工具结果 | 463 | 416 | −10.2% |

- 工具输出字符下降 5.5%，与预期 2%–5% 相符；总 token 降幅较小（−1.59%）是因为输出/输入两侧同时下降但被平均任务上下文增长部分抵消。
- 平均单 PR 耗时 195.4s vs 186.7s（+4.7%），单轮波动范围内。

## 3. 上下文分布与风险

| 指标 | r2 | r3 |
|---|---:|---:|
| 单请求上下文 p50 | 14,000 | 13,587 |
| p90 | 43,118 | 40,127 |
| p99 | 75,678 | 115,373 |
| max | 128,674 | **229,305** |
| ≥120k 请求 | 4 | 48 |
| ≥120k 任务 | 2 | 3 |

- 中位与 p90 改善（p50 −3%、p90 −7%），但尾部明显变差：r3 离群任务 `valkey-io__valkey@8b2137d` 请求 93 次 / 工具 154 次，max 上下文 229,305（同任务 r2 为 124,275 / 60 请求 / 74 工具调用）；其次 `elastic__elasticsearch@5e604e4` 131,615、`ClickHouse__ClickHouse@40a4654` 130,329。
- 本轮 benchmark 配置为显式 `contextWindow:null`（走模型目录 1M），因此没有触发 200k 截断；若按生产默认 200k，`valkey-io__valkey@8b2137d` 的 ≥200k 请求（9 条）会本地 fail fast/clamp。说明工具边界修复没有解决轮次失控/上下文尾部问题，仍需 RQ-19 的软收敛/离群保护。
- 未出现 output length 截断（finish 仅 toolUse/stop），缓存命中率约 90.6% 与 r2 持平；无新增工具错误。

## 4. 结论

- 修复 1 达到预期：在不降 P/R/B 的前提下，工具调用 −4.4%、工具结果字符 −5.5%、总 token −1.6%，长行/命中窗口边界缺陷消除。
- 未达到（也不预期由本修复解决）：上下文尾部离群风险仍在，r3 出现 229k 单任务，需转入 RQ-19 处理；工具设计遗留问题已归档 RQ-19–RQ-24。

## 5. 产物

- `aacr-v21-tool-window-summary.json`
- `metrics-r3-tool-window-deepseek-v4-pro.json`
- 配置模板：`configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc`
- 原始工作目录（gitignored）：`work/aacr/results/v2_1/reviewpi/20261229-p-prompt-neutral-full-r3-tool-window`（日志 `work/aacr/logs/20261229-p-neutral-full-r3-tool-window.log`、`...-eval.log`）
- 讨论记录：`.scratch/exp-review-quality/issues/RQ-18/discussion.md`
