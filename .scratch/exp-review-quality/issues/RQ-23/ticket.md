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
- 2026-12-31 实施与验证结果（DONE，质量多轮对照未做）：
  - 已实现：`buildVerificationPack` 超限时按候选 severity/confidence 优先保留候选锚定 hunk 与 Phase 4 事实、超大 hunk 取候选行窗口；`computeVerificationToolBudget` 接入每候选/高风险预算并与 shard/per-PR 上限取小；`shouldWarnVerificationBudget` 在耗尽前注入软收敛提示；默认 `contextPackMaxChars` 32,000→64,000；ADR-0157 已追加修订。
  - 离线重建历史 634 个去重 VerificationPack：旧截断 82/634（12.9%），新排布+64k 后 0/634；平均包体约 21.5k 字符。产物 `research/20261231-rq23-offline-pack-simulation.{md,json,mjs}`。
  - 测试：`packages/review-pi` 159 文件 / 1857 passed / 1 skipped；typecheck、build、replay 6/6 通过。
  - 真实 8-PR smoke（基准配置，deepseek-v4-pro judge 单轮，22 GT）：8/8 ok；findings 31，命中 12，覆盖 GT 12/22，P/R/B 38.7/54.5/45.3；RQ-23 前同 8 PR smoke 为 28/11/11，P/R/B 39.3/50.0/44.0，差异落在旧三轮同子集波动范围（B 38.5–58.8），不能判定质量提升；smoke audit 仍有 1/8 pack 截断、1/8 预算耗尽。
  - 局限：未跑 target12/full139 多轮，真实 P/R/B 与预算耗尽率收益仍待验证。
