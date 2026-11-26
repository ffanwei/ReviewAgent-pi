# M-06 讨论归档

## 2026-11-26 · 启动 Stage 0

- 背景：M-04 三条候选级形态全部失败；11–20 最大的漏检块是 not-reached（78/125，62.4%）。
- 决定：先做零模型可分离性诊断，不直接跑模型。
- 方法：Stage 4 34 条 coverage 账本 + diff 特征；标签为 not-reached hunk 是否含 GT；看单特征 AUC 与 top-K recall。
- 判定：top 30% 覆盖 >50% not-reached GT 才进 Stage 1；否则收口。

## 2026-11-26 · Stage 0 结果：通过

- M-01 91 条：1,442 not-reached hunk / 228 含 GT / 305 GT；按实例 top30% LOO：GT recall 61.0%、precision 27.6%、AUC 0.744。
- `logChanged` 单特征按实例 top30：57.4% / 25.3%；说明主要信号是 hunk 大小，logistic 只加约 3.6pp。
- 分档：11–20 55.5%、21+ 58.3%、6–10 76.7%、1–5 58.9%；11–20/21+ 都过 50%。
- Stage 4 34 条 LOO 全局 top30 56.0%，方向一致。
- 结论：排序有信号，值得做 Stage 1；先按 `logChanged` top30%，不用模型排序。
- 风险：precision 27.6%，选中的 30% hunk 里约 72% 无 GT；第二遍必须批量、限量、candidate-or-empty，不写 no-issue。
