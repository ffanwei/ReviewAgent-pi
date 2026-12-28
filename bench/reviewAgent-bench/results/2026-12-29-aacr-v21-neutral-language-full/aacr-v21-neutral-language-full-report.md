# AACR v2.1 全量 · neutral 范围口径 + 多语言 OCR 同步清单（2026-12-29）

> 目的：验证 2026-12-28 确定为产品缺省的 `precision-neutral-scope` + OCR 同步中文语言清单（本轮扩展到 TypeScript / Python / Go / Java，并新增 Rust）在默认评测集（v2.1 可运行 139 PR / 805 条参考意见）上的效果与稳定性；并对照 repair 开关、OCR 与 12-28 补漏轮。
>
> 口径：AACR-Bench v2.1 `aacr_bench_v2_1_runnable.jsonl`（139 PR / 805 GT）；生成模型 `tencent/deepseek-v4.1-flash`，`reviewPriority.mr=precision`，`priorityExperiment=precision-neutral-scope`，`findingSelection` 为 enforce 且阈值/原因码过滤全空，`confidence.min=0`，`languageRules={mr:true,repo:true}`，生成并发 5；单判官 `deepseek-v4-pro` 单轮，读 `reviews_all.json`。代码：`fa49d0d` + `0586a10`（多语言清单同步与 Rust 扩展）。
>
> 配置模板：`configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc`（repair 开启）、`configs/aacr-v21-precision-cpp-prompt-neutral-norepair-dsv41.jsonc`（仅 `coverage.repair.enabled=false`）。

## 1. 总体成绩（139 PR / 805 GT）

| 运行 | 生成 | 命中 | 覆盖/GT | P | R | B | 总 token | 平均耗时 |
|---|---:|---:|---|---:|---:|---:|---:|---:|
| 12-28 补漏（repair 开启，旧提示词） | 638 | 222 | 245/805 | 34.8 | 30.4 | 32.5 | 116.01M | 228.4s |
| OCR v1.14.13（同集合） | 721 | 236 | 268/805 | 32.7 | 33.3 | 33.0 | 189.79M | 218.6s |
| **neutral · 10 语言子集拼接（repair 开）** | 889 | 290 | 319/805 | 32.6 | 39.6 | **35.8** | 104.42M | 226.3s |
| **neutral · 完整单轮第 1 次（repair 开）** | 904 | 287 | 312/805 | 31.7 | 38.8 | **34.9** | 106.71M | 217.4s |
| **neutral · 完整单轮第 2 次（repair 开）** | 867 | 279 | 311/805 | 32.2 | 38.6 | **35.1** | 108.58M | 186.7s |
| neutral · 完整单轮（repair 关） | 814 | 251 | 279/805 | 30.8 | 34.7 | 32.6 | 104.25M | 179.9s |

- 完整单轮均 138 ok + 1 skipped（`dotnet__aspnetcore@2f372e8`，`no-reviewable-files`），0 失败。
- 三次 repair 开启的 neutral 聚合结果 B 为 35.8 / 34.9 / 35.1，极差 0.9；两次完整单轮仅差 0.2。所有三种结果都高于同集合 OCR（33.0）。
- 与 12-28 补漏（旧提示词 + repair 开）相比，完整单轮 B +2.4 / +2.6，召回提升约 8.2–8.4 个点，精确率下降约 2.6–3.1 个点；意见量 867–904 vs 638。

## 2. 稳定性（完整两轮逐 PR 对比）

- 139 个 PR 中，生成意见数量完全相同 **43** 个、命中数相同 **70** 个、覆盖 GT 数相同 **69** 个。
- 聚合指标稳定（B 34.9 vs 35.1；P 31.7 vs 32.2；R 38.8 vs 38.6；生成 904 vs 867；命中 287 vs 279；覆盖 312 vs 311），但单 PR 结果波动明显，单 PR 级对比不可过度解读。
- 第 2 次平均单 PR 耗时 186.7s 低于第 1 次 217.4s，token 108.58M 与 106.71M 基本一致。

