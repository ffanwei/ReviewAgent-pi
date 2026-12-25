# CRB precision · `precision-confidence` 实验结果归档（2026-12-22）

> 生成模型：`tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`，skip=true，1 rep）。
> 基准：CRB offline 50 PR / 173 golden（strict 139 / core 158 / all 173；β=2）。
> 判官：`deepseek-v4-pro` 单判官、官方 offline 管线（step2 抽取 → step2_5 去重 → step3 匹配 → `analysis/score_profiles.py --all-profiles --beta 2`）。
> 实验口径：`priorityExperiment=precision-confidence`，`reviewPriority.mr=precision`，读取 `reviews_all` 全量 findings（未经 confidence / severity / genericReview 呈现层过滤）。
> 汇总数字：`crb-precision-confidence-summary.json`；precision 基线原始归档：`results/2026-12-19-crb-tier-dsv41/`。

## 0. 结论摘要

1. **仅改 confidence 概念/刻度，在 P 档没有任何收益**：相对 precision 基线，TP/FN 完全不变（core `TP 93 / FN 65`），多出的 30 条 findings 全部变成 FP（`FP 202 → 237`）。core `P 31.5 → 28.2%（-3.3pp）`、`R 58.9%` 不变、`F1 41.1 → 38.1`、`F2 50.2 → 48.3（-1.9pp）`。
2. **新刻度发生明显的分数通胀，且区分度下降**：confidence 均值 `0.630 → 0.691`，`>=0.8` findings 从 42 条升到 100 条（`>=0.9` 从 5 条升到 27 条），但行级 AUC 反而 `0.760 → 0.746`；`0.8+` 行级精度从 `73.0%` 降到 `50.0%`。
3. **新刻度下阈值过滤只能拿 precision 换 recall**：core F2 最优为 `conf >= 0.55` 的 `P 31.3 / R 58.2 / F2 49.7`，仍低于旧基线不筛选的 `50.2` 与旧刻度 `>=0.55` 的 `51.3`；继续提高阈值（`>=0.75 / >=0.8 / >=0.9`）precision 升到 47% / 51% / 78%，但 recall 掉到 34.8% / 29.1% / 11.4%，F2 只有 36.7 / 31.9 / 13.7。
4. **成本**：生成 findings `334 → 364`（均值 `6.68 → 7.28/PR`），总 token `43.83M → 49.23M`（**+12.3%**），平均耗时 `200.4s → 257.6s`（+28.6%）。生成 token 小幅增长未超 50% 红线，但单 PR 尾部有 8/50 超过 +50%。
5. **建议**：不保留 `precision-confidence` 变体，回收该实验开关；P 档不再继续调 confidence 文案/刻度，后续转向不增加生成调用的 Phase 6 反驳式核验与确定性后处理选择层。

---

## 1. 实验设计

唯一变量：在 P 档（`precision` + diff 模式）把原 confidence 字段说明替换为带概念和刻度的版本，其他提示词/流程/预算均与 precision 基线一致。

| 臂 | priorityExperiment | confidence 提示词 | 不变量 |
|---|---|---|---|
| precision baseline | `none` | 原单位说明 | 参考基线 |
| precision-confidence | `precision-confidence` | 系统提示定义 confidence 为“基于可见 diff/代码证据，问题事实成立且由本次变更引入或加重的确定性（不是严重度/修复把握）”，并给出 `0.9–1.0 / 0.7–0.8 / 0.5–0.6 / <0.5` 刻度；Phase 5 候选指令替换为按证据如实评分、不要用低置信度凑数 | 不加高信号门槛；不加同根因跨文件合并；无硬数量上限；无额外调用；Phase 6 不变 |

- 实际代码常量：`packages/review-pi/src/loop/system-prompt.ts`（`CONFIDENCE_RUBRIC_PRECISION` / `PRECISION_CONFIDENCE_SYSTEM_PROMPT`）、`packages/review-pi/src/loop/phases.ts`（`MR_PRECISION_CONFIDENCE_FIELD_LINE`）、`packages/review-pi/src/shared/config-limits.ts`。
- 汇总中生成统计来自 50 个 `status=ok` 结果；官方判分 50 PR 中 `getsentry/sentry#80528` 无 findings（2 条 FN），其余 49 个 PR 有候选进入 step2，`eval=49` 为无候选跳过抽取的正常表现，`skipped=0`。
- 判分单判官（`deepseek-v4-pro`），未做 AACR 对照，不把 CRB 结果外推为通用收益。

---

## 2. 官方成绩（CRB 50 PR，β=2）

| 臂 | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| precision baseline | strict | 29.9 | 61.9 | 40.3 | 50.9 | 86 / 202 / 53 |
| precision baseline | core | 31.5 | 58.9 | 41.1 | 50.2 | 93 / 202 / 65 |
| precision baseline | all | 32.4 | 56.1 | 41.1 | 48.9 | 97 / 202 / 76 |
| precision-confidence | strict | 26.6 | 61.9 | 37.2 | 48.9 | 86 / 237 / 53 |
| precision-confidence | core | 28.2 | 58.9 | 38.1 | 48.3 | 93 / 237 / 65 |
| precision-confidence | all | 29.0 | 56.1 | 38.3 | 47.3 | 97 / 237 / 76 |

