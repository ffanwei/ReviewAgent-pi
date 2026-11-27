# exp-multifile-recall-M06-stage1-20261126

> 目的：按 Stage 0 的可分离性诊断，对 not-reached hunk 中增删行数 top30% 做 candidate-only 二遍，验证能否把“看到了但没形成候选”的漏报补回来。
> 结论：**No-Go**。选中 hunk GT 覆盖 38.9%（低于 45% 门禁），选中 GT 检出率仅 10.7%；B −1.1pp、P −9.8pp、R +0.9pp，+15 findings 只 +1 covered GT。不跑 34/91。

## 改动

- 新增 `limits.coverage.notReachedTopK`，默认 `false`。
- 排序：只取账本 `not-reached(no-signal)`，按 hunk 增删行数降序；每 pass 取 `ceil(notReached × topFraction)`，受 `maxHunks` 限制。
- 请求：按文件装箱，受 `maxHunksPerRequest` / `maxChars` / `maxRequests` 限制；只要求输出 `{"candidates":[...]}`，**不接受 no-issue**。
- 候选：行号必须落在本次 hunk 新侧；重编号 `NR001…`；走独立证伪门 + 原候选门；回填来源 `repair`。
- 审计：`RunAudit.notReachedTopK`，分片聚合按片求和。
- 测试：`not-reached-topk.test.ts` 7 条；config 默认/覆盖；`review-run.test.ts` 全链开关与审计键。全量 1296 passed / 1 skipped，typecheck 通过。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M06-stage1-20261126` |
| 数据集 | `iterF91-multifile10-smoke`（10 条） |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m06-topk.jsonc`（当前默认 + 该开关） |
| 参数 | topFraction 0.3 / maxHunks 40 / maxRequests 8 / maxChars 24000 / maxHunksPerRequest 6 |
| judge | 单轮，`JUDGE_CONCURRENCY=5`（实际未显式设置，默认） |
| 实例并发 | 5 |
| 结果目录 | `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M06-stage1-20261126` |

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **M-06 top-K** | 38.9% | 20.7% | **27.0%** | 23/111 | 54 | 21 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22/111 | 39 | 19 |

- ΔB **−1.1pp**，ΔR **+0.9pp**，ΔP **−9.8pp**。
- +15 findings 只换 +1 covered GT、+2 matched。

## top-K 机制

| 指标 | 值 |
|---|---:|
| topK 前 not-reached hunk | 315 |
| 选中 hunk（计划） | 98 |
| 选中 hunk 含 GT | 19 |
| 选中 hunk precision | 19.4% |
| not-reached GT | 72 |
| 选中 hunk 内 GT | 28 |
| 选中 hunk GT 覆盖 | 38.9%（Stage 0 诊断 55–58%） |
| 选中 GT 最终命中 | 3（10.7%） |
| NR findings | 10 |
| NR findings 命中 GT | 3（30.0%） |

- 选中集合里有 28 条 GT，但二遍只把它们转成 3 条 covered；瓶颈从“没选中”变成“选中也没报出来”。
- 选中 hunk 的 precision 只有 19.4%，约 80% 的请求花在没有 GT 的 hunk 上。

## 请求与成本

| 指标 | 值 |
|---|---:|
| 生成请求 | 50 |
| 失败请求 | 0 |
| 回执候选 | 26 |
| 候选门接受 | 10 |
| 候选门拒绝 + 非法 | 16 |
| 预算跳过 hunk | 31 |
| 验证请求 | 21 |
| 验证接受 / 拒绝 | 10 / 16 |
| topK 非缓存 token | 228,000 |
| 全部非缓存 token | 479,438（off 606,642） |
| 耗时求和 | 3,181s（off 2,000s） |

- 31/98 选中 hunk 因 `maxRequests` / `maxChars` 未发出；主要是 gofr-2c0c099（14）、lvgl（8）、typescript-go（6）、ollama（3）。
- topK 自身 228k 非缓存 token、50 次生成 + 21 次验证，换 10 条但只有 3 条命中。
- 全部非缓存 token 低于 off 是主检视单次波动（findings 44 vs 39），不作为收益；墙钟 +59%。

## 分档

| 档位 | 样本 | M-06 P/R/B | off P/R/B | ΔB | findings | not-reached |
|---|---:|---|---|---:|---:|---:|
| 21+ | 4 | 36.0 / 18.9 / 24.8% | 47.4 / 17.0 / 25.0% | −0.2pp | 25 | 230 |
| 11–20 | 3 | 29.4 / 11.6 / **16.7%** | 50.0 / 23.3 / **31.7%** | **−15.1pp** | 17 | 50 |
| 6–10 | 3 | 58.3 / 53.3 / 55.7% | 50.0 / 20.0 / 28.6% | +27.1pp | 12 | 26 |

- 11–20 是主要回退；6–10 的 +27.1pp 由 2 条样本（ComfyUI、alibaba）拉动，且 6–10 本来不是分支的主要瓶颈。
- 21+ 基本持平，没有把大 diff 的漏报转化为覆盖。

## 判读

1. **排序信号在 smoke 子集上弱于诊断**：选中 hunk GT 覆盖 38.9%，低于 Stage 0 的 55–58%，也低于 45% 门禁。
2. **即使选中，二遍检出率也只有 10.7%**：28 条 GT 进到选中 hunk，只有 3 条变成 covered；它没有解决“hunk 进了候选判断但没报出来”的核心问题。
3. **precision 回退超过门禁**：P −9.8pp；NR findings 自身 precision 30%，选中 hunk precision 19.4%。二遍主要是在增加低产出请求。
4. **成本不低**：topK 228k 非缓存 token、71 次 one-shot 调用、墙钟 +59%，换 +1 covered GT。
5. **结论：No-Go，不跑 34/91。** M-06 按 DROPPED 收口；M-05 仍 BLOCKED。

## 口径限制

- 对照是 M-01 同 10 条的冻结结果，不是同一次主会话的成对 A/B；主检视单次采样差异会放大 P/B 波动。
- 但 topK 自身的机制指标（选中 GT 覆盖、NR 命中 3/10、228k token）不受该波动影响，足以支撑 No-Go。
- 选中集合由最终账本 + diff 重建（`not-reached` 或 `sources` 含 `repair`），与运行时选择同序；evidence 在 `analyze_m06_stage1.mjs`。

## 证据

- `analyze_m06_stage1.mjs` → `m06-stage1-report.{json,md}`
- `run.log`（review + judge）
- 逐样本产物在仓外结果目录。
