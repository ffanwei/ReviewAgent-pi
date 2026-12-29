# RQ-23（阶段六）VerificationPack 与验证工具预算失衡

- 来源：2026-12-29 AACR 三轮 session/audit 分析（`research/20261229-aacr-context-sessions-ocr-compression.md`）。
- 证据：
  - `limits.verification.contextPackMaxChars=32000`：r2 有 26/138 个任务发生 `verification.contextTruncated`（10 仅 diff 截断、9 diff+phase4Facts 截断、7 走极端紧凑候选兜底）；r1 25、norepair 28。
  - 验证工具预算耗尽：r2 84/138 任务、按 shard audit 135/147（91.8%）；r1 85、norepair 87。
  - 26 个 pack 截断任务中 23 个同时工具预算耗尽；r2 全部 942 个候选仍有真实裁决（0 synthetic），但预算耗尽后按默认 KEEP 收口，存在验证质量风险。
- 待分析 / 验证：
  - 评估 `contextPackMaxChars` 上调（如 48k/64k）或按候选数/风险动态分配，优先保留候选 hunk 窗口与关键事实；
  - 评估验证工具预算按候选数/风险/ deep 数动态分配，预算耗尽前注入收敛提示而非直接硬停；
  - 对照指标：验证工具预算耗尽率、pack 截断率、拒绝/保留分布、最终 P/R/B、token 与耗时。
- 验收方向：pack 截断与验证预算耗尽显著下降，KEEP 兜底减少且 P/R/B 提升或持平、成本可控；补相关测试。
