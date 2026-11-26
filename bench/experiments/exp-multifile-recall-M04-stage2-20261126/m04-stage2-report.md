# M-04 Stage 2 smoke：同 hunk 多根因枚举

- 样本：10 条；run：D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M04-stage2-20261126
- 配置：当前默认（group off、repair off）+ `limits.coverage.multiRootCauseEnumeration=true`
- 对照：off = M-01 同 10 条；Stage 4 = semantic + perFileEnumeration（参考，不是同基线）

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| M-04 multi-root | 47.8% | 20.7% | **28.9%** | 23 | 46 | 22 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22 | 39 | 19 |
| Stage 4（参考） | 30.8% | 35.1% | **32.8%** | 39 | 117 | 36 |

- ΔB vs off：0.7pp；ΔR vs off：0.9pp；ΔP vs off：-0.9pp

## 分档

| 档位 | 样本 | M-04 P/R/B | off P/R/B | ΔB vs off | findings | candidate hunk | 同 hunk≥2 finding |
|---|---:|---|---|---:|---:|---:|---:|
| 21+ | 4 | 36.8% / 13.2% / 19.4% | 47.4% / 17.0% / 25.0% | -5.6pp | 19 | 16 | 2 |
| 11-20 | 3 | 60.0% / 23.3% / 33.5% | 50.0% / 23.3% / 31.7% | 1.8pp | 15 | 11 | 3 |
| 6-10 | 3 | 50.0% / 40.0% / 44.4% | 50.0% / 20.0% / 28.6% | 15.9pp | 12 | 8 | 4 |

## 机制

| 指标 | M-04 multi-root | off | 变化 |
|---|---:|---:|---:|
| findings | 46 | 39 | 17.9% |
| findings / candidate hunk | 1.31 | 1.11 | — |
| candidate hunk | 35 | 35 | 0 |
| candidate hunk 含 GT | 24 | 20 | 4 |
| candidate hunk 无 GT | 11 | 15 | -4 |
| candidate hunk GT 覆盖 | 22/43（51.2%） | 21/34（61.8%） | — |
| 同 hunk ≥2 finding 的 hunk | 9 | 3 | 6 |
| 同 hunk ≥2 finding 内 findings | 19 | 6 | 13 |
| 单 hunk 最大 findings | 3 | 2 | 1 |
| ±2 行重复对 | 2 | 0 | 2 |
| 非缓存 token | 658,212 | 606,642 | 8.5% |
| 缓存读 | 8,007,808 | 7,667,456 | 4.4% |
| 耗时求和 | 1,991s | 2,000s | -0.5% |

## GT 所在 hunk 状态

| hunk 状态 | M-04 GT | M-04 覆盖 | off GT | off 覆盖 |
|---|---:|---:|---:|---:|
| candidate | 43 | 51.2% | 34 | 61.8% |
| not-reached | 68 | 1.5% | 77 | 1.3% |

## 逐样本

| 实例 | 档位 | M-04 P/R/B | off P/R/B | ΔB | findings | cand hunk | 同 hunk≥2 | ±2 重复 |
|---|---|---|---|---:|---:|---:|---:|---:|
| comfyanonymous__ComfyUI@0bb6023 | 6-10 | 0.0% / 0.0% / 0.0% | 50.0% / 66.7% / 57.1% | -57.1pp | 1 | 1 | 0 | 0 |
| lvgl__lvgl@e526b2a | 21+ | 66.7% / 19.0% / 29.6% | 75.0% / 28.6% / 41.4% | -11.7pp | 6 | 5 | 1 | 1 |
| ollama__ollama@b6002f6 | 21+ | 40.0% / 18.2% / 25.0% | 50.0% / 18.2% / 26.7% | -1.7pp | 5 | 5 | 0 | 0 |
| gofr-dev__gofr@2c0c099 | 21+ | 0.0% / 0.0% / 0.0% | 0.0% / 0.0% / 0.0% | 0.0pp | 5 | 4 | 0 | 0 |
| microsoft__typescript-go@b970689 | 21+ | 33.3% / 6.7% / 11.1% | 33.3% / 6.7% / 11.1% | 0.0pp | 3 | 2 | 1 | 0 |
| appwrite__appwrite@710b8bd | 11-20 | 66.7% / 11.8% / 20.0% | 66.7% / 11.8% / 20.0% | 0.0pp | 3 | 3 | 0 | 0 |
| bluewave-labs__Checkmate@32b54dd | 11-20 | 66.7% / 28.0% / 39.4% | 62.5% / 28.0% / 38.7% | 0.8pp | 9 | 5 | 3 | 1 |
| browser-use__browser-use@aab7b3b | 11-20 | 33.3% / 100.0% / 50.0% | 20.0% / 100.0% / 33.3% | 16.7pp | 3 | 3 | 0 | 0 |
| alibaba__spring-ai-alibaba@4bc7305 | 6-10 | 66.7% / 50.0% / 57.1% | 100.0% / 12.5% / 22.2% | 34.9pp | 6 | 4 | 2 | 0 |
| gofr-dev__gofr@c1a26ad | 6-10 | 40.0% / 50.0% / 44.4% | 0.0% / 0.0% / 0.0% | 44.4pp | 5 | 3 | 2 | 0 |
