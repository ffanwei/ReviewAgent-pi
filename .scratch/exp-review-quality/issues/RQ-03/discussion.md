# RQ-03 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析）

- 置信度区分度明显：0.8–0.9 P=0.76，而 0.5–0.6 P=0.13；但 0.5–0.7 区间承载 60% 候选与 70% FP。
- 单靠提阈值是把 P/R 旋钮：conf≥0.7 精度 58.5% 但 all F2 35.0；F2 目标需配合 RQ-01/RQ-04 的选择层。
- 待验证：阈值的真实重判口径（离线 filter 近似）与校准 prompt 效果。

## 2026-12-21 · 筛选信号补充（finding 级）

- 池化 1258 findings：conf≥0.8 命中 70%，0.7–0.8 43%，0.6–0.7 31%，0.5–0.6 20%，<0.5 10%；P1 62% / P2 34% / P3 16%。
- 其他有效信号（详见 RQ-01 同日段）：rule 家族（ASYNC 78% / CONCURRENCY 65% / CORRECTNESS 48% vs MAINTAINABILITY 11% / READABILITY 5%）、PR 内相对置信度排名（rank1 54–65% vs rank11+ 17–25%）、跨臂共识（两臂都出现 ~47–51%）。
- 线性模型在元数据上未超过 confidence-only；置信度仍是最强单特征，但需要语义层来区分“真实但非 golden”和 golden。

## 2026-12-22 · AACR 三臂 confidence 校准（补充）

- 按 `hit_new_gt` 口径，AACR 各臂 confidence 分桶 precision：precision 臂 `<0.5 29% / 0.5–0.6 32% / 0.6–0.7 39% / 0.7–0.8 41% / 0.8–0.9 56% / ≥0.9 72%`；balanced `32%/30%/36%/44%/53%/60%`；recall `34%/27%/34%/33%/35%/62%`（recall 几乎无区分度）。
- FP 中真实问题（valid_not_in_gt + same_as_gt_missed）平均 confidence 0.628/0.632/0.650，噪声（style/spec/wrong）0.548/0.518/0.603——置信度只能弱区分，且 recall 噪声与真实问题均值接近（0.603 vs 0.650）。
- 结论：原 prompt 未定义 confidence 概念的问题在 AACR 同样明显；需用定义/刻度 + Phase 6 证据核验，不能单靠 confidence 阈值区分 valid_not_in_gt 与噪声/golden。实验 1A 已替换为带概念与刻度的 confidence 说明。

## 2026-12-22 · 1A / 1B confidence 刻度实验结果（CRB）

- 归档：`D:\Project\bench\reviewAgent-bench\results\2026-12-22-crb-salience-1a-1b\crb-salience-1a-1b-report.md`。
- 1A 加了 confidence 概念/刻度并硬性规定 <0.5 不报：balanced core `P 48.1 / R 47.5 / F2 47.6`（findings 149/2.98）；1B 取消 <0.5 硬抑制、保留刻度：232 findings/4.64，`P 37.2 / R 54.4 / F2 49.8`。两者均低于 baseline core F2 51.6。
- 结论：confidence 刻度能帮助模型区分确定性，但单独作为“报/不报”阈值会伤召回；放开阈值后新增候选多为低质量 FP（+83 findings → TP +11 / FP +64）。下一步 confidence 更适合作为排序/路由特征并配合 Phase 6/后处理，而非独立闸门。

## 2026-12-22 · P 档 precision-confidence 实验结果（仅 confidence 概念/刻度）

