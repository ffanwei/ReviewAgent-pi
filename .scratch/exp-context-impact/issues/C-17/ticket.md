# C-17 · 外部测评集 code-review-bench（50 PR / 173 GT）

- 状态：DOING
- 优先级：P1
- 目标：用外部 hold-out 验证三段式路由与大 MR 策略的泛化，避免只在内部 108 上过拟合。

## 已做

- 可行性：50 PR / 173 golden / 6 仓库；diff 中位 7.5 文件、280 行、21k 字符；最大 106 文件 / 3,293 行 / 252k 字符。
- 2–10 子集：30 PR diffOnly 跑通；官方 step3 三判官 All F1 43.8–45.8、F2 49.5–51.8。
- 全量 50 PR：三段式（1–10 diffOnly / 11–20 E / 21+ C）跑通，50/50 成功，422 findings，60.48M token；官方 step3 三判官 **All F1 42.0 / F2 54.1**（中位数）。

## 未做 / 下一步

- 11–20 与 21+ 的仓库目前是“变更文件 head 快照”，不是全仓 clone；需补全仓上下文重跑，确认工具型臂的下界。
- 官方 `step2_5` 语义去重未做；补后可看 P/F1 是否上升。
- 1 文件只有 1 个实例，无法判断单文件路由。
- OCR 对照未跑（需仓库；当前 GitHub clone 不可达）。

## 产物

- [完整 50 PR 三段式报告](../code-review-bench-three-stage-50-report.md)
- [2–10 子集报告](../code-review-bench-diffonly30-report.md)
- [可行性报告](../code-review-bench-feasibility-20261203.md)
