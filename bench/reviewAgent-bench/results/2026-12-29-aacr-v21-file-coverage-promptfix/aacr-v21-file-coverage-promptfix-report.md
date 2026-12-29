# AACR v2.1 文件覆盖契约 + 软检查点 + 提示词收紧（target10 → 139 拼接）

- 日期：2026-12-29
- 代码：review-pi `fd43eca`（检索软检查点 + Phase 5 逐文件覆盖契约）、`060382d`（方向 2：收紧 `fileCoverage` 范围与测试基线 skip 口径）
- 评测集：`aacr_bench_v2_1_runnable.jsonl`（139 PR / 805 条 GT）；target10 子集 10 PR / 94 条 GT；其余 129 PR 用于和 target10 拼接完整 139 结果
- 模型：`tencent/deepseek-v4.1-flash`，并发 5；判官 `deepseek-v4-pro` 单轮
- 生成配置：`precision-neutral-scope`、`contextWindow=200000`、`testFiles.skip=true`、`limits.coverage.repair.enabled=true`、`limits.exploration.fileCoverage=enforce`（target10 与 139 拼接）、软检查点 `softMaxReadsPerFile=4` / `softCheckpointSearchCalls=8` / `softCheckpointToolCalls=24` / `softCheckpointMaxPerPhase=1`；`confidence.min=0`、`genericReview.suppress.rules=[]`、`findingSelection` 为 enforce 空阈值（原始生成口径，不用生产默认过滤）
- 运行目录（`work/` 为本地 gitignored 产物）：target10 promptfix 在 `work/aacr/results/v2_1/reviewpi/20261229-p-tool-coverage-target10-promptfix/`，其余 129 在 `work/aacr/results/v2_1/reviewpi/20261229-p-tool-coverage-rest129-promptfix/`，拼接结果在 `work/aacr/results/v2_1/reviewpi/20261229-p-tool-coverage-stitched-139/`

## 结果

### target10（10 PR / 94 GT）

| 轮次 | 配置 | P | R | B | findings / 命中 / GT | token | 工具调用 | not-reached hunk |
|---|---|---:|---:|---:|---|---:|---:|---:|
| R5 `checkpoint_r5` | 软检查点，未开 `fileCoverage` | 24.5 | 28.7 | 26.4 | 98 / 24 / 27 | 20.19M | 959 | 95 / 420 |
| R6 `coverage_r6` | + `fileCoverage=enforce` | 25.0 | 25.5 | 25.2 | 84 / 21 / 24 | 16.51M | 848 | 100 / 420 |
| R6-r2 `coverage_r6_r2` | 同 R6 配置重复一轮 | 30.2 | 30.9 | 30.5 | 86 / 26 / 29 | 15.79M | 845 | 98 / 420 |
| target10 promptfix | R6 + 方向 2 提示词收紧（`060382d`） | 25.5 | 33.0 | 28.8 | 106 / 27 / 31 | 18.32M | 962 | 101 / 420 |

- R6 与 R6-r2 同配置单轮 B 相差 5.3pp（25.2 对 30.5），target10 单轮波动大，不能用 R6 单轮判定质量回退。
- 方向 2 提示词把 `fileCoverage` 限定为本分片清单（不含 `otherFilesSummary`），并明确 `testFiles.skip=true` 只自动剔除代码识别的测试文件，清单里的 testdata / 测试基线仍属本遍范围、不得仅因路径跳过。target10 中 `skipped` 从 R6 的 10、R6-r2 的 14 降到 0；`unknown` 从 15 / 12 降到 8；`duplicate` 1；`retried` 1（timescale）；`stillMissing` 0；`invalid` 0。

### 完整 139 PR 拼接结果（target10 promptfix + rest129 promptfix）

- 状态：138 ok / 1 skipped（`dotnet__aspnetcore@2f372e8` no-reviewable-files）/ 0 failed，139 个实例齐全、无缺失/重复。
- 官方口径（未过滤）：**P 31.3 / R 36.0 / B 33.5**；855 条 findings、268 命中、覆盖 290/805 GT。
- 成本：总 token **87.96M**（新输入 9,068,730 + 输出 6,166,326 + 缓存读取 72,727,424；metrics 的 input 合计含缓存 81,796,154）；工具调用 **5257**；均时 199.9s。
- 覆盖账本：2100 hunk 中 `no-issue` 1043、`candidate` 641、`not-reached` **416（19.8%）**；83/138 个任务仍有未检视 hunk。
- `fileCoverage` 聚合（138 个 ok 任务全部有回执）：初始缺失 33，重试 10 个任务，`stillMissing` 0，`skipped` 0，`unknown` 8，`duplicate` 6，`invalid` 0。
- 覆盖补漏聚合：620 请求（失败 1）、送出 1501 hunk、覆盖 1085（其中 `no-issue` 1043 + 采纳 42 条 findings）；候选 281、采纳 42、拒绝 247；`skippedByBudget` 0；补漏输出 282,404 token（输入 987,090、缓存 204,288）。

### 与历史完整 139 轮次对照

