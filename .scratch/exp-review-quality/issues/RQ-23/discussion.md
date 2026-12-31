# RQ-23 讨论

## 2026-12-29 · 初始立项（阶段六 pack 截断与验证预算耗尽）

- 来源：RQ-18 工具设计分析归档；`research/20261229-aacr-context-sessions-ocr-compression.md`。
- 现象：r2 VerificationPack 截断 26/138（10 仅 diff、9 diff+facts、7 紧凑兜底）；验证工具预算耗尽 84/138 任务 / 135/147 shard audit（91.8%），23/26 截断任务同时耗尽；942 候选均真实裁决但耗尽后默认 KEEP 收口。
- 待办：见 ticket.md（pack 预算/内容优先级、验证预算动态分配与软收敛、P/R/B 与成本对照）。

## 2026-12-31 · RQ-23 实施、离线验证与 8-PR judge 对照

- 实现：
  - `packages/review-pi/src/finding/selection.ts`：超限路径按候选 severity/confidence 排序并优先选择覆盖候选行的 hunk（无覆盖取最近），超大 hunk 截取候选行附近窗口；保留 Phase 4 事实；候选字段必要时两级压缩；未超限 fast path 字节不变。
  - `computeVerificationToolBudget` 正式使用 `toolBudgetPerCandidate` / `toolBudgetPerCandidateHighRisk`（高风险：riskClass=High、P0–P1、高风险类别/规则前缀），deep 候选累计，仍受 shard clamp+sizeBonus 与 per-PR cap 约束；`agent-review-loop.ts` 在剩余预算进入软阈值时通过 `agent.steer()` 注入收敛提示，硬耗尽仍默认 KEEP。
  - 默认 `verification.contextPackMaxChars` 32,000→64,000；`PiAgent.example.jsonc`、`config.ts`、ADR-0157 同步。
- 离线验证（不重跑模型/judge）：`research/20261231-rq23-offline-pack-simulation.{mjs,json,md}` 用历史请求与 diff 重建 634 个去重 VerificationPack。旧截断 82/634（12.9%）；新 32k 排布 79/634、48k 12/634、64k **0/634**；平均 pack 约 21.5k 字符。
- 测试：`packages/review-pi` 全量 159 文件 / 1857 passed / 1 skipped；`pnpm typecheck`、`pnpm build:dist`、`pnpm test:replay` 6/6 PASS。新增 pack 重排/窗口、预算计算与软提示集成测试。
- 真实 8-PR smoke（`work/aacr/results/v2_1/reviewpi/20261231-rq23-smoke-r2/`，基准配置，8 并发）：8/8 ok，0 failed/skipped，findings 31（2/5/3/2/3/4/4/8）。audit 仍有 1/8 `contextTruncated=true`（alibaba）、1/8 `budgetExhausted=true`（keycloak）。
- judge 对照（deepseek-v4-pro，8 并发，1 轮，22 GT，无 connection error）：RQ-23 smoke 31 条 / 命中 12 / 覆盖 GT 12/22，P 38.7 / R 54.5 / B 45.3；RQ-23 前同 8 PR smoke 28/11/11，P 39.3 / R 50.0 / B 44.0；旧 full139 同子集 r1/r2/r3 B 51.1/58.8/38.5。相对 RQ-23 前 ΔP −0.6 / ΔR +4.5 / ΔB +1.3pp，落在三轮波动内，不能判定提升或回退；主要变化为 keycloak +1 命中/覆盖、bitcoin 多 4 条未命中。
- 结论：机制改动、离线 pack 截断清零、测试与真实链路验证完成，标记 DONE；真实质量与预算耗尽率收益仍需 target12/full139 多轮验证，smoke 残余 1/8 截断/1/8 耗尽留作后续观察。
