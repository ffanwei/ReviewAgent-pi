# M-10 一次 91 条：6–10 路由分组 + repair（均衡档）

- Status: `DROPPED`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

只有一次 91 条机会，目标是**均衡 P/R（B 最大）**。按已有分档证据，把两个正期望杠杆叠上：

1. **只对变更文件数 6–10 的 MR 启用语义分组 + 逐文件枚举**；
2. **全局开启 `coverage.repair`**。

其余实验能力全部关闭。

## 方案

| 项 | 值 |
|---|---|
| 文件数路由 | 1–5 baseline；**6–10 semantic group + perFileEnumeration**；11–20 baseline；21+ baseline |
| 分组参数 | `maxFilesPerGroup=5`、`maxGroupChars=120000`、`maxGroups=24` |
| repair | `coverage.repair.enabled=true`，默认 `maxRequests=8` / `maxChars=24000` / `maxHunksPerRequest=6` |
| 其他开关 | `notReachedTopK=false`、`notReachedRecheck=false`、`allowNoIssue=false`、`hunkEnumeration=false`、`multiRootCauseEnumeration=false`、`candidateHunkEnumeration=false` |
| 基础默认 | `confidence.min=0.3`、`evidence.mode=warn`、`stageCompression=off`、`retrieval` 全 0、`split` 开、`findingScope.enabled=false` |
| 实例并发 | 5 |
| judge | 3 轮；同时用 3 轮重评 M-01 基线输出 |

## 依据

34 条 6+ 子集（2 轮 judge）：

| 档位 | 策略 | P | R | B |
|---|---|---:|---:|---:|
| 6–10 | baseline | 43.8 | 22.9 | 30.0 |
| **6–10** | **Stage 4 语义分组** | **39.7** | **41.0** | **40.3** |
| 11–20 | baseline | 46.4 | 21.7 | 29.6 |
| 11–20 | Stage 4 | 23.8 | 27.7 | 25.6 |
| 21+ | baseline | 50.9 | 18.2 | 26.9 |
| 21+ | Stage 4 | 28.6 | 28.3 | 28.4 |

反事实路由模拟（34 条）：

| 策略 | P | R | B |
|---|---:|---:|---:|
| baseline all | 46.1 | 21.5 | 29.3 |
| **只 6–10 分组** | **43.2** | **27.2** | **33.4** |
| 全量分组 | 29.6 | 32.0 | 30.7 |

repair 的 91 证据：v3 B29.8 vs M-01 28.5（+1.3，混杂）；F-08b 20 条 B +3.65（CI 跨 0）；91 条上 repair 占 37.7% 非缓存，直接命中 9 条 GT。误报效率约 4.2 FP/GT，低于 6–10 分组的 1.66。

## 预期

| 配置 | 预期 P | 预期 R | 预期 B |
|---|---:|---:|---:|
| baseline M-01 | 39.6 | 22.3 | 28.5 |
| 只 6–10 路由 | 38–39 | 23–24 | 30.0–30.5 |
| **6–10 路由 + repair** | **36–38** | **24–26** | **30.5–31.5** |
| OCR（参考） | 31.3 | 36.9 | 33.9 |

## 预注册门禁

1. B ≥ 29.5（baseline 28.5 +1.0）；
2. P ≥ 36（回退 ≤3.6pp）；
3. 6–10 档 B ≥ 35；
4. 11–20 与 1–5 档相对 baseline 变化在 ±1pp 内；
5. repair 的 no-issue 数 / 埋 GT 作为观测项；若明显异常，下次改 candidate-only。

## 风险

- 6–10 路由是 34 条模拟，未在 91 上实际跑过；13 条样本可能外推失败。
- repair 与分组无干净交互证据；M-03 Stage 1 group+repair 未优于 Stage 4 group-only。
- repair 的 no-issue 会写账本，可能埋 GT；这是本次最大不确定性。
- 结果不可归因：赢了不知道是路由还是 repair。
- 语义分组每例多一次 LLM 调用；`maxGroups=24` 避免超限拒跑。

## 不做

- 不改默认；
- 不跑 21+ 分组；
- 不跑 no-issue 验证器；
- 不叠加 ±2 去重 / 测试类过滤。

## 结果

- 91/91 完成；judge round 1，对照同日重评的 M-01 round 1。
- 总表：M-10 P **34.9** / R **23.6** / B **28.2**；M-01 P 41.8 / R 23.6 / B 30.2；ΔP −6.9pp、ΔR 0、ΔB −2.0pp（bootstrap ΔB [−5.8, +2.2]）。
- 分档：1–5 B −0.9pp；6–10 B **31.9**（P 31.4 / R 32.4，covered 24→34）；11–20 B −3.4pp（R 21.1→18.3）；21+ R 20.8→11.3。
- 路由机械正确：6–10 的 13 条全部分组，1–5 / 11–20 / 21+ 全部未分组。
- 成本：非缓存 **7.64M**（M-01 4.62M，+65%）；总 token 67.3M；repair **2.40M**（主体 2.09M + 独立验证 0.31M）。repair 411 请求 / 验证 115 请求 / 808 hunk / 24 accepted。
- 门禁：B ≥29.5 FAIL、P ≥36 FAIL、6–10 B ≥35 FAIL、11–20 ±1pp FAIL；仅 1–5 ±1pp PASS。
- 归因（按 covered GT 隔离）：6–10 净 +8（分组，含 run 波动）；repair +13；1–5 −2、11–20 −14、21+ −5 为主检视 run 间波动；合计净 0。repair 不是净覆盖 0，它贡献了 13 GT（1–5 +2、6–10 +2、11–20 +9），只是被其他档的 −21 抵消。
- repair-off 静态预估：去掉 24 条 repair-origin findings 后 P35.0 / R21.4 / B26.6（covered 126），比 repair on 低 1.6pp；省 2.40M 非缓存（−31.4%）。
- 新增量形态：M-10 347 findings vs M-01 280，+67 条只 +4 命中（边际 6%）；6–10 内 +54 findings / +10 GT（18.5%/条），其中 P1 +5 条命中 +4（80%）、P2 +31 只 +5（16%）、P3 +18 只 +2（11%）。
- 结论：**No-Go，DROPPED**。“6–10 分组 + 全局 repair”的一次性叠加没有跑赢同日基线；但隔离后分组净 +8、repair +13，机制本身是正向的，整臂净 0 来自其他档主检视的 −21 GT run 间波动。
