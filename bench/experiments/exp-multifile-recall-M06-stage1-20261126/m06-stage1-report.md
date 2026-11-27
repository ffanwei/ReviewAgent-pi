# M-06 Stage 1 smoke：not-reached top-K 二遍

- 样本：10 条；run：`D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M06-stage1-20261126`
- 配置：当前默认（group off、repair off、findingScope off）+ `limits.coverage.notReachedTopK.enabled=true`（top30%、maxHunks 40、maxRequests 8）
- 对照：off = M-01 同 10 条。

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| M-06 top-K | 38.9% | 20.7% | **27.0%** | 23/111 | 54 | 21 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22/111 | 39 | 19 |

- ΔB **-1.1pp**，ΔR +0.9pp，ΔP -9.8pp。

## top-K 覆盖（按最终账本重建选中集合）

| 指标 | 值 |
|---|---:|
| topK 前 not-reached hunk | 315 |
| 选中 hunk | 98 |
| 选中 hunk 含 GT | 19 |
| 选中 hunk precision | 19.4% |
| not-reached GT | 72 |
| 选中 hunk 内 GT | 28 |
| 选中 hunk GT 覆盖（选中 GT / not-reached GT） | 38.9% |
| 选中且最终命中 GT | 3 |
| 选中 GT 的检出率（命中 / 选中 GT） | 10.7% |
| NR findings | 10 |
| NR findings 命中 GT | 3 |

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
| 耗时求和 | 3181s（off 2000s） |

## 分档

| 档位 | 样本 | M-06 P/R/B | off P/R/B | ΔB | findings | not-reached |
|---|---:|---|---|---:|---:|---:|
| 21+ | 4 | 36.0% / 18.9% / 24.8% | 47.4% / 17.0% / 25.0% | -0.2pp | 25 | 230 |
| 11-20 | 3 | 29.4% / 11.6% / 16.7% | 50.0% / 23.3% / 31.7% | -15.1pp | 17 | 50 |
| 6-10 | 3 | 58.3% / 53.3% / 55.7% | 50.0% / 20.0% / 28.6% | +27.1pp | 12 | 26 |

## 逐样本

| 实例 | 档 | P/R/B | findings | 选中 hunk | 选中 GT | NR findings |
|---|---|---|---:|---:|---:|---:|
| gofr-dev__gofr@2c0c099 | 21+ | 10.0% / 16.7% / 12.5% | 10 | 24 | 5 | 3 |
| lvgl__lvgl@e526b2a | 21+ | 55.6% / 28.6% / 37.7% | 9 | 18 | 7 | 1 |
| microsoft__typescript-go@b970689 | 21+ | 50.0% / 6.7% / 11.8% | 2 | 16 | 1 | 0 |
| ollama__ollama@b6002f6 | 21+ | 50.0% / 18.2% / 26.7% | 4 | 14 | 2 | 0 |
| appwrite__appwrite@710b8bd | 11-20 | 50.0% / 11.8% / 19.0% | 4 | 5 | 3 | 0 |
| bluewave-labs__Checkmate@32b54dd | 11-20 | 27.3% / 12.0% / 16.7% | 11 | 7 | 9 | 3 |
| browser-use__browser-use@aab7b3b | 11-20 | 0.0% / 0.0% / 0.0% | 2 | 5 | 0 | 1 |
| alibaba__spring-ai-alibaba@4bc7305 | 6-10 | 66.7% / 50.0% / 57.1% | 6 | 1 | 0 | 0 |
| comfyanonymous__ComfyUI@0bb6023 | 6-10 | 100.0% / 100.0% / 100.0% | 2 | 3 | 1 | 1 |
| gofr-dev__gofr@c1a26ad | 6-10 | 25.0% / 25.0% / 25.0% | 4 | 5 | 0 | 1 |

## 判读门禁

- Stage 0 诊断：top30% 每实例 GT recall 约 55–58%、precision 约 25%。
- smoke 通过条件（本轮约定）：选中 hunk 内 GT 覆盖 ≥45%；P 回退 ≤2pp；B 不低于 off。
- 实测：选中 hunk GT 覆盖 38.9%（命中 10.7%）；ΔP -9.8pp；ΔB -1.1pp。
