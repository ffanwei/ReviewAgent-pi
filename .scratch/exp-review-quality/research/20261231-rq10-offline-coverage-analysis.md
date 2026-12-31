# RQ-10 离线覆盖/成本分析（2026-12-31）

数据：2026-12-30 官方 DeepSeek flash AACR v2.1 full139 连续三轮（138 ok / 1 skipped），judge metrics 为 unfiltered deepseek-v4-pro。纯离线重放 audits + diffs，不调用模型或 judge。

口径：覆盖状态来自各任务 aggregate audit 的 `coverage.files[].hunks`；diff hunk 文本从 `.reviewpi/diff/<iid>.diff` 解析并与覆盖率 hunk 下标对齐（0 个文件对齐失败）；GT 按 `reference_comments` 的 `path + from_line` 精确落在 hunk 新侧行区间映射，未落在 hunk 记 `out_of_hunk`。`not-reached` 细分：`budget + reason=coverage repair request cap` → repair-cap；`budget` 无 reason → 发送后有 TOOL_BUDGET_EXHAUSTED 标记但无回执；`no-signal` → 发送后无有效回执。

## 1. 三轮覆盖基线（合计 / 每轮）

| 指标 | 合计 | r1 | r2 | r3 |
|---|---:|---:|---:|---:|
| 任务数 | 414 | 138 | 138 | 138 |
| hunk 总数 | 6300 | 2100 | 2100 | 2100 |
| candidate（main） | 1798 | 603 | 587 | 608 |
| candidate（repair） | 113 | 40 | 38 | 35 |
| no-issue（repair 回执） | 3211 | 1087 | 1060 | 1064 |
| not-reached 合计 | 1178 | 370 | 415 | 393 |
|   ├ no-signal（已发无有效回执） | 838 | 255 | 307 | 276 |
|   ├ budget 无回执（含 TOOL_BUDGET 标记） | 142 | 50 | 40 | 52 |
|   └ repair-cap（预算跳过） | 198 | 65 | 68 | 65 |
| 文件总数 | 2499 | 833 | 833 | 833 |
| 全部 hunk not-reached 的文件 | 256 | 90 | 82 | 84 |
| 至少一个 hunk not-reached 的文件 | 605 | 201 | 203 | 201 |

## 2. 当前 coverage.repair 实际活动与成本（三轮合计）

| 指标 | 合计 | r1 | r2 | r3 |
|---|---:|---:|---:|---:|
| 补漏请求 requests | 1944 | 654 | 654 | 636 |
| 失败请求 failedRequests | 46 | 11 | 18 | 17 |
| 发送 hunk hunksSent | 4304 | 1432 | 1445 | 1427 |
| 覆盖 hunk hunksCovered | 3324 | 1127 | 1098 | 1099 |
| no-issue 回执 | 3211 | 1087 | 1060 | 1064 |
| 候选 candidates | 633 | 223 | 202 | 208 |
| 采纳 acceptedFindings | 113 | 40 | 38 | 35 |
| 拒绝 rejectedCandidates | 566 | 194 | 183 | 189 |
| 预算跳过 skippedByBudget | 198 | 65 | 68 | 65 |
| 补漏+验证 input tokens | 1681595 | 681475 | 509859 | 490261 |
| 补漏+验证 output tokens | 889447 | 293554 | 299273 | 296620 |
| 补漏+验证 cacheRead tokens | 1980850 | 572032 | 700641 | 708177 |

## 3. 参考意见 GT 的 hunk 状态（三轮合计 / 每轮）

