# exp-multifile-recall-M03-stage4-semantic-perfile-20261125

> 目的：同时验证两项改动——**OCR 式语义分组** + **单 pass 内逐文件枚举**。
> 结论（34 条，2 轮 judge）：B **30.7%** vs off 29.3（**+1.4pp**，95% CI −4.1~+7.5）、vs files5 28.5（+2.3pp）；6–10 **+10.3pp**、21+ +1.6pp，但 **11–20 仍 −4.0pp**。语义分组把 5 文件组从 55.2% 压到 13.7%，candidate 15.8%→17.3%，但没有修复 11–20；**不足以进默认**。10 条 smoke 的 +4.6pp 未在 34 条复现。

## 改动

### 1. 语义分组（`keyMode: "semantic"`）

- 新增 `packages/review-pi/src/run/semantic-group-planner.ts`：
  - 只把文件元信息（路径、+/- 行、hunk 数）发给一次 LLM 调用；
  - 返回 `{"groups":[{"label":"...","files":[下标...]}]}`；
  - 未分配文件各自成组；重复/越界下标丢弃；
  - 失败 / 非法 JSON / 无有效组 → 回落 `directory`，stderr 留一行原因。
- `planGroups` 新增可选 `keyResolver`：语义标签代替路径键，文件数/字符/组数上限不变。
- `prepareReview` 改为 async；`runReviewOutcome` await。语义调用失败不影响检视主链。
- 配置：`limits.group.keyMode = "semantic"`。

### 2. 单 pass 内逐文件枚举

- 新增 `limits.group.perFileEnumeration`（默认 false）。
- 多文件组在 Phase 5 追加「逐文件枚举」检查清单：列出每个文件及其 hunk 数，要求先逐文件检查、再输出 candidates；不拆会话、不改 Finding schema。
- 单文件组不追加（消息逐字节不变）。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M03-stage4-20261125` |
| 配置 | `benchmark-aacr-v2-group-semantic-perfile.jsonc` |
| 分组 | semantic / cap5 / maxGroupChars 120k / maxGroups 16 |
| 逐文件枚举 | on |
| repair | off |
| 样本 | 34 条冻结子集（6–10 13 / 11–20 17 / 21+ 4）/ 333 GT |
| judge | 分 9 块、每块独立进程、`JUDGE_CONCURRENCY=1`；round 1 + round 2 |
| 代码 | `742623b` + 未提交 group/semantic/per-file 改动 |
| 配置例外 | `typescript-go` 语义分组 19 组 > 16，使用 `benchmark-aacr-v2-group-semantic-perfile-maxg24.jsonc`（maxGroups=24）重跑；其余 33 条 maxGroups=16 |

## 34 条正式结果（2 轮 judge）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **Stage 4：semantic + perfile** | 29.6% | 32.0% | **30.7%** | 106.5 | 306.0 | 90.5 |
| files5（Stage 2） | 26.6% | 30.6% | **28.5%** | 102.0 | 346.0 | 92.0 |
| off（Stage 2） | 46.1% | 21.5% | **29.3%** | 71.7 | 131.0 | 60.3 |

- ΔB vs off **+1.4pp**，95% CI **−4.1 ~ +7.5pp**；ΔR +10.5pp、ΔP −16.5pp。
- ΔB vs files5 **+2.3pp**，95% CI −2.0 ~ +7.0pp。
- 分档：

| 档位 | 样本 | Stage 4 B | files5 B | off B | ΔB vs off | ΔB vs files5 | candidate | 5 文件组 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 6–10 | 13 | **40.3%** | 35.5% | 30.0% | **+10.3pp** | +4.8pp | 23.5% | 3/41 |
| 11–20 | 17 | **25.6%** | 23.6% | 29.6% | **−4.0pp** | +2.0pp | 16.4% | 13/87 |
| 21+ | 4 | 28.4% | 29.1% | 26.9% | +1.6pp | −0.7pp | 13.5% | 7/40 |

### 机制与成本

| 指标 | Stage 4 | files5 | 变化 |
|---|---:|---:|---:|
| 组数 / 均值 | 168 / 4.94 | 136 / 4.00 | +24% |
| 组大小 | 1:29 / 2:43 / 3:36 / 4:37 / 5:23 | 5 文件组 70 | 5 文件组 55.2%→13.7% |
| candidate hunk | 17.3% | 15.8% | +1.5pp |
| not-reached hunk | 82.7% | 84.2% | −1.5pp |
| tools / 文件 | 10.94 | 9.42 | +16% |
| findings | 306 | 346 | −12% |
| ±2 行重复 | 41 | 91 | −55% |
| 非缓存 token | 8,004,567 | 6,933,410 | +15% |
| 总 token | 107,470,807 | 98,703,650 | +9% |
| 耗时求和 | 12,572s | 10,815s | +16% |

### 11–20 的负样本与正样本

| 实例 | ΔB vs off | candidate | 组数（大小） |
|---|---:|---:|---|
| openai/codex | **−38.1pp** | 8.2% | 4（4,3,2,4） |
| facebook/react | **−31.4pp** | 10.3% | 3（2,5,4） |
| mpv ff45a81 | −19.2pp | 33.3% | 4（4,4,4,2） |
| ComfyUI 4dcd698 | −15.4pp | 20.0% | 5（4,2,5,1,1） |
| browser-use | −13.3pp | 35.3% | 4（2,5,3,1） |
| elasticsearch | −8.9pp | 14.3% | 4（2,2,4,4） |
| appwrite | **+15.7pp** | 50.0% | 6（1,1,2,4,5,1） |
| unionlabs | **+25.3pp** | 11.1% | 5（5,4,4,1,1） |
| svelte | **+20.0pp** | 25.0% | 5（4,3,3,3,3） |

- 11–20 不是整体“组太大”：13/87 个组仍是 5 文件，但负样本组多为 3–4 文件；codex/react 的 candidate 只有 8–10%，是“没看/没报”而不是 precision 问题。
- 语义分组对 FreeCAD 这类文件多但语义集中的样本明显有效（B 64.0，files5 为 0），但不能覆盖所有 11–20 样本。
- 零模型归因（[cause-11-20.md](cause-11-20.md)）：Stage 4 读文件率 89.1%，11–20 的 125 条漏检里，未读文件只有 4 条（3.2%）；**78 条（62.4%）是读了但 hunk `not-reached`**，43 条（34.4%）是 candidate 但没报。瓶颈是 hunk 没有进入候选，不是文件没读。

### candidate 未报归因（[candidate-miss-report.md](candidate-miss-report.md)）

- 只看 status=candidate 的 hunk：198 个；含 GT 的 105 个，其中 70 个仍有未报 GT。
- candidate hunk 内 GT 190，覆盖 90（47.4%）；findings 298，平均 **1.51 条/candidate hunk**。
- **93/198（47.0%）的 candidate hunk 没有 GT**：候选产出有相当一部分落在 GT 之外。
- 100 条未报 GT 的分类：
  - 57%：命中了一部分 GT，仍漏其他（partial-single 24 + partial-multiple 33）
  - 43%：finding 与该 hunk 的 GT 完全不对应（none-match-single 29 + none-match-multiple 14）
- 抽查 none-match：模型常在同一 hunk 报了另一个问题（例如 gemini-cli 的 `mcp-client.ts#8` 报 490 行、GT 在 513–541 行；react `ReactFiberBeginWork.js#2` 报 881/891 行、GT 在 871 行）。
- 下一步不是 no-issue 回执；要么做“同一 hunk 多根因枚举”覆盖 57% partial，要么先治理 candidate 选择/范围（47% 无 GT hunk + 43% none-match）。