| 轮次 | P | R | B | findings / 命中 / GT | token | 工具调用 |
|---|---:|---:|---:|---|---:|---:|
| 12-29 R1 neutral full | 31.7 | 38.8 | 34.9 | 904 / 287 / 312 | 106.71M | — |
| 12-29 R2 neutral r2 | 32.2 | 38.6 | 35.1 | 867 / 279 / 311 | 108.58M | 6665 |
| 12-29 R3 repair 关 | 30.8 | 34.7 | 32.6 | 814 / 251 / 279 | 104.25M | — |
| 12-29 R4 r3 tool-window | 32.1 | 38.6 | 35.1 | 873 / 280 / 311 | 106.86M | 6373 |
| OCR v1.14.13 | 32.7 | 33.3 | 33.0 | 721 / 236 / 268 | 189.79M | — |
| **本轮 139（未过滤）** | 31.3 | 36.0 | 33.5 | 855 / 268 / 290 | **87.96M** | **5257** |

- 成本相对 R4 工具窗口轮：token −17.7%、工具调用 −17.5%；相对 R2：token −19.0%。
- 质量相对 R4：P −0.9、R −2.6、B −1.6（相对 R2：P −0.9、R −2.6、B −1.6），仍是单轮结果，但已低于 R1–R4 的 34.9–35.1 B 区间；未过滤下略高于 OCR 33.0（+0.5 B），主要靠精确率领先、召回落后。

### 离线按生产默认过滤重算（不重跑 judge）

规则：`confidence >= 阈值` 保留；generic 抑制丢弃 `severity=="P3"` 且规范类别为 `可读性` / `可维护`（`可维护性` 归一为 `可维护`）。基于已有逐条 judge 匹配离线重算：

| 过滤 | findings / 命中 / GT | P | R | B | 移除条数（其中命中 / GT） |
|---|---|---:|---:|---:|---|
| 未过滤 | 855 / 268 / 290 | 31.3 | 36.0 | 33.5 | — |
| 仅 confidence ≥ 0.55 | 660 / 221 / 239 | 33.5 | 29.7 | 31.5 | 195（47 / 52） |
| 仅 generic 抑制 | 576 / 215 / 234 | 37.3 | 29.1 | 32.7 | 279（53 / 63） |
| **confidence ≥ 0.55 + generic 抑制** | 464 / 186 / 202 | 40.1 | 25.1 | 30.9 | 391（82 / 96） |
| 仅 confidence ≥ 0.6 | 553 / 194 / 211 | 35.1 | 26.2 | 30.0 | — |
| confidence ≥ 0.6 + generic 抑制 | 391 / 163 / 178 | 41.7 | 22.1 | 28.9 | — |

- 与历史轮同一套离线规则对比（confidence ≥ 0.55 + generic）：R1 38.5/25.3/30.6、R2 40.0/25.7/31.3、R3 40.4/23.2/29.5、R4 40.2/26.2/31.7、本轮 40.1/25.1/30.9；本轮精确率持平略升、召回和 B 略低。
- 与 OCR 对比：未过滤本轮 B 33.5 > OCR 33.0；按生产默认两类过滤后本轮 B 30.9 < OCR 33.0（P +7.4、R −8.2、B −2.1pp）。

## 覆盖与补漏分析

- target10 R6 诊断：补漏 125 请求（失败 1）、送出 353 hunk、覆盖 253（243 `no-issue` + 10 采纳），候选 77 / 采纳 10 / 拒绝 68，`skippedByBudget` 0；补漏 token 约 0.354M（占 R6 16.51M 的 2.1%）。剩余 not-reached 100 与送出未覆盖 100（no-signal 74 + budget 26）一致。
- `fileCoverage` 是模型自报回执，`reviewed` 不会自动把 hunk 标成 `no-issue`；实测 target10 的 not-reached 没有下降（95→100/98→101），完整 139 仍有 416/2100（19.8%）未检视。说明仅靠回执契约不能消除未检视 hunk。
- 结合历史归因（missed GT 中 candidate 未匹配是最大桶，占约 57%），当前优先级不是把 `reviewed` 直接当 `no-issue`，而是继续拆分 not-reached 的 no-signal / budget 成因并修正提示词与补漏语义。

## 结论与遗留

1. 软检查点 + 覆盖契约在成本上稳定有效：target10 工具调用 959→848/845，完整 139 token 与工具调用较 R4 降至 −17.7% / −17.5%。
2. 质量没有稳定增益：target10 同配置两轮 B 极差 5.3pp，完整 139 B 33.5 低于历史 R1–R4 的 34.9–35.1；需多轮复测后再判断。
3. 方向 2 提示词修复了未知文件污染和测试基线误 skip（target10 `skipped` 10/14→0、`unknown` 15/12→8），但 `fileCoverage` 仍未减少 not-reached hunk。
4. 生产默认的 confidence 0.55 + P3 可读性/可维护抑制会明显牺牲召回：离线重算 B 33.5→30.9，低于 OCR 33.0；是否保留这两个默认需要结合生产目标再定。
5. `limits.exploration.fileCoverage` 与软检查点默认仍为 off（软检查点默认值 0/0/0/1）；本次为实验配置验证，未转产品默认。qwen3.8-27b 的 reasoning effort 兼容问题仅分析、未实施。
6. target10 单轮方差大、每个配置至少三轮的验收标准尚未满足；完整 139 也只有单次拼接轮。剩余任务见 `.scratch/exp-review-quality/issues/RQ-10/ticket.md` 与 RQ-19。
