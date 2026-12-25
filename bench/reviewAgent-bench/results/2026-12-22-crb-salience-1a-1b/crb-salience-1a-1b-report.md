# CRB balanced · salience-1a / salience-1b 实验结果归档（2026-12-22）

> 生成模型：`tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`，skip=true，1 rep）。
> 基准：CRB offline 50 PR / 173 golden（strict 139 / core 158 / all 173；β=2）。
> 判官：`deepseek-v4-pro` 单判官、官方 offline 管线（step2 抽取 → step2_5 去重 → step3 匹配 → `analysis/score_profiles.py --all-profiles --beta 2`）。
> 实验口径：`reviews_all` 全量（未经 confidence / severity / genericReview 呈现层过滤）；三臂 baseline/1A/1B 同口径。
> 汇总数字：`crb-salience-1a-1b-summary.json`；基线三臂原始归档：`results/2026-12-19-crb-tier-dsv41/`。

## 0. 结论摘要

1. **1A（高信号收紧 + confidence 刻度 + 跨文件合并）把精度拉得很高，但召回掉得太狠**：core `P 27.7→48.1%（+20.4pp）`、`R 65.8→47.5%（-18.3pp）`、`F2 51.6→47.6（-4.0pp）`；FP 272→81（-70%），TP 104→75（-29）。
2. **1B（放宽高信号门槛、取消 <0.5 硬抑制，保留 confidence 刻度和同根因合并）只部分收回召回**：core `P 37.2% / R 54.4% / F2 49.8%`；相对 1A 多出 83 条 findings，只换来 core TP +11、FP +64，新增候选质量偏低，F2 仍比 baseline 低 1.8pp，未达到 core F2≥54 / R≥60 的验收目标。
3. **1A 的行为比现有 precision 档更严格**：baseline 的 precision 档 core 为 `P 31.5 / R 58.9 / F2 50.2`；1A 是 `P 48.1 / R 47.5 / F2 47.6`。1A 更像是“超高精度/高信号档”的候选，而不是 balanced 的替代；若产品需要降噪优先的 P 档，1A 的 prompt 思路可以参考，但需单独验证 AACR 与真实 PR，不能直接把 1A 当 precision 档替换。
4. **token**：生成总 token 1A 46.11M（相对 baseline +10.3%）、1B 52.53M（+25.6%）；整体未超过 50% 红线，但单 PR 尾部增长明显（1A 10/50、1B 12/50 超过 +50%，最高 +224%），生产化前需要治理离群 PR。
5. **判分**：两臂均 50/50 完成，0 skipped、0 errors、step3 timeout=0；step2_5 有少量 JSON 结构重试但全部成功、无 fallback。1A 判分约 64 分钟（并发 20/10/10）；1B 判分约 68 分钟（step2=20、step2_5=15、step3=15，因候选更多/尾部大 PR 耗时增加）。
6. **下一步**：两轮 prompt-only 都未过验收，说明继续在提示词上放松/收紧收益递减；应转向不增加生成调用次数的 **Phase 6 反驳式核验或确定性后处理选择层**（用 1A 的高精度信号 + 1B 召回候选池做取舍），而不是继续盲调 prompt。

---

## 1. 实验设计

三个臂唯一变量是提示词实验开关（均只在 diff + `reviewPriority.mr=balanced` 生效，`limits.priorityExperiment`）：

| 臂 | priorityExperiment | 核心提示词变化 | 不变量 |
|---|---|---|---|
| baseline balanced | `none` | ADR-0155 balanced（A2 范围句 + A3 存疑设计后果附注 + 逐文件报告粒度） | 参考基线 |
| 1A salience-1a | `salience-1a` | ① 高信号范围句：“只有维护者知道后会要求修改才报；宁缺毋滥/不凑数”，排除风格/文档/测试/泛化防御/可观测性/设计偏好/纯猜测/仓库已有；② 新增 confidence 概念与刻度（0.9–1.0 已确认 / 0.7–0.8 很可能 / 0.5–0.6 合理怀疑 / <0.5 不报）；③ 同根因跨文件/多 hunk 合并为一条主位置，不再逐文件重复；④ 去掉 A3 与“不要因存疑而不报” | 无硬数量上限；无额外调用；Phase 6 不变；repo 模式不变；仅 diff+balanced 生效 |
| 1B salience-1b | `salience-1b` | 在 1A 基础上：① 去掉“维护者会要求修改/宁缺毋滥”，改为“能在 diff 上指出具体触发路径和失败后果就报（含依赖 diff 外合理假设）”，恢复“不要因存疑而不报”；② 取消 <0.5 硬抑制，改为“低于 0.5 证据不足/依赖猜测，仅在有具体触发路径与失败后果时报告”；③ 保留 confidence 刻度、同根因合并、排除项（纯猜测放宽为“没有具体触发路径”） | 同 1A |

