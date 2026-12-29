# RQ-23 讨论

## 2026-12-29 · 初始立项（阶段六 pack 截断与验证预算耗尽）

- 来源：RQ-18 工具设计分析归档；`research/20261229-aacr-context-sessions-ocr-compression.md`。
- 现象：r2 VerificationPack 截断 26/138（10 仅 diff、9 diff+facts、7 紧凑兜底）；验证工具预算耗尽 84/138 任务 / 135/147 shard audit（91.8%），23/26 截断任务同时耗尽；942 候选均真实裁决但耗尽后默认 KEEP 收口。
- 待办：见 ticket.md（pack 预算/内容优先级、验证预算动态分配与软收敛、P/R/B 与成本对照）。