## 3. repair 开关对照（neutral 配置）

| 运行 | 生成 | 命中 | 覆盖/GT | P | R | B | token |
|---|---:|---:|---|---:|---:|---:|---:|
| neutral + repair 关 | 814 | 251 | 279/805 | 30.8 | 34.7 | 32.6 | 104.25M |
| neutral + repair 开（完整第 2 次） | 867 | 279 | 311/805 | 32.2 | 38.6 | 35.1 | 108.58M |
| Δ（开 − 关） | +53 | +28 | +32 | +1.3 | +4.0 | **+2.5** | +4.2% |

repair 在 neutral 口径下仍为正收益：多 53 条意见、28 个命中、32 个 GT 覆盖，token 仅增加约 4.2%。与 12-28 补漏轮（repair 开、旧提示词）相比，neutral 关 repair 的 B 32.6 基本持平（32.5），但生成量 814 vs 638、召回更高；neutral 开 repair 才把 B 拉到 34.9–35.1。

## 4. 成本与效率

| 运行 | 总 token | 输入 token | 输出 token | 平均耗时 | token/命中 | token/覆盖 GT |
|---|---:|---:|---:|---:|---:|---:|
| neutral 完整第 1 次 | 106.71M | 100.20M | 6.51M | 217.4s | 0.372M | 0.342M |
| neutral 完整第 2 次 | 108.58M | 101.99M | 6.58M | 186.7s | 0.389M | 0.349M |
| neutral 10 语言拼接 | 104.42M | 97.80M | 6.62M | 226.3s | 0.360M | 0.327M |
| neutral repair 关 | 104.25M | 97.84M | 6.40M | 179.9s | 0.415M | 0.374M |
| 12-28 补漏（旧提示词） | 116.01M | 109.50M | 6.51M | 228.4s | 0.523M | 0.474M |
| OCR v1.14.13 | 189.79M | 183.78M | 6.01M | 218.6s | 0.804M | 0.708M |

- token 为 review-pi 生成侧调用量（输入含 cache read），不含 judge 模型调用 token；平均耗时为单 PR 生成耗时。
- neutral 相比 OCR 用约 55%–57% 的 token，平均单 PR 耗时相近，B 高 1.9–2.8；每命中 token 约为 OCR 的 46%–48%。
- neutral 相比 12-28 补漏 token 少约 6%–8%，同时 B 高 2.4–2.6。

## 5. 分语言结果（10 语言子集拼接，同配置）

| 语言 | PR | GT | 12-27 默认 P/R/B | 12-28 补漏 P/R/B | neutral P/R/B | OCR P/R/B | ΔB(neutral−补漏) | ΔB(neutral−OCR) |
|---|---:|---:|---|---|---|---|---:|---:|
| C++ | 24 | 180 | 26.4/16.7/20.4 | 26.7/21.1/23.6 | 29.3/36.1/32.3 | 28.5/30.6/29.5 | +8.7 | +2.8 |
| TypeScript | 19 | 139 | 36.0/28.8/32.0 | 35.0/27.3/30.7 | 32.8/39.6/35.9 | 34.0/42.4/37.8 | +5.2 | -1.9 |
| Rust | 5 | 22 | 30.4/40.9/34.9 | 29.2/36.4/32.4 | 28.6/50.0/36.4 | 33.3/40.9/36.7 | +4.0 | -0.4 |
| Python | 18 | 70 | 32.8/31.4/32.1 | 35.0/44.3/39.1 | 31.0/52.9/39.1 | 42.6/42.9/42.8 | 0.0 | -3.7 |
| Go | 16 | 103 | 47.7/32.0/38.3 | 44.9/39.8/42.2 | 36.8/42.7/39.5 | 46.4/35.0/39.9 | -2.7 | -0.3 |
| C | 16 | 92 | 40.3/30.4/34.7 | 31.9/30.4/31.2 | 32.7/37.0/34.7 | 29.1/30.4/29.7 | +3.5 | +4.9 |
| Java | 20 | 91 | 33.3/24.2/28.0 | 35.0/31.9/33.4 | 29.9/36.3/32.8 | 21.3/22.0/21.6 | -0.6 | +11.2 |
| JavaScript | 8 | 60 | 36.4/20.0/25.8 | 41.0/28.3/33.5 | 36.4/36.7/36.5 | 32.3/35.0/33.6 | +3.0 | +2.9 |
| PHP | 5 | 25 | 50.0/36.0/41.9 | 42.9/36.0/39.1 | 45.0/36.0/40.0 | 50.0/20.0/28.6 | +0.9 | +11.4 |
| C# | 8 | 23 | 58.3/30.4/40.0 | 46.2/26.1/33.3 | 56.2/39.1/46.2 | 41.7/21.7/28.6 | +12.8 | +17.6 |
| **合计** | **139** | **805** | 36.1/26.3/30.4 | 34.8/30.4/32.5 | **32.6/39.6/35.8** | 32.7/33.3/33.0 | **+3.3** | **+2.8** |