- 评测口径确认：`scripts/run_crb_arm.py` 读取 `runs/reviews_all.json`，`build_official_benchmark_data.py` 直接使用其 `findings`，不按 `reviews_eval` 的 confidence/severity/genericReview 过滤。
- 单 rep、单判官（`deepseek-v4-pro`）；未做 AACR 对照，不把 CRB 结果外推为通用收益。
- 实际代码常量：`packages/review-pi/src/loop/system-prompt.ts`（`MR_SALIENCE_1A_SCOPE` / `CONFIDENCE_RUBRIC` / `MR_SALIENCE_1B_SCOPE` / `CONFIDENCE_RUBRIC_1B`）、`packages/review-pi/src/loop/phases.ts`（`MR_SALIENCE_1A_*` / `MR_SALIENCE_1B_*`）、`packages/review-pi/src/shared/config-limits.ts`。测试：151 文件、1749 passed、1 skipped；typecheck/build 通过。

---

## 2. 官方成绩（CRB 50 PR，β=2）

| 臂 | profile | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| baseline balanced | strict | 25.9 | 68.3 | 37.5 | 51.5 | 95 / 272 / 44 |
| baseline balanced | core | 27.7 | 65.8 | 39.0 | 51.6 | 104 / 272 / 54 |
| baseline balanced | all | 28.4 | 62.4 | 39.1 | 50.4 | 108 / 272 / 65 |
| salience-1a | strict | 46.0 | 49.6 | 47.8 | 48.9 | 69 / 81 / 70 |
| salience-1a | core | 48.1 | 47.5 | 47.8 | 47.6 | 75 / 81 / 83 |
| salience-1a | all | 49.1 | 45.1 | 47.0 | 45.8 | 78 / 81 / 95 |
| salience-1b | strict | 34.7 | 55.4 | 42.7 | 49.5 | 77 / 145 / 62 |
| salience-1b | core | 37.2 | 54.4 | 44.2 | 49.8 | 86 / 145 / 72 |
| salience-1b | all | 38.3 | 52.0 | 44.1 | 48.5 | 90 / 145 / 83 |

相对 baseline 的 Δ（core）：1A `P +20.4pp / R -18.3pp / F2 -4.0pp`；1B `P +9.5pp / R -11.4pp / F2 -1.8pp`。
1A→1B 的增量（core）：findings +83，TP +11，FP +64，FN -11 → P -10.9pp、R +6.9pp、F2 +2.2pp。

与 precision 档对照（2026-12-19 三臂 baseline，core）：precision `P 31.5 / R 58.9 / F2 50.2`，1A `P 48.1 / R 47.5 / F2 47.6`。1A 更接近“超高精度”而非常规 P 档；其对 precision 的值来自提示词收紧与跨文件合并，不是产品现成档位。

---

## 3. 生成量与 token

| 臂 | findings | 均值/PR | 中位 | max | input | output | cacheRead | 总 token | 相对 baseline | 平均耗时 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline balanced | 409 | 8.18 | 6.5 | 30 | 3,424,794 | 2,436,438 | 35,947,136 | 41,808,368 | — | 195.8s |
| salience-1a | 149 | 2.98 | 3.0 | 10 | 3,104,640 | 2,373,470 | 40,630,528 | 46,108,638 | +10.3% | 219.0s |
| salience-1b | 232 | 4.64 | 4.0 | 17 | 3,741,253 | 2,560,279 | 46,225,408 | 52,526,940 | +25.6% | 228.9s |