- 归档：`D:\Project\bench\reviewAgent-bench\results\2026-12-22-crb-precision-confidence\crb-precision-confidence-report.md`（汇总 `crb-precision-confidence-summary.json`）。
- 口径：`priorityExperiment=precision-confidence`（仅 precision + diff 生效；只替换 confidence 系统/候选说明为概念+刻度，不移植高信号门槛、同根因合并、无硬数量上限、无额外调用）；50 PR/173 golden/β=2，tencent/deepseek-v4.1-flash、skip=true、1 rep、单判官 deepseek-v4-pro，读取 `reviews_all` 全量 findings；判分并发 extract20/dedup15/judge15。
- 官方成绩：precision baseline core `P 31.5 / R 58.9 / F1 41.1 / F2 50.2`（TP93/FP202/FN65，334 findings）→ precision-confidence core `P 28.2 / R 58.9 / F1 38.1 / F2 48.3`（TP93/FP237/FN65，364 findings）；strict `29.9/61.9/40.3/50.9 → 26.6/61.9/37.2/48.9`，all `32.4/56.1/41.1/48.9 → 29.0/56.1/38.3/47.3`。TP/FN 完全不变，多出的 30 条 findings 全部落在 FP。
- 校准：confidence 均值 `0.630→0.691`，`<0.5` 由 26 条降至 0，`0.8–0.9` 37→73、`>=0.9` 5→27；行级 AUC `0.760→0.746`，`0.8+` 行精度 `73.0%→50.0%`（新分数通胀、区分度下降）。
- 阈值离线重放（不重判、启发式映射近似）：新刻度 core F2 最优 `conf>=0.55` 为 `P 31.3 / R 58.2 / F1 40.7 / F2 49.7`，仍低于基线不筛选 50.2 与旧刻度 `>=0.55` 的 `37.7/56.3/45.2/51.3`；`>=0.6` 49.6、`>=0.65` 45.7、`>=0.75` `47.0/34.8/36.7`、`>=0.9` `78.3/11.4/13.7`。旧刻度 `0.5–0.6` 区间同样明显更优。
- 成本：findings 334→364（6.68→7.28/PR），生成 token 43.83M→49.23M（+12.3%，单 PR 中位 +5.7%，8/50 超 +50%），平均耗时 200.4→257.6s；判分 50/50、0 errors、0 skipped、0 timeout（1 个 PR 无 findings），dedup 3 次 JSON 结构重试均成功、0 fallback。
- 结论：**不保留 `precision-confidence` 变体**；单改 confidence 概念/刻度无效，原有 confidence 反而校准更好；confidence 不再作为独立发布门控/单变量优化对象，后续只作为 Phase 6 核验与排序层的辅助特征。本任务验收（阈值/校准对照表与建议）完成。

## 2026-12-26 · 置信度门作为发布门控的复核（AACR P）

- AACR P 两轮独立生成上，confidence 预测 judge 命中的 AUC 为 0.563 / 0.579；`confidence<0.5` 的命中率 33.9%，与保留下来的 0.5–0.6 档（33.2%）相同；阈值提到 0.6 时召回降到 21–22。
- 结论与 2026-12-22 一致：confidence 不适合做独立硬门控。据此 `limits.confidence.min` 缺省由 0.5 改为 0，并在 `findingSelection` 生效的 MR 主路径由选择层执行（详见 RQ-01 2026-12-26 讨论）。
- 「阶段六通过后更新 confidence」不采纳：核验深度、counterEvidence、reasonCode、salience 对命中都缺乏区分度。

## 2026-12-30 · 置信度阈值扫描与默认值 0.55→0.5（官方 flash 全量三轮）

- 归档：`bench/reviewAgent-bench/results/2026-12-30-aacr-v21-official-flash-3rounds/`（report、summary、过滤后/不过滤 metrics）。
- 口径：官方 DeepSeek 接口 `deepseek-flash` 生成 + `deepseek-v4-pro` 单轮 judge，全量 139 三轮；原运行 `confidence.min=0.55`。从审计 `findingSelection.droppedItems` 恢复全部 607 条 `min_confidence` 丢弃候选（session 日志），仅对这些条目增量补判 418 条（189 条所在文件无参考评论、不调用 judge），已选条目完整复用原 judge 结果；未重新生成/重判已选条目。
- 效果：过滤后三轮 P/R/B = 31.1/29.7/30.4、34.3/31.6/32.9、34.1/30.1/32.0（平均 P 33.1 / R 30.4 / B 31.7）；不过滤 B 33.0/34.1/34.9（平均 P 31.3 / R 37.1 / B 34.0，+2.3pp，Recall +6.7pp、Precision −1.8pp）。
- 阈值扫描（基于三轮不过滤 judge 标注离线重算）：不过滤/0.40 约 B 34.0、0.45 33.5、0.50 33.4、0.55 31.7、0.60 30.2、0.70 24.2、0.80 15.7；没有优于不过滤的阈值，0.55 恰好切掉大量 `confidence=0.50` 有效意见。
- 决策：用户决定产品默认 `limits.confidence.min` 由 0.55 调整为 **0.5**（控制约 8.5% 意见量并保留大部分召回）；`config init` 模板、`PiAgent.example.jsonc`、`CONTEXT.md`、ADR-0157 修订（2026-12-30）与测试同步（提交 `57223c8`）。评测追求完全 unfiltered 时仍显式设 `confidence.min=0`。