相对 precision baseline（core）：`P -3.3pp / R 0pp / F1 -3.0pp / F2 -1.9pp`；FP +35，TP/FN 不变。strict/all 同步为纯 precision 下降。

---

## 3. 生成量与 token

| 臂 | PR | findings | 均值/PR | 中位 | max | input | output | cacheRead | 总 token | 相对 precision | 平均耗时 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| precision baseline | 50 | 334 | 6.68 | 5.0 | 24 | 3,295,033 | 2,509,453 | 38,024,960 | 43,829,446 | — | 200.4s |
| precision-confidence | 50 | 364 | 7.28 | 6.0 | 24 | 2,986,849 | 2,623,173 | 43,624,192 | 49,234,214 | +12.3% | 257.6s |

- 单 PR token 涨幅中位：`+5.7%`；22/50 超过 +10%，14/50 超过 +30%，8/50 超过 +50%。
- token 总量最高的 PR：`ai-code-review-evaluation/sentry-greptile#5`（9.16M，+11.9%）、`keycloak#37634`（2.65M，+12.0%）；涨幅较大的包括 `grafana#106778`（+60.3%）、`cal.com#10600`（+34.3%）。
- 输出 findings 增多与耗时上升表明：定义 confidence 概念/刻度并未让模型更谨慎，只是让自评分更高，并略微增加报告数量。

---

## 4. confidence 校准分析

全量 findings 的 confidence 分布：

| 区间 | precision baseline | precision-confidence |
|---|---:|---:|
| `<0.5` | 26 | 0 |
| `0.5–0.6` | 100 | 89 |
| `0.6–0.7` | 101 | 96 |
| `0.7–0.8` | 65 | 79 |
| `0.8–0.9` | 37 | 73 |
| `>=0.9` | 5 | 27 |
| 均值 / 中位 | 0.630 / 0.600 | 0.691 / 0.680 |

候选行级校准（官方判分重映射；启发式候选↔finding 映射，见 §5 口径说明）：

| 区间 | baseline rows | baseline TP / FP | baseline 行精度 | 新刻度 rows | 新刻度 TP / FP | 新刻度 行精度 |
|---|---:|---|---:|---:|---|---:|
| `<0.5` | 24 | 2 / 22 | 8.3% | 0 | 0 / 0 | — |
| `0.5–0.6` | 90 | 12 / 78 | 13.3% | 85 | 6 / 79 | 7.1% |
| `0.6–0.7` | 89 | 26 / 63 | 29.2% | 89 | 20 / 69 | 22.5% |
| `0.7–0.8` | 52 | 23 / 29 | 44.2% | 67 | 22 / 45 | 32.8% |
| `0.8–0.9` | 34 | 25 / 9 | 73.5% | 66 | 27 / 39 | 40.9% |
| `>=0.9` | 3 | 2 / 1 | 66.7% | 20 | 16 / 4 | 80.0% |
| 行级 AUC（confidence→TP vs FP） | 331 | — | **0.760** | 361 | — | **0.746** |

解读：

- 新刻度把分布整体上移（无 `<0.5`，`>=0.8` 从 42 条增至 100 条），但 `0.8–0.9` 桶的精度反而从 73.5% 跌到 40.9%；
- `>=0.9` 桶虽然 80% 精度，样本仅 20 条（TP 16），且整体 AUC 仍下降；
- 说明“重写 confidence 定义/刻度”没有提升校准，反而在高分桶中混入更多 FP。

---

## 5. 不同阈值过滤：离线重放（core）

> 口径说明：使用既有官方 step3 判分结果，按 finding confidence `>= t` 保留/过滤后做指标重算，**不重新 judge**；candidate 与 finding 之间为启发式文本 sim 映射（官方 step2 抽取候选并非严格 1:1，3 条映射 <0.2 按保留处理），因此属于**近似口径**。不筛选重放与官方 strict/core/all 完全一致；映射细节与已知限制见评测仓 README。

### 5.1 precision-confidence 新刻度