- 单 PR token 涨幅中位：1A +7.8%、1B +19.6%；>+10% 分别 24/30 个，>+30% 14/18 个，>+50% **10/12 个**。
- 1A 最大涨幅：`keycloak#36880` +223.9%（1.46M vs 0.45M）、`discourse@060cda` +112.0%（2.30M vs 1.08M）、`cal.com#8330` +97.7%、`grafana#97529` +95.3%、`grafana#76186` +79.5%。
- 1B 最大涨幅：`discourse@ffbaf8c` +216.4%（0.43M vs 0.14M）、`grafana#107534` +215.7%、`grafana#76186` +161.5%、`keycloak#32918` +154.2%、`cal.com#8330` +132.0%。
- 结论：整体 token 增长在适度区间（+10%~+26%），但单 PR 尾部增长远大于整体，生产化必须加预算护栏/离群 PR 诊断。

---

## 4. 判分过程与完整性

| 臂 | 判分并发（extract / dedup / judge） | step2 | step2_5 | step3 | 总判分 | 完整性 |
|---|---|---|---|---|---:|---|
| 1A | 20 / 10 / 10 | 12:02:08→12:06:56（4m48s） | 12:06:56→12:31:26（24m30s） | 12:31:26→13:06:11（34m45s） | ~64m | 50/50，0 skipped，0 errors，timeout=0；dedup 有 2 行 JSON 结构重试，最终 45/45 成功、0 fallback |
| 1B | 20 / 15 / 15 | 14:37:27→14:44:00（6m33s） | 14:44:00→15:07:16（23m16s） | 15:07:16→15:45:36（38m20s） | ~68m | 50/50，0 skipped，0 errors，timeout=0；dedup 47/47 成功、0 fallback，2 行 JSON 结构重试 |

- 判分耗时差异主要来自候选数量与尾部大 PR；提高点并发并未显著缩短总时长（1B 候选更多），但未出现额外失败。
- 判分 stage 的并发覆盖为 bench 本地环境变量（默认官方值不变）：1B 使用 `CRB_DEDUP_BATCH_SIZE=15`、`CRB_JUDGE_BATCH_SIZE=15`，step2 保持 20。

---

## 5. 判断与下一步

- 1A 证明单次 prompt 可以把 FP 从 272 压到 81、precision 拉到 48.1%，但代价是 29 条 core golden 不再报告，且 1B 证明“把门槛放松一点”收回的主要是低质量 FP（+83 findings → +11 TP / +64 FP）。
- 因此 prompt-only 路线在 CRB F2 口径下失败：1A/1B F2 均低于 baseline，未达 core F2≥54 / R≥60 验收线。
- 建议下一步保持**零新增模型调用**，在现有流程内做选择层：
  1. 用 1A 的高置信高信号候选为主体，引入可回放的 Phase 6 反驳式核验（reject reasonCode：wrong_claim/no_failure/generic_advice/style/out_of_hunk/not_introduced/low_value）；
  2. 确定性后处理：per-PR top-K/严重度路由、行锚点校验、同根因指纹合并；
  3. 在 CRB 与 AACR 双基准验证，并同时满足 token 约束（整体小幅增长、单 PR 不允许无界 +50% 以上）。
- 若产品确实需要“降噪优先”的严格档，1A 的 prompt 可作为候选基线，但需独立命名为 precision/high-signal 档并补 AACR + 真实 PR 回放，不直接替换现有 balanced。

---

## 6. 产物与复现

- 原始生成结果（本机 gitignored）：`work/arms/tier-salience1a/results/`、`work/arms/tier-salience1b/results/`；日志 `work/arms/tier-*/logs/`。
- 官方 stage 与判分：`work/official-salience1a/`、`work/official-salience1b/`（含 `results/benchmark_data.json`、`results/deepseek-v4-pro/{candidates,dedup_groups,evaluations}.json`、`logs/*.log`）。
- 配置（含 key，gitignored）：`work/configs/crb-salience1a-dsv41.json`、`work/configs/crb-salience1b-dsv41.json`。
- 复现入口：`scripts/run_crb_arm.py --arm tier-salience{1a,1b} --config work/configs/crb-salience{1a,1b}-dsv41.json --concurrency 10` → `scripts/build_official_benchmark_data.py` → `scripts/run_official_pipeline.py`。
- 本归档不含任何 API key；仅保存汇总与可追溯路径。