- 同步清单覆盖的 6 种语言（C++/TS/Rust/Python/Go/Java）中，C++、TS、Rust 较补漏轮提升，Python 持平，Go 回落 2.7；PHP/C# 无对应语言规则，仅受 neutral P 档范围句影响。
- 相对 OCR：C++、C、Java、JavaScript、PHP、C# 领先；Rust、Go 基本持平；TypeScript（-1.9）与 Python（-3.7）仍落后。

## 6. 离线过滤参数复核（不重跑 judge）

基于拼接结果的 889 条意见及其 judge 匹配标签离线复算：

- 基线（不过滤）：P 32.6 / R 39.6 / B 35.8。
- `findingSelection.dropReasonCodes=["style_nit"]`：758 条 / 267 命中 / 296 覆盖，35.2 / 36.8 / **36.0**（B +0.2，噪声内）。
- `confidence.min=0.50`：B 35.6；`minSalience>=0.3`：B 35.0；丢 P3：B 31.7；丢可维护/可读性：B 33.2；`maxPerPr=10` 按选择分截断：B 34.8；丢建议关键词：B 29.3。
- 结论：没有可显著提升 B 的过滤参数，保持缺省（不额外过滤）最优；`style_nit` 仅可作后续小范围验证项。

## 7. 跨 benchmark 交叉检查（CRB）

另跑一轮 CRB offline 50 PR（neutral 配置 + CRB 历史口径放宽大 MR 护栏：`boundary`/`mrSkip`=null、`maxShards=40`、`maxFilesPerShardLite=10`；repair 开启；`deepseek-v4-pro` 单判官）：501 findings、44.90M token、均时 200s；strict 21.8/68.3/F2 47.9、core 23.3/65.2/F2 47.9、all 24.8/64.7/F2 49.0。相对 12-19 precision 基线（strict F2 50.9 / core 50.2 / all 48.9），strict −3.0、core −2.3、all +0.1；同样是召回上升、精确率下降。详见 `bench/reviewAgent-bench/results/2026-12-29-crb-precision-neutral/`。基线为旧代码口径，非单变量对照。

## 8. 产物

- `aacr-v21-neutral-language-full-summary.json`
- `metrics-full-r1-deepseek-v4-pro.json`、`metrics-full-r2-deepseek-v4-pro.json`、`metrics-norepair-deepseek-v4-pro.json`
- 配置模板：`configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc`、`configs/aacr-v21-precision-cpp-prompt-neutral-norepair-dsv41.jsonc`、`configs/crb-precision-neutral-dsv41.jsonc`
- 原始工作目录（gitignored）：`work/aacr/results/v2_1/reviewpi/20261228-p-prompt-neutral-full`、`20261229-p-prompt-neutral-full-r2`、`20261229-p-prompt-neutral-full-norepair`、10 个 `20261228-p-<lang>-prompt-neutral`、`work/arms/precision-neutral-r1/`、`work/official-precision-neutral-r1/`
- 讨论记录：`.scratch/exp-review-quality/issues/RQ-17/discussion.md`
