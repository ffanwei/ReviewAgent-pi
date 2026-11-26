# M-04 Stage 3 smoke：同 hunk 多根因枚举

- 样本：10 条；run：D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M04-stage3-20261126
- 配置：当前默认（group off、repair off）+ `limits.coverage.candidateHunkEnumeration=true`
- 对照：off = M-01 同 10 条；Stage 4 = semantic + perFileEnumeration（参考，不是同基线）

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| M-04 multi-root | 41.1% | 22.5% | **29.1%** | 25 | 56 | 23 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22 | 39 | 19 |
| Stage 4（参考） | 30.8% | 35.1% | **32.8%** | 39 | 117 | 36 |

- ΔB vs off：0.9pp；ΔR vs off：2.7pp；ΔP vs off：-7.6pp

## 分档

| 档位 | 样本 | M-04 P/R/B | off P/R/B | ΔB vs off | findings | candidate hunk | 同 hunk≥2 finding |
|---|---:|---|---|---:|---:|---:|---:|
| 21+ | 4 | 37.5% / 18.9% / 25.1% | 47.4% / 17.0% / 25.0% | 0.1pp | 24 | 18 | 3 |
| 11-20 | 3 | 40.0% / 18.6% / 25.4% | 50.0% / 23.3% / 31.7% | -6.3pp | 20 | 14 | 3 |
| 6-10 | 3 | 50.0% / 46.7% / 48.3% | 50.0% / 20.0% / 28.6% | 19.7pp | 12 | 9 | 2 |

## 机制

| 指标 | M-04 multi-root | off | 变化 |
|---|---:|---:|---:|
| findings | 56 | 39 | 43.6% |
| findings / candidate hunk | 1.37 | 1.11 | — |
| candidate hunk | 41 | 35 | 6 |
| candidate hunk 含 GT | 24 | 20 | 4 |
| candidate hunk 无 GT | 17 | 15 | 2 |
| candidate hunk GT 覆盖 | 24/41（58.5%） | 21/34（61.8%） | — |
| 同 hunk ≥2 finding 的 hunk | 8 | 3 | 5 |
| 同 hunk ≥2 finding 内 findings | 22 | 6 | 16 |
| 单 hunk 最大 findings | 5 | 2 | 3 |
| ±2 行重复对 | 6 | 0 | 6 |
| 非缓存 token | 522,690 | 606,642 | -13.8% |
| 缓存读 | 7,989,632 | 7,667,456 | 4.2% |
| 耗时求和 | 2,343s | 2,000s | 17.1% |

## GT 所在 hunk 状态

| hunk 状态 | M-04 GT | M-04 覆盖 | off GT | off 覆盖 |
|---|---:|---:|---:|---:|
| candidate | 41 | 58.5% | 34 | 61.8% |
| not-reached | 70 | 1.4% | 77 | 1.3% |

## 逐样本

| 实例 | 档位 | M-04 P/R/B | off P/R/B | ΔB | findings | cand hunk | 同 hunk≥2 | ±2 重复 |
|---|---|---|---|---:|---:|---:|---:|---:|
| bluewave-labs__Checkmate@32b54dd | 11-20 | 45.5% / 20.0% / 27.8% | 62.5% / 28.0% / 38.7% | -10.9pp | 11 | 6 | 2 | 3 |
| browser-use__browser-use@aab7b3b | 11-20 | 16.7% / 100.0% / 28.6% | 20.0% / 100.0% / 33.3% | -4.8pp | 6 | 5 | 1 | 0 |
| ollama__ollama@b6002f6 | 21+ | 33.3% / 18.2% / 23.5% | 50.0% / 18.2% / 26.7% | -3.1pp | 6 | 4 | 1 | 1 |
| lvgl__lvgl@e526b2a | 21+ | 71.4% / 28.6% / 40.8% | 75.0% / 28.6% / 41.4% | -0.6pp | 7 | 5 | 1 | 1 |
| gofr-dev__gofr@2c0c099 | 21+ | 0.0% / 0.0% / 0.0% | 0.0% / 0.0% / 0.0% | 0.0pp | 7 | 6 | 0 | 0 |
| appwrite__appwrite@710b8bd | 11-20 | 66.7% / 11.8% / 20.0% | 66.7% / 11.8% / 20.0% | 0.0pp | 3 | 3 | 0 | 0 |
| comfyanonymous__ComfyUI@0bb6023 | 6-10 | 50.0% / 66.7% / 57.1% | 50.0% / 66.7% / 57.1% | 0.0pp | 2 | 2 | 0 | 0 |
| microsoft__typescript-go@b970689 | 21+ | 50.0% / 13.3% / 21.1% | 33.3% / 6.7% / 11.1% | 9.9pp | 4 | 3 | 1 | 1 |
| gofr-dev__gofr@c1a26ad | 6-10 | 33.3% / 25.0% / 28.6% | 0.0% / 0.0% / 0.0% | 28.6pp | 3 | 3 | 0 | 0 |
| alibaba__spring-ai-alibaba@4bc7305 | 6-10 | 57.1% / 50.0% / 53.3% | 100.0% / 12.5% / 22.2% | 31.1pp | 7 | 4 | 2 | 0 |
