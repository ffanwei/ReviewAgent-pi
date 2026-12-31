# RQ-07 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析 §8）

- `reviews_eval` 口径下 precision 三臂仅 +1.7/+2.5/+4.3pp（all），低精度结论不变；F2 基本不动，recall 臂 core F2 49.0→50.6、strict 48.6→51.4（genericReview 去掉 44 条可读性 + 6 条可测试性）。
- 被滤掉：precision 28 条（26 条 <0.5 + 2 条 generic）；balanced 49 条（全部 <0.5）；recall 96 条（51 条 <0.5 + 45 条 generic，重叠 5）。
- 待办：见 ticket.md。

## 2026-12-26 · 置信度口径分叉已消除，genericReview 仍待处理

- 变更：`limits.confidence.min` 缺省改为 0，并在 `findingSelection` 生效的 MR 主路径由选择层执行（enforce 下同步移出 `reviews_all`）。`reviews_all` 与 `reviews_eval` 之间由置信度门造成的分叉不再存在（2026-12-26 P 档运行中为 446 条对 408 条）。
- 剩余分叉：genericReview 抑制（同一运行中 7 条，其中 5 条命中）与 `severity.min` 仍只在呈现层生效；bench 读取 `reviews_all`，官方分数因此比生产口径多出这部分意见。
- 待办：决定 genericReview 是否同样并入选择层或调整默认规则；bench 报告继续标注读取口径。

## 2026-12-26 · 缺省配置下两份产物的意见集合已一致

- genericReview 缺省规则改为空之后，缺省配置下呈现层不再过滤任何意见（`confidence.min=0`、`genericReview.rules=[]`、`severity.min=P3`）。MR 主路径上，`reviews_all`（选择层 enforce 之后）与 `reviews_eval` 的意见集合一致，RQ-07 描述的口径分叉在缺省配置下不再存在。
- 用户显式配置 genericReview 规则或 `severity.min` 时，这两项仍只在呈现层生效，分叉会重新出现；显式配置的置信度门在 MR 主路径上由选择层执行，不产生分叉。bench 报告仍需标注读取口径。

## 2026-12-31 · 置信度过滤离线扫描（AACR full139 三轮 / CRB noskip 三轮）

- AACR full139 网关三轮（`confidence.min=0`、`testFiles.skip=true`）：generated_comments 与 review_output 精确 1:1 映射，基线与官方一致（P/R/B 32.9/38.1/35.3）。阈值扫描不过滤最高：conf>=0.50 → 34.2（−1.1pp）、>=0.55 → 31.9（−3.4pp）、>=0.60 → 30.1；低阈值 0.35/0.40 与不过滤等价。
- CRB noskip 三轮：不过滤 core F2 50.6；conf>=0.50 → 51.0（+0.4pp，strict +0.8 / all +0.3）、>=0.55 → 50.9（+0.3pp，findings −20%）、>=0.60 → 50.1（−0.5）；与上一轮 skip 单轮 conf>=0.55 +2.2pp 不同，noskip 基线召回已较高（core R 74.5），再过滤拿召回换精确率不划算。
- 结论：当前配置（`confidence.min=0`）无需开启置信度过滤；若产品需控输出量，阈值也仅宜在 0.50 附近且需接受多轮波动。
- 归档/分析：`results/2026-12-30-aacr-v21-gateway-full139-nofilter/aacr-full139-confidence-sweep.{md,json,py}`、`results/2026-12-31-crb-neutral-noskip-3rounds/crb-noskip-confidence-sweep.{md,json,py}`；源文件 `.scratch/exp-review-quality/research/20261231-*-confidence-sweep.{md,json,py}`。

## 2026-12-31 · 收口：读取口径与双轨报告已固定

- benchmark 文档与脚本已固定：评测读取 `reviews_all.json`，`reviews_eval.json` 仅作呈现层近似对照；`bench/reviewAgent-bench/README.md` 明确读取口径、报告必须记录 benchmark/子集/judge/轮次/commit/读取口径，`CLAUDE.md` 与 bridge 脚本均以 `reviews_all.json` 为输入（`review_output_source` 留痕）。
- 产品默认过滤（confidence/genericReview/severity）与 benchmark nofilter 配置分离：评测报告注明 `reviews_all` 口径，生产/呈现口径单独说明；2026-12-31 离线置信度扫描补充了 `confidence.min=0` 口径依据。
- 结论：口径说明、报告规范与脚本输入已统一，RQ-07 标 DONE；显式配置导致的呈现层差异属于预期行为，不再作为独立任务追踪。

