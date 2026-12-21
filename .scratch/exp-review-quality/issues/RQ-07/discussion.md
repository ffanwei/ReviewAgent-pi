# RQ-07 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析 §8）

- `reviews_eval` 口径下 precision 三臂仅 +1.7/+2.5/+4.3pp（all），低精度结论不变；F2 基本不动，recall 臂 core F2 49.0→50.6、strict 48.6→51.4（genericReview 去掉 44 条可读性 + 6 条可测试性）。
- 被滤掉：precision 28 条（26 条 <0.5 + 2 条 generic）；balanced 49 条（全部 <0.5）；recall 96 条（51 条 <0.5 + 45 条 generic，重叠 5）。
- 待办：见 ticket.md。