### ±2 行去重重放

| 轮次 | 形态 | P | R | B | 意见数 | ΔB |
|---|---|---:|---:|---:|---:|---:|
| round 1 | 未过滤 | 28.8% | 31.2% | 29.9% | 306 | — |
| round 1 | ±2 行 severity 优先 | 30.5% | 29.1% | 29.8% | 266 | −0.2pp |
| round 2 | 未过滤 | 30.4% | 32.7% | 31.5% | 306 | — |
| round 2 | ±2 行 severity 优先 | 33.1% | 31.2% | 32.1% | 266 | +0.6pp |

- 去重收益不稳定（−0.2 / +0.6），远小于 Stage 2 files5 的 +4.3pp；语义分组已把重复候选从 91 降到 41，去重不再是主要杠杆。

### 判读

1. **不满足 M-03 门禁**：6+ 子集 B 只 +1.4pp 且 CI 跨 0；11–20 仍 −4.0pp。
2. **优于 files5 但不显著**：+2.3pp，CI −2.0~+7.0；说明语义分组比 directory 更紧，但没改变质量层级。
3. **机制目标达成、质量目标未达成**：5 文件组 55.2%→13.7%、candidate +1.5pp、重复 −55%，但 11–20 candidate 只有 16.4%，不足以翻盘。
4. **不进默认**：继续调分组/去重没有足够收益；下一步应转向 M-04 的逐 hunk 覆盖纪律，或对大 MR 的 review 预算做结构性改造。

## 10 条 smoke（先行）

run-id `exp-multifile-recall-M03-stage4-semantic-perfile-20261125`（数据集 `iterF91-multifile10-smoke`），单轮 judge，配置同上。

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **Stage 4：semantic + per-file** | 30.8% | 35.1% | **32.8%** | 39 | 117 | 36 |
| off（同 10 条） | 48.7% | 19.8% | 28.2% | 22 | 39 | 19 |
| Stage 1：group+repair（参考） | 27.7% | 36.9% | 31.6% | 41 | 141 | 39 |

