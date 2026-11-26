# exp-multifile-recall-M03-stage1-20261124 · 分组 + per-group repair smoke

> 目的：验证 M-03 逐组独立检视 + M-04 per-group 覆盖补漏是否在真实审计里跑通，并量出 recall/precision/成本。
> 结论：**机制跑通，recall 明显上升；但 precision 大幅下降，且 per-group repair 的 GT 贡献接近零。** 下一步应先跑 group-only 的 34 条成对 A/B，而不是默认带 repair。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M03-stage1-20261124` |
| 代码 | `742623b` + 未提交的 group wiring 改动 |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2-group-repair.jsonc` |
| 分组 | `enabled=true` / `directory` / `maxFilesPerGroup=5` / `maxGroups=16` |
| 补漏 | `coverage.repair.enabled=true`，每组 pass 独立 `maxRequests=8` |
| 实例并发 | 3；组内并发 3 |
| judge | `deepseek-v4-pro`，单轮 |
| 样本 | 10 条（21+ 4 / 11–20 3 / 6–10 3），111 GT |
| 对照 | M-01 off 同 10 条 |

## 质量（单轮 judge，方向性）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **group + repair** | 27.7% | **36.9%** | **31.6%** | 41 | 141 | 39 |
| M-01 off | **48.7%** | 19.8% | 28.2% | 22 | 39 | 19 |

- Δ：recall **+17.1pp**，precision **−21.0pp**，B **+3.5pp**。
- 这是典型的 recall-first 交换，不是免费提升；precision 回退远超 M-04 原定的 ≤2pp。

分档：

| 档位 | 样本 | 新 P/R/B | 旧 P/R/B | ΔB |
|---|---:|---|---|---:|
| 21+ | 4 | 26.5 / 43.4 / 32.9 | 47.4 / 17.0 / 25.0 | **+7.9pp** |
| 11–20 | 3 | 27.9 / 27.9 / 27.9 | 50.0 / 23.3 / 31.7 | **−3.8pp** |
| 6–10 | 3 | 33.3 / 40.0 / 36.4 | 50.0 / 20.0 / 28.6 | **+7.8pp** |

整体 +3.5pp 主要由 21+ 档贡献；11–20 的 3 条反而回退（样本太少，Stage 2 需 34 条确认）。

## 机制

| 指标 | 新 | 旧 | 说明 |
|---|---:|---:|---|
| 总组数 | 58 | 10（单遍） | 均值 5.8 组/样本，最大 12 |
| candidate hunk | 24.4% | 9.9% | 候选覆盖明显上升 |
| no-issue hunk | **58.2%** | 0.0% | repair 的结构化回执 |
| not-reached hunk | **17.3%** | 90.1% | 覆盖缺口大幅下降 |
| 回执覆盖（candidate+no-issue） | **82.7%** | 9.9% | 达到 Stage 1 机制目标 |
| tools / 文件 | 11.09 | 1.83 | 6.07x |
| findings / GT | 1.27 | 0.35 | 3.62x |

## 成本

| 指标 | 新 | 旧 | 倍数 |
|---|---:|---:|---:|
| 非缓存 token | 3,669,035 | 606,642 | **6.05x** |
| 评审耗时（逐样本求和） | 6,012s | 2,000s | 3.01x |
| findings | 141 | 39 | 3.62x |

> 耗时是逐样本求和；实例并发 3 vs M-01 的 5，墙钟不可直接比较。token 口径可比。

### Token 细分

| 口径 | 新：group+repair | 旧：M-01 off | 倍数 |
|---|---:|---:|---:|
| 非缓存 input | 1,888,667 | 361,263 | 5.23x |
| 非缓存 output | 1,780,368 | 245,379 | 7.26x |
| **非缓存合计** | **3,669,035** | **606,642** | **6.05x** |
| 缓存读 | 38,679,680 | 7,667,456 | 5.04x |
| 总 token（含缓存读） | 42,348,715 | 8,274,098 | 5.12x |