| 阈值 | 保留 findings | 均值/PR | core P | core R | core F1 | core F2 | TP / FP / FN |
|---:|---:|---:|---:|---:|---:|---:|---|
| 不筛选 / ≥0.50 | 364 | 7.28 | 28.2 | 58.9 | 38.1 | 48.3 | 93 / 237 / 65 |
| ≥0.55 | 328 | 6.56 | 31.3 | 58.2 | 40.7 | **49.7** | 92 / 202 / 66 |
| ≥0.60 | 275 | 5.50 | 35.5 | 55.1 | 43.2 | 49.6 | 87 / 158 / 71 |
| ≥0.65 | 201 | 4.02 | 41.8 | 46.8 | 44.2 | 45.7 | 74 / 103 / 84 |
| ≥0.70 | 179 | 3.58 | 43.3 | 43.0 | 43.2 | 43.1 | 68 / 89 / 90 |
| ≥0.75 | 134 | 2.68 | 47.0 | 34.8 | 40.0 | 36.7 | 55 / 62 / 103 |
| ≥0.80 | 100 | 2.00 | 51.1 | 29.1 | 37.1 | 31.9 | 46 / 44 / 112 |
| ≥0.85 | 77 | 1.54 | 55.2 | 23.4 | 32.9 | 26.5 | 37 / 30 / 121 |
| ≥0.90 | 27 | 0.54 | 78.3 | 11.4 | 19.9 | 13.7 | 18 / 5 / 140 |

### 5.2 precision baseline 旧刻度（对照）

| 阈值 | 保留 findings | 均值/PR | core P | core R | core F1 | core F2 | TP / FP / FN |
|---:|---:|---:|---:|---:|---:|---:|---|
| 不筛选 | 334 | 6.68 | 31.5 | 58.9 | 41.1 | 50.2 | 93 / 202 / 65 |
| ≥0.50 | 308 | 6.16 | 33.8 | 58.2 | 42.8 | 50.9 | 92 / 180 / 66 |
| ≥0.55 | 266 | 5.32 | 37.7 | 56.3 | 45.2 | **51.3** | 89 / 147 / 69 |
| ≥0.60 | 208 | 4.16 | 44.0 | 50.6 | 47.1 | 49.1 | 80 / 102 / 78 |
| ≥0.65 | 132 | 2.64 | 54.5 | 38.6 | 45.2 | 41.0 | 61 / 51 / 97 |
| ≥0.70 | 107 | 2.14 | 58.1 | 34.2 | 43.0 | 37.2 | 54 / 39 / 104 |
| ≥0.75 | 70 | 1.40 | 68.9 | 26.6 | 38.4 | 30.3 | 42 / 19 / 116 |
| ≥0.80 | 42 | 0.84 | 74.4 | 18.4 | 29.4 | 21.6 | 29 / 10 / 129 |
| ≥0.85 | 25 | 0.50 | 82.6 | 12.0 | 21.0 | 14.5 | 19 / 4 / 139 |
| ≥0.90 | 5 | 0.10 | 66.7 | 1.3 | 2.5 | 1.6 | 2 / 1 / 156 |

- 新刻度下 core F2 峰值 49.7，低于旧基线不筛选 50.2，也低于旧刻度峰值 51.3；提高阈值只能让 precision 上升、recall/F2 快速下降。
- 下一轮如仍需产品精度旋钮，旧刻度 `0.5–0.6` 区间的阈值更有效；但任何单靠 confidence 的过滤都只是 P/R 取舍，不能把 F2 拉到头部水平，必须配合核验/选择层。

---

## 6. 判分过程与完整性

| 阶段 | 并发 | 结果 |
|---|---|---|
| step2 候选抽取 | extract batch 20 | 49 reviews（1 个 PR 0 findings）全部成功，0 errors，完成于 16:44:19 |
| step2_5 去重 | dedup batch 15 | 49/49 成功；3 次 JSON 结构重试均成功，0 fallback，完成于 17:09:09 |
| step3 成对 judge | judge batch 15 | 50/50 PR 完成，0 errors、skip=0、timeout=0，完成于 18:00:06；其中 1 个 PR 无候选（eval=49） |
| score | — | `score_profiles.py --all-profiles --beta 2`，strict/core/all 已入 summary |

- 并发覆盖为 bench 本地环境变量（官方默认值不变）：`CRB_DEDUP_BATCH_SIZE=15`、`CRB_JUDGE_BATCH_SIZE=15`，step2 保持 20。
- 判分完整性：50 PR 全部产出 evaluation；0 skipped、0 errors、0 timeout。

---

## 7. 产物与复现

- 原始生成结果（本机 gitignored）：`work/arms/tier-precision-confidence/results/`、`work/arms/tier-precision-confidence/logs/`、`work/arms/tier-precision-confidence/runs/`。
- 官方 stage 与判分：`work/official-precision-confidence/`（含 `results/benchmark_data.json`、`results/deepseek-v4-pro/{candidates,dedup_groups,evaluations}.json`、`logs/*.log`）。
- 配置（含 key，gitignored）：`work/configs/crb-precision-confidence-dsv41.json`。
- 生成入口：`scripts/run_crb_arm.py --arm tier-precision-confidence --config work/configs/crb-precision-confidence-dsv41.json --concurrency 10`。
- 官方判分入口：`scripts/build_official_benchmark_data.py` → `scripts/run_official_pipeline.py --stage-dir work/official-precision-confidence --models deepseek-v4-pro`（本次 env：`CRB_DEDUP_BATCH_SIZE=15 CRB_JUDGE_BATCH_SIZE=15`）。
- 本归档不含任何 API key；仅保存汇总与可追溯路径。
