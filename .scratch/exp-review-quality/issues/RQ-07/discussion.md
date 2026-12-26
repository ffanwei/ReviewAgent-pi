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