单位成本（非缓存 token）：

| 口径 | 新 | 旧 | 倍数 |
|---|---:|---:|---:|
| 每组 | 63,259 | — | — |
| 每文件 | 21,332 | 3,527 | 6.05x |
| 每 GT | 33,054 | 5,465 | 6.05x |
| 每覆盖 GT | 89,489 | 27,575 | **3.25x** |
| 每 finding | 26,022 | 15,555 | 1.67x |

- repair 占 683,990（18.6%）；去掉 repair 的 group-only 主检视约 **2,985,045（4.92x）**。
- 单样本 token 倍数随组数上升：alibaba（2 组）1.62x，ComfyUI（5 组）3.27x，typescript-go（12 组）9.51x。
- 每覆盖 GT 的倍数只有 3.25x，是因为 recall 从 19.8% 提到 36.9%；但总 token 仍是 6.05x，成本增长远快于覆盖增长。

### 与 OCR 的 token 对比

同一批样本（OCR `input_tokens` 含缓存，非缓存 = input + output − cache；与 91 条 29.81M 的口径一致）：

| 切片 | 我们 group+repair 非缓存 / 含缓存 | OCR 非缓存 / 含缓存 | 非缓存比例 |
|---|---:|---:|---:|
| 同 10 条（实测） | 3.67M / 42.35M | 10.21M / 55.32M | **0.36x** |
| 34 条子集（外推） | ~8.67M / ~100.0M | 17.92M / 133.38M | ~0.48x |
| 全量 91（外推） | ~11.21M / ~127.8M | 29.81M / 198.67M | ~0.38x |

- 10 条实测：耗时 OCR 2,761s vs group+repair 6,012s；OCR 更快，但 token 更贵。
- 34 / 91 是我们按 Stage 1 的「每组 token 均值 × M-02 组数」外推，不是实测；Stage 2 会量真实值。
- 全量 91 外推假设 57 条非多文件样本仍走 M-01 off，只有 34 条 6+ 文件样本分组。
- 结论：**5–6x 是相对我们自己的单遍基线；相对 OCR，分组+补漏的非缓存 token 约为 OCR 的 0.36–0.48x，含缓存约 0.64–0.77x。** 成本不是主要障碍，precision 才是。

## per-group repair 的实际贡献

`repair-contribution.json`（遍历各片审计里的 `CR*` findings）：

| 指标 | 值 |
|---|---:|
| 请求 | 143 |
| 非缓存 token | 683,990（占本 run 18.6%） |
| accepted findings | 8 |
| 其中命中 GT | **1（12.5%）** |
| rejected candidates | 29 |
| no-issue 回执 | 205 |

- repair 主要产出是 **no-issue 回执**，不是新 finding；对 recall 的边际贡献约 **1 条 GT**。
- 去掉 8 条 CR findings 的 group-only 近似：133 findings / 38 命中 / 40 覆盖 GT → P 28.6 / R 36.0 / **B 31.9**，略高于 group+repair 的 31.6。
- 所以当前形态下 **repair 是“覆盖账本工具”，不是“recall 工具”**；不值得作为默认开关。

## 逐样本

