# exp-multifile-recall-M07-stage1-20261126

> 目的：把 not-reached 定向复核放进 Phase 5 后、Phase 6 前，利用同会话上下文与工具，只补 candidate。
> 结论：**未过预注册门禁（选中 GT 覆盖 37.7% < 45%）**；但质量门禁通过（B +2.3pp、P −1.8pp、R +2.7pp），新增候选少而准（4 条 / 3 条命中）。瓶颈从“检出”变成了“选中覆盖上限”，可考虑 Stage 2 提高选择比例；暂不跑 34/91。

## 改动

- 新增 `limits.coverage.notReachedRecheck`，默认 `false`：
  - `topFraction` 默认 0.3；
  - `maxHunks` 默认 20。
- 位置：Phase 5 主候选解析后、Phase 6 验证指令前，同会话追加一次 follow-up。
- 选择：用本遍账本 + 当前轮候选 + 已接受 findings 做乐观回填，剩余 `not-reached` 按 hunk 跨度降序，取 top 30%。
- 消息：列出目标 hunk（file / hunk / 新侧 / 旧侧），允许 `review_get_file` / `review_get_symbol` / `review_search_code`，只收新增 candidate，不接受 no-issue。
- 合并：新增候选并入本轮，主候选不丢；每个 round 最多一次。
- 审计：`RunAudit.notReachedRecheck`（rounds / targetedHunks / candidates / addedCandidates / targets）。
- 测试：`not-reached-recheck.test.ts` 3 条；config 默认/覆盖；`review-run.test.ts` 全链审计。全量 1302 passed / 1 skipped。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M07-stage1-20261126` |
| 数据集 | `iterF91-multifile10-smoke`（10 条） |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m07-recheck.jsonc`（当前默认 + 该开关） |
| 参数 | topFraction 0.3 / maxHunks 20 |
| 实例并发 | 5 |
| judge | 单轮，默认并发 |
| 结果目录 | `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M07-stage1-20261126` |

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **M-07 inline recheck** | 46.9% | 22.5% | **30.4%** | 25/111 | 49 | 23 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22/111 | 39 | 19 |

- ΔB **+2.3pp**，ΔR **+2.7pp**，ΔP **−1.8pp**。
- P 回退在 ≤2pp 门禁内，B 高于 off；这是目前 smoke 里质量门禁表现最好的一版。

## 复核机制

| 指标 | 值 |
|---|---:|
| 复核轮次 | 10 |
| 目标 hunk | 93 |
| 目标含 GT | 18 |
| 目标 precision | 19.4% |
| 复核前 not-reached GT | 69 |
| 目标内 GT | 26 |
| 目标 GT 覆盖 | **37.7%**（要求 ≥45%） |
| 目标 GT 最终命中 | 3 |
| 目标 GT 检出率 | 11.5% |
| 复核原始候选 | 4 |
| 合并新增候选 | 4 |

关键判读：

- 目标 GT 覆盖 37.7%，与 M-06 的 38.9% 几乎一样；**同会话/工具没有扩大选中集合**。
- 目标 GT 检出率 11.5%，与 M-06 的 10.7% 几乎一样；**工具和上下文没有显著提高 hunk 级检出**。
- 但新增候选 4 条中 3 条命中目标 GT（75%），远高于 M-06 的 3/10；**“少而准”是这版的真实变化**。
- 由于选中集合只覆盖 37.7% 的 not-reached GT，即使把目标内 GT 全部检出，也达不到 45% 门禁；**上限被选择比例卡住**。

## 成本

| 指标 | M-07 | off | 变化 |
|---|---:|---:|---:|
| findings | 49 | 39 | +10 |
| ±2 行重复 | 1 | 0 | +1 |
| 工具调用 | 410 | 314 | +96 |
| 非缓存 token | 698,473 | 606,642 | +91,831（+15%） |
| 总 token | 14,275,305 | 8,274,098 | +6,001,207（+72%） |
| 耗时求和 | 2,879s | 2,000s | +879s（+44%） |

- 非缓存增量只有 15%，但总 token +72%，说明额外 turn 主要增加缓存读/上下文重放。
- 新增 4 条候选换 3 条 covered GT；从“每 covered GT 的成本”看，比 M-06 好很多。

## 分档

| 档位 | 样本 | M-07 P/R/B | off P/R/B | ΔB | findings |
|---|---:|---|---|---:|---:|
| 21+ | 4 | 41.7 / 20.8 / 27.7% | 47.4 / 17.0 / 25.0% | +2.7pp | 24 |
| 11–20 | 3 | 43.8 / 16.3 / **23.7%** | 50.0 / 23.3 / **31.7%** | **−8.0pp** | 16 |
| 6–10 | 3 | 66.7 / 46.7 / 54.9% | 50.0 / 20.0 / 28.6% | +26.3pp | 9 |

- 11–20 仍回退，和之前所有形态一致；6–10 的提升由小样本拉动。
- 21+ 是唯一略有正收益的档，但只有 4 条。

## 判读

1. **质量门禁通过**：B +2.3、P −1.8、R +2.7；比 M-06（B −1.1、P −9.8）明显好。
2. **预注册机制门禁失败**：选中 GT 覆盖 37.7% < 45%。
3. **工具/上下文假设没有得到支持**：检出率 11.5% ≈ M-06 10.7%；新增候选少而准，但没有扩大覆盖。
4. **上限在选择**：30% 的目标集合只覆盖 37.7% 的 not-reached GT，45% 门禁在当前选择比例下不可达。
5. **不跑 34/91**：按 ticket 门禁，Stage 1 为 No-Go。

## 下一步建议

Stage 2 的唯一明确杠杆是**提高选择比例**，而不是继续改 prompt/工具：

- 试 `topFraction=0.5`、`maxHunks=40` 的 10 条 smoke；
- 预期目标覆盖可从 37.7% 提到约 55–60%；
- 成本约再 +20–30% 非缓存、总 token 更高；
- 若 50% 仍达不到 45% 覆盖，说明这批 10 条子集的排序信号本身不足，M-07 应直接收口。

在用户确认前不跑 Stage 2，也不跑 34/91。

## 证据

- `analyze_m07_stage1.mjs` → `m07-stage1-report.{json,md}`
- `run.log`（review + judge）
- 逐样本产物在仓外结果目录。
