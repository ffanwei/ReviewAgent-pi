# RQ-06 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析）

- 三臂 unverified 90/85/133 条但 dropped 均为 0；warn 模式实际不约束输出。
- 目前尚未逐条归因 unverified 是否为 FP，先做离线估算再决定是否真实对照。

## 2026-12-31 · 收口：保留 warn，不启用 drop

- RQ-25 TODO-6a 已完成：修复 evidence 提取/行感知/跨文件后，历史复算 AACR unverified 493→35、CRB 338→27，旧 grounded→新 unverified 为 0；修复后 grounded/unverified 精确率差基本消失（AACR 37.9 vs 37.5，CRB 28.2 vs 3.7）。
- 8 PR 小样本新 grounder 28/28 grounded；证据接地仍保留 `evidence.mode="warn"` 作为 audit/回归监控，**不启用 `drop`，不做基于 unverified 的 severity 降级，Phase 6 参考暂缓**。
- 结论：RQ-06 的“严格/丢弃对照与是否调整默认模式”已有结论，标 DONE；后续不再单独推进。