| 指标 | 合计 | r1 | r2 | r3 |
|---|---:|---:|---:|---:|
| GT（metrics comments） | 2412 | 804 | 804 | 804 |
|   ├ 在 candidate hunk | 1719 | 570 | 568 | 581 |
|   ├ 在 no-issue hunk | 348 | 118 | 121 | 109 |
|   ├ 在 not-reached hunk | 255 | 86 | 85 | 84 |
|   │  ├ no-signal | 206 | 71 | 69 | 66 |
|   │  ├ budget 无回执 | 26 | 8 | 8 | 10 |
|   │  ├ repair-cap | 23 | 7 | 8 | 8 |
|   │  ├ 其中已被 judge 判覆盖（其他位置命中） | 19 | 3 | 10 | 6 |
|   │  └ 未被覆盖（潜在新增上限） | 236 | 83 | 75 | 78 |
|   └ out_of_hunk / 无行号 | 90 | 30 | 30 | 30 |

### 3.1 潜在新增 GT 最高的任务（三轮合计；未覆盖 GT 所在 hunk 为 not-reached）

| 任务 | GT 总数(三轮) | not-reached GT | 未被覆盖 GT | repair-cap GT | 每轮未覆盖 GT (r1/r2/r3) |
|---|---:|---:|---:|---:|---|
| timescale__timescaledb@f84194c | 30 | 17 | 17 | 0 | 5/7/5 |
| ClickHouse__ClickHouse@40a4654 | 27 | 11 | 11 | 0 | 6/2/3 |
| microsoft__typescript-go@b970689 | 42 | 12 | 11 | 2 | 4/3/4 |
| FreeCAD__FreeCAD@eb761fd | 39 | 10 | 10 | 2 | 2/5/3 |
| ollama__ollama@2ed14f2 | 39 | 11 | 10 | 0 | 3/0/7 |
| ollama__ollama@b6002f6 | 33 | 10 | 10 | 3 | 1/6/3 |
| FreeCAD__FreeCAD@a050e42 | 39 | 9 | 9 | 5 | 4/2/3 |
| keycloak__keycloak@04ad5d5 | 39 | 9 | 9 | 0 | 3/3/3 |
| FreeCAD__FreeCAD@699b45c | 39 | 10 | 8 | 0 | 6/2/0 |
| electron__electron@6084595 | 12 | 8 | 8 | 0 | 2/3/3 |
| lvgl__lvgl@e526b2a | 63 | 11 | 8 | 9 | 3/2/3 |
| mudler__LocalAI@e466450 | 54 | 8 | 8 | 0 | 6/0/2 |
| bluewave-labs__Checkmate@32b54dd | 66 | 7 | 7 | 0 | 2/4/1 |
| elastic__elasticsearch@e355340 | 15 | 7 | 7 | 0 | 3/3/1 |
| FreeCAD__FreeCAD@870d7f5 | 84 | 6 | 5 | 0 | 4/1/0 |

## 4. 批量 Sweep 离线仿真（三轮合计，按 diff hunk 文本长度）

说明：初始 Sweep 目标为所有没有 `main` candidate 回执的 hunk（等价于主检视后的 not-reached 集合）；旧补漏实际只发送其中一部分并受每 shard 8 请求上限。仿真按当前 `planCoverageRepairUnits` 的逐文件装箱逻辑复现 per-file 请求数；`交叉文件` 为跨文件贪心装箱。follow-up 请求按“单元内至少一个 hunk 缺失回执”的二项模型估算（p 由历史 baseline 额外请求反推）；token 由 per-task 实际 usage 对 (requests, sent chars) 的 OLS 拟合估算，均为近似值；baseline 行是拟合回代而非独立验证。

| 配置 | 初始请求 | 发送 hunk | 跳过 hunk | 估算 follow-up 请求 | 估算总请求（含 follow-up） | 估算 input tokens | 估算 output tokens | 估算 cacheRead | 估算总 tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline_old_12_24_cap8 | 1816 | 4304 | 198 | 128.0 | 1944 | 1,681,595 | 889,447 | 1,980,850 | 4,551,892 |
| new_12_24_cap8 | 1816 | 4304 | 198 | 128.0 | 1944 | 1,681,595 | 889,447 | 1,980,850 | 4,551,892 |
| new_12_24_unlimited | 1867 | 4502 | 0 | 133.6 | 2001 | 1,747,967 | 924,281 | 2,049,054 | 4,721,302 |
| new_12_36_unlimited | 1867 | 4502 | 0 | 133.6 | 2001 | 1,747,967 | 924,281 | 2,049,054 | 4,721,302 |
| new_24_48_unlimited | 1828 | 4502 | 0 | 131.2 | 1959 | 1,741,590 | 916,257 | 2,015,670 | 4,673,517 |
| new_12_36_unlimited_crossfile | 587 | 4502 | 0 | 123.5 | 710 | 1,532,991 | 667,591 | 1,002,977 | 3,203,559 |

