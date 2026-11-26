# exp-multifile-recall-M04-stage3-20261126

> 目的：只对“已有候选的 hunk”追问是否还有未被覆盖的独立根因，验证能否用窄范围补漏打掉 partial 漏报。
> 结论：**No-Go**。R +2.7pp、B +0.9pp，但 P −7.6pp、±2 重复 0→6、+17 findings 只换 +3 covered GT；11–20 仍 −6.3pp。不跑 34/91。

## 改动

- 新增 `limits.coverage.candidateHunkEnumeration`，默认 `false`。
- Phase 5 主候选产出后，若已有候选：
  - 只列已有候选（`file:line title`）；
  - 只问这些候选所在 hunk 是否还有未被覆盖的独立根因；
  - 不扩到其他 hunk，不写 no-issue，不回写账本；
  - 新增候选走原候选门 / Evidence Gate / 去重。
- 与 Stage 2 的区别：Stage 2 是 Phase 5 全局清单；Stage 3 是候选后的窄范围追问。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M04-stage3-20261126` |
| 数据集 | `iterF91-multifile10-smoke`（10 条） |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m04-candidate-hunk.jsonc`（当前默认 + 该开关） |
| judge | 单轮，`JUDGE_CONCURRENCY=5` |
| 实例并发 | 5 |
| 结果目录 | `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M04-stage3-20261126` |

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **M-04 candidate-hunk** | 41.1% | 22.5% | **29.1%** | 25 | 56 | 23 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22 | 39 | 19 |
| Stage 4（参考，非同基线） | 30.8% | 35.1% | **32.8%** | 39 | 117 | 36 |

- ΔB **+0.9pp**，ΔR **+2.7pp**，ΔP **−7.6pp**。
- +17 findings 只换 +3 covered GT、+4 matched；转换率很低。

## 分档

| 档位 | 样本 | M-04 P/R/B | off P/R/B | ΔB vs off | findings | candidate hunk | 同 hunk≥2 |
|---|---:|---|---|---:|---:|---:|---:|
| 21+ | 4 | 37.5% / 18.9% / 25.1% | 47.4% / 17.0% / 25.0% | +0.1pp | 24 | 18 | 3 |
| 11–20 | 3 | 40.0% / 18.6% / 25.4% | 50.0% / 23.3% / 31.7% | **−6.3pp** | 20 | 14 | 3 |
| 6–10 | 3 | 50.0% / 46.7% / 48.3% | 50.0% / 20.0% / 28.6% | +19.7pp | 12 | 9 | 2 |

6–10 的 +19.7pp 由 alibaba（+31.1pp）和 gofr c1（+28.6pp）拉动；11–20 的 Checkmate −10.9pp、browser-use −4.8pp。

## 机制

| 指标 | M-04 candidate-hunk | off | 变化 |
|---|---:|---:|---:|
| findings | 56 | 39 | +43.6% |
| findings / candidate hunk | 1.37 | 1.11 | +0.26 |
| candidate hunk | 41 | 35 | +6 |
| candidate hunk 含 GT | 24 | 20 | +4 |
| candidate hunk 无 GT | 17 | 15 | +2 |
| candidate hunk GT 覆盖 | 24/41（**58.5%**） | 21/34（**61.8%**） | 覆盖率 −3.3pp |
| 同 hunk ≥2 finding 的 hunk | 8 | 3 | +5 |
| 同 hunk ≥2 finding 内 findings | 22 | 6 | +16 |
| 单 hunk 最大 findings | 5 | 2 | +3 |
| ±2 行重复对 | **6** | 0 | +6 |
| 非缓存 token | 522,690 | 606,642 | −13.8% |
| 耗时求和 | 2,343s | 2,000s | +17.1% |

token 下降不作为收益：M-04 多了一次追问，token 反而更低，说明两次 run 的请求/重试结构不同，不能当节省。

## 判读

1. **机制方向对**：同 hunk ≥2 finding 的 hunk 3→8，candidate hunk 含 GT 20→24，说明模型确实在已有候选 hunk 里补出了新内容。
2. **但转换差**：+17 findings 只 +3 covered GT；candidate hunk GT 覆盖率 61.8%→58.5%，因为新增候选 hunk 里更多是无 GT 的。
3. **precision 回退超过门禁**：P −7.6pp，±2 重复 0→6，单 hunk 最多 5 条；smoke 的 precision 门禁是 ≤2pp，直接失败。
4. **11–20 仍回退**：−6.3pp，只有 6–10 被两条样本拉高；21+ 基本持平。
5. **结论：No-Go，不跑 34/91。** 窄范围追问比 Stage 2 的全局 prompt 更聚焦，但仍是把“多报”换成少量覆盖，代价是 precision 和重复。

## 下一步

- M-04 三条形态（no-issue 回执、全局多根因 prompt、候选 hunk 定向枚举）均已失败；M-04 应收口。
- 若继续大 diff，只剩 not-reached 覆盖这一条结构性路线；它不是“同 hunk 多根因”能解决的。
- 证据：`analyze_m04_stage3.mjs` → `m04-stage3-report.{json,md}`。
