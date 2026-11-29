# M-08 Stage 1 smoke：Phase 5 内联 not-reached 补漏（candidate + no-issue）

- 样本：10 条；run：`D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M08-stage1-20261127`
- 配置：当前默认 + `limits.coverage.notReachedRecheck.enabled=true`（top50%、maxHunks 40、`allowNoIssue=true`）
- 形态：Phase 5 主候选解析后、Phase 6 前，同会话追加一次定向补漏；允许工具；candidate + 带 evidence 的 no-issue。
- 对照：off = M-01 同 10 条。

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| M-08 inline repair | 49.0% | 24.3% | **32.5%** | 27/111 | 49 | 24 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22/111 | 39 | 19 |

- ΔB **+4.3pp**，ΔR +4.5pp，ΔP +0.3pp。

## 复核机制

| 指标 | 值 |
|---|---:|
| 复核轮次 | 10 |
| 目标 hunk | 158 |
| 目标含 GT | 28 |
| 目标 precision | 17.7% |
| 复核前 not-reached GT | 69 |
| 目标内 GT | 38 |
| 目标 GT 覆盖（目标 GT / 复核前 not-reached GT） | 55.1% |
| 目标 GT 最终命中 | 6 |
| 目标 GT 检出率 | 15.8% |
| 复核原始候选 | 7 |
| 合并新增候选 | 7 |
| no-issue 接受 | 142 |
| no-issue 拒绝（无 evidence / 非目标 / 非法） | 0 |
| no-issue 目标 hunk | 142 |
| 含 GT 的 no-issue hunk | 19 |
| no-issue 内 GT 总数 | 26 |
| no-issue 埋掉的 GT（未被其他 finding 覆盖） | 25 |

## 成本

| 指标 | M-08 | off | 变化 |
|---|---:|---:|---:|
| findings | 49 | 39 | +10 |
| ±2 行重复 | 1 | 0 | +1 |
| 工具调用 | 400 | 314 | +86 |
| 非缓存 token | 694,072 | 606,642 | +87,430（14.4%） |
| 总 token | 12,641,720 | 8,274,098 | 4,367,622 |
| 耗时求和 | 3061s | 2000s | 1061s（53.1%） |

## 分档

| 档位 | 样本 | M-08 P/R/B | off P/R/B | ΔB | findings |
|---|---:|---|---|---:|---:|
| 21+ | 4 | 45.8% / 22.6% / 30.3% | 47.4% / 17.0% / 25.0% | +5.3pp | 24 |
| 11-20 | 3 | 46.7% / 18.6% / 26.6% | 50.0% / 23.3% / 31.7% | -5.1pp | 15 |
| 6-10 | 3 | 60.0% / 46.7% / 52.5% | 50.0% / 20.0% / 28.6% | +23.9pp | 10 |

## 逐样本

| 实例 | 档 | P/R/B | findings | 目标 hunk | no-issue | 埋 GT | 新增候选 |
|---|---|---|---:|---:|---:|---:|---:|
| gofr-dev__gofr@2c0c099 | 21+ | 22.2% / 33.3% / 26.7% | 9 | 39 | 36 | 0 | 2 |
| lvgl__lvgl@e526b2a | 21+ | 66.7% / 33.3% / 44.4% | 9 | 31 | 27 | 5 | 3 |
| microsoft__typescript-go@b970689 | 21+ | 100.0% / 6.7% / 12.5% | 1 | 26 | 23 | 6 | 0 |
| ollama__ollama@b6002f6 | 21+ | 40.0% / 18.2% / 25.0% | 5 | 21 | 21 | 1 | 0 |
| appwrite__appwrite@710b8bd | 11-20 | 50.0% / 11.8% / 19.0% | 4 | 8 | 6 | 3 | 0 |
| bluewave-labs__Checkmate@32b54dd | 11-20 | 66.7% / 20.0% / 30.8% | 6 | 11 | 10 | 8 | 0 |
| browser-use__browser-use@aab7b3b | 11-20 | 20.0% / 100.0% / 33.3% | 5 | 7 | 6 | 0 | 1 |
| alibaba__spring-ai-alibaba@4bc7305 | 6-10 | 75.0% / 37.5% / 50.0% | 4 | 2 | 1 | 0 | 0 |
| comfyanonymous__ComfyUI@0bb6023 | 6-10 | 50.0% / 66.7% / 57.1% | 2 | 5 | 4 | 1 | 1 |
| gofr-dev__gofr@c1a26ad | 6-10 | 50.0% / 50.0% / 50.0% | 4 | 8 | 8 | 1 | 0 |

## 预注册门禁

| 门禁 | 实测 | 结果 |
|---|---|---|
| 目标 GT 覆盖 ≥45% | 55.1% | PASS |
| no-issue 埋 GT / 复核前 not-reached GT ≤10% | 36.2% | FAIL |
| 含 GT 的 no-issue hunk 占比 ≤10% | 13.4% | FAIL |
| ΔP ≥ −2pp | +0.3pp | PASS |
| ΔB ≥ 0 | +4.3pp | PASS |
| 非缓存 token ≤ +35% | 14.4% | PASS |
| 墙钟 ≤ +60% | 53.1% | PASS |
| no-issue 回执 ≥1 且 ≥10% 目标 | 142 / 158 | PASS |

**总判定：No-Go（不跑 34）**