- 历史实际补漏请求 1944、发送 hunk 4304、覆盖 hunk 3324；baseline 仿真初始请求 1816 与历史发送 hunk 对齐，实际额外请求（follow-up/重试）约 128 次（7.0%）；按“每 hunk 缺失回执概率”反推 p≈3.15% 用于新配置估算。
- 拟合 R²：{'inputTokens': 0.773, 'outputTokens': 0.7948, 'cacheReadTokens': 0.9292}；模型含 intercept + actual_requests + simulated_initial_chars。
- 历史实际补漏+验证 token 合计≈4,551,892，占同一三轮 run total token（input+output+cacheRead）≈84,656,676 的 5.4%。

## 5. 结论与未决项

- 当前 coverage.repair 实际上已经处理了绝大多数非 candidate hunk：三轮初始待检集合 = 所有非 main candidate hunk；旧补漏发送量与仿真初始量一致（发送 hunk 与预算跳过均对齐），说明“新机制”的主要增量不是把所有 hunk 重新跑一遍，而是补齐 cap 跳过的 hunk、缺失回执重试与升级路径。
- 初始目标集合中，旧补漏已经用 no-issue 回执关闭大部分；剩余 `not-reached` 的三类原因（no-signal/budget 无回执/repair-cap）中，repair-cap 三轮合计 198 个 hunk，属于确定可先补的缺口；no-signal/budget 无回执合计 980 个 hunk，来自模型省略或被候选门/验证器拒绝，需新回执语义与独立验证才能区分。
- GT 上限：三轮 GT 中仍有约 255 条（86/85/84）落在 not-reached hunk；其中 19 条已被其他位置 judge 命中，236 条未被覆盖，是新机制理论新增召回上限（平均 78.7 条/轮，对 805 GT 召回上限约 +9.8pp；前提是 Sweep 全部找到且不引入新 FP，不能当作期望收益）。主要集中任务见 3.1，可用于 target12/小样本选 PR。
- 候选拒绝口径：三轮补漏产生 633 个候选，其中 566 个被拒绝（89.4%）；新状态机应把这类 hunk 记为 `candidate-rejected`（已检视、未采纳），而不是继续落到 not-reached。审计只保留任务级 rejectedCandidates，无法离线精确归属到 hunk/GT。
- 预算与成本：当前补漏+验证 token 合计 4.55M，占三轮 run 总 token 的 5.4%。按 12/36k 无 cap 的逐文件装箱估算总请求 ~2001（vs 实际 1944）、总 token ~4.72M（+3.7%）；12/24k 与 12/36k 结果几乎相同（字符上限不是瓶颈），24/48k 也只降到 ~1959 请求。真正的效率杠杆是跨文件装箱：初始请求 1867→587（−68.6%），估算总请求 ~710、总 token ~3.20M（−29.6%），需要改 parser/单元模型以支持跨文件 hunk 与文件路径校验。**尚未计入 `needs-context` 升级成本与候选验证成本变化**，这是纯离线分析无法确定的部分，需用 target12 小样本实测校准。
- 下一步：先选定 Sweep 配置（建议 12/36k 或 12/24k 及 per-run 预算上限），补 target12 多轮真实运行，观察 `invalid/omitted/failed/repair-cap`、`needs-context` 比例与翻转率，再决定是否替换现有 coverageRepair。