| 实例 | 组数 | 新 P/R/B | 旧 P/R/B | 备注 |
|---|---:|---|---|---|
| microsoft__typescript-go@b970689 | 12 | 26.1 / 40.0 / 31.6 | 33.3 / 6.7 / 11.1 | recall +33.3pp，最大收益 |
| lvgl__lvgl@e526b2a | 9 | 41.7 / 52.4 / 46.4 | 75.0 / 28.6 / 41.4 | B 升，precision 降 |
| ollama__ollama@b6002f6 | 7 | 26.3 / 45.5 / 33.3 | 50.0 / 18.2 / 26.7 | B 升 |
| gofr-dev__gofr@2c0c099 | 6 | 5.9 / 16.7 / 8.7 | 0 / 0 / 0 | 从零到有 |
| bluewave-labs__Checkmate@32b54dd | 5 | 40.0 / 32.0 / 35.6 | 62.5 / 28.0 / 38.7 | B 回退 |
| browser-use__browser-use@aab7b3b | 5 | 10.0 / 100 / 18.2 | 20.0 / 100 / 33.3 | B 回退 |
| comfyanonymous__ComfyUI@0bb6023 | 5 | 50.0 / 66.7 / 57.1 | 50.0 / 66.7 / 57.1 | 持平 |
| appwrite__appwrite@710b8bd | 4 | 23.1 / 17.6 / 20.0 | 66.7 / 11.8 / 20.0 | B 持平，precision 崩 |
| gofr-dev__gofr@c1a26ad | 3 | 14.3 / 25.0 / 18.2 | 0 / 0 / 0 | 从零到有 |
| alibaba__spring-ai-alibaba@4bc7305 | 2 | 50.0 / 37.5 / 42.9 | 100 / 12.5 / 22.2 | recall +25pp |

6 条 B 上升，2 条回退，2 条持平；recall 上升是普遍现象，precision 下降也是普遍现象。

## 结论

1. **M-03 分组机制有效**：组数、工具深度、候选覆盖都上来了；not-reached 从 90.1% 降到 17.3%。
2. **M-04 的 per-group repair 机制有效但低 ROI**：回执覆盖很好，但对 GT recall 几乎无贡献，成本约 0.68M token / 143 请求。
3. **当前的主要风险是 precision**：新增 ~102 条 finding，只多命中 ~19 条 GT，边际 precision ~19%；M-04 原定 ≤2pp 的 precision 门禁没有达到。
4. **不能把 11–20 的回退当成结论**：只有 3 条样本；Stage 2 的 34 条会更稳。

## Stage 2 建议

- **先跑 group-only**（repair off）在 34 条固定子集上：
  - arm A：M-01 off（复用）；
  - arm B：group-only；
  - 3 轮 judge，成对 bootstrap。
- repair 只在以下情况再进 arm C：group-only 的回执覆盖不够、或 M-04 明确需要 no-issue 账本；不要默认带 repair。
- precision 需要单独治理：
  - confidence 阈值（当前 0.3）扫描；
  - 证据门更严 / 候选去重；
  - 目标改成“B 不低 + recall +5pp + precision 不低于 off −10pp”，而不是原来的 ≤2pp（否则会挡住所有有效改动）。
- 成本门禁：group-only 的 token 应显著低于 group+repair；先量再定上限。

## 产物

- `stage1-report.{json,md}`：质量、分档、成本、机制、逐样本
- `repair-contribution.json`：CR findings 的 GT 命中与 repair token
- `smoke-manifest.json`：10 条子集与基线
- `select_smoke.mjs` / `analyze_stage1.mjs` / `analyze_repair_contribution.mjs`

复现：

```bash
node bench/experiments/exp-multifile-recall-M03-stage1-20261124/select_smoke.mjs
# 外部 harness 跑 10 条，见 run log
node bench/experiments/exp-multifile-recall-M03-stage1-20261124/analyze_stage1.mjs
node bench/experiments/exp-multifile-recall-M03-stage1-20261124/analyze_repair_contribution.mjs
```

## 限制

- 单轮 judge；10 条 / 111 GT，逐条与分档都噪声大。
- 代码含未提交的 group wiring；M-01 基线在旧 commit，Stage 2 需要同 commit 的 off arm 或确认 group off 字节无变化。
- 实例并发 3 vs M-01 的 5；token 可比，墙钟不可直接比。
- 组内 repair 是 one-shot，不代表“主检视上下文内逐 hunk 回执”；若 Stage 2 需要更强枚举，仍需改 Phase 5/回执协议。