- ΔB vs off **+4.6pp**；ΔR +15.3pp；ΔP −17.9pp。
- ΔB vs Stage 1 group+repair **+1.2pp**；findings 更少（117 vs 141）、precision 更高（30.8 vs 27.7）、token 更低（3.52M vs 3.67M）。
- 分档：21+ **+5.5pp**；11–20 **0.0pp**（Stage 1 是 −3.8pp）；6–10 **+13.7pp**。

## 机制（10 条 smoke）

| 指标 | Stage 4 | Stage 1（group+repair） |
|---|---:|---:|
| 组数 | 67 | 58 |
| 组大小分布 | 1:11 / 2:15 / 3:12 / 4:25 / 5:4 | — |
| candidate hunk | 23.6% | 24.4% |
| not-reached hunk | 76.4% | 17.3% |
| tools / 文件 | 13.82 | 11.09 |
| findings | 117 | 141 |
| ±2 行重复 | 16 | — |
| 非缓存 token | 3,518,660 | 3,669,035 |
| 缓存读 | 51,426,688 | 38,679,680 |
| 耗时求和 | 4,689s | 6,012s |

- 语义分组的实际组大小：1–2 文件 26/67，3–4 文件 37/67，5 文件仅 4/67；directory 同批是 55% 的 5 文件组。
- `not-reached` 高是因为 repair off，不能与 Stage 1 的 no-issue 回执直接比；candidate 率才是主检视覆盖。

## 逐样本（10 条 smoke）

| 实例 | 档位 | 组数（大小） | Stage 4 P/R/B | off P/R/B | ΔB |
|---|---|---|---:|---|---:|
| ollama | 21+ | 7（4,2,3,3,3,4,4） | 16.7 / 9.1 / 11.8 | 50.0 / 18.2 / 26.7 | −14.9pp |
| browser-use | 11–20 | 4（4,5,1,1） | 12.5 / 100 / 22.2 | 20.0 / 100 / 33.3 | −11.1pp |
| Checkmate | 11–20 | 7（1,3,1,2,3,3,3） | 33.3 / 36.0 / 34.6 | 62.5 / 28.0 / 38.7 | −4.1pp |
| ComfyUI | 6–10 | 4（2,4,1,2） | 50.0 / 66.7 / 57.1 | 50.0 / 66.7 / 57.1 | 0.0pp |
| lvgl | 21+ | 11（3,3,2,3,3,2,2,4,4,5,4） | 40.0 / 52.4 / 45.4 | 75.0 / 28.6 / 41.4 | +4.0pp |
| appwrite | 11–20 | 6（1,2,2,4,4,1） | 40.0 / 23.5 / 29.6 | 66.7 / 11.8 / 20.0 | +9.6pp |
| gofr 2c | 21+ | 6（4,4,4,4,5,2） | 7.7 / 16.7 / 10.5 | 0 / 0 / 0 | +10.5pp |
| typescript-go | 21+ | 16（5,2,1,1,2,4,2,4,4,4,4,4,4,4,4,4） | 36.4 / 26.7 / 30.8 | 33.3 / 6.7 / 11.1 | +19.7pp |
| alibaba | 6–10 | 3（1,2,3） | 50.0 / 50.0 / 50.0 | 100 / 12.5 / 22.2 | +27.8pp |
| gofr c1 | 6–10 | 3（4,1,2） | 20.0 / 50.0 / 28.6 | 0 / 0 / 0 | +28.6pp |

## smoke 为什么偏乐观

1. 10 条 smoke 的 off 基线只有 B 28.2，34 条 off 是 29.3；smoke 的 off 样本恰好偏弱。
2. smoke 的 11–20 只有 3 条，且不含 codex/react/mpv 这类强负样本；34 条里 11–20 有 17 条，负样本权重高得多。
3. smoke 的 candidate 23.6% 明显高于 34 条的 17.3%；小样本下逐文件枚举看起来更有效。
4. 结论：**10 条 smoke 只能筛方向，不能作为 Go/No-Go 依据**；Stage 4 的 34 条结果才是正式口径。

## 测试

- 全量 `review-pi` 测试：**1272 passed / 1 skipped**（112 files）。
- typecheck / build 通过。
- 新增 `semantic-group-planner.test.ts` + group-planner/phase/config 测试。

## 下一步

- **不进默认**：语义分组 + 逐文件枚举不满足 M-03 门禁，不做 91 条全量回归，也不产品化。
- 保留两项能力作为后续实验基础：`keyMode=semantic` 与 `perFileEnumeration` 仍默认 off，不改变产品行为。
- 11–20 的下一步不是继续调分组，而是 M-04：逐 hunk 的 candidate/no-issue 回执，或对大 MR 的 review 预算/工具预算做结构性改造。
- 产品化前必须解决：语义分组超 `maxGroups` 时不能直接拒跑，应在分组层合并小组或回落 directory，并把 `source/labels/fallback` 写入审计。
