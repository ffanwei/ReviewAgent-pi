# R-26 · lite 阶段档

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

文件数超过阈值时整份 MR 走 lite：

- 触发：整份 MR 判定一次，`dispatchFiles > lite.minFiles`（或 `mode=on`）；
- 只执行 Phase 5 / Phase 6，Phase 1–4 跳过；
- 固定 1 轮，`complete=false` 也不开第二轮；
- 阶段编号保持 `Phase 5 of 6` / `Phase 6 of 6`；
- 系统提示词与 Phase 5 消息增加 lite 说明；full 路径字节不变；
- 审计记录 `lite`：trigger / skippedPhases / phaseProfile / maxRounds；
- 语言缺陷清单仍在 Phase 5 注入。

## 实现

- `run/review-run.ts`：`decideLite`；`PreparedReview` / `ReviewRunContext` / `ReviewPassInput` 透传。
- `loop/agent-review-loop.ts`：起始 phase、maxRounds=1、轮次重置保护、`audit.lite`。
- `run/review-pass.ts`：lite 系统提示追加段 + Phase 5 lite 前缀。
- `contracts/run.ts` / `audit/audit-writer.ts`：`LiteAuditRecord`。
- 测试：`agent-review-loop.test.ts`、`review-run.test.ts`、`review-admission.test.ts`。

## 验收

- lite 单遍只发 2 个请求，phaseLog 只有 Deep Reasoning / Evidence Verification。
- `complete=false` 仍只 1 轮。
- 21 文件 → 5 片，每片 lite；审计 trigger = `dispatchFiles=21>20`。
- system prompt 含 lite 说明；Phase 5 消息含 lite 前缀与语言缺陷清单。
- full 路径请求字节不变。

## 证据

- 单测：`agent-review-loop.test.ts` lite 两阶段 / complete=false 不续轮；`review-run.test.ts` system prompt + Phase 5 前缀 + 语言规则 + audit.lite；`review-admission.test.ts` 21 文件 auto 触发 → 5 片。
- 全包 138 files / 1561 passed / 1 skipped；`typecheck` 通过。
- 说明：lite 只改 MR 路径；repo 路径仍走 `SCAN_SYSTEM_PROMPT` 与六阶段配置。
