# exp/skill-only · 任务总表

分支：`exp/skill-only`（基线 `dev` @ `8562dd8`，v0.7.5）
工作区：`.claude/worktrees/exp-skill-only`

近期目标：**Skill-only 检视模式**——生产用户可以跳过通用检视，只运行其传入的
流程 Skill（`--skill`），可选规则 Skill（`--rule-skill` / `--rule-skill-zip`）。
现有默认行为（通用检视 + Skill 叠加）不变。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| SK-01 | Skill-only 检视模式：跳过通用候选生成，仅跑 flow / rule skills | DONE | ADR-0153 + 全链实现：1713 用例全绿（默认路径零改动）；Q15 真实回归全绿——large-mr skill-only 74 条（通用 P1–5 请求=0、source 只 rule、覆盖证明完整）、GEN-RES-001 命中、VUL4J-38/CVE-2014-4172 命中（见 skillonly-regression/REPORT.md，2026-12-17） | [discussion](issues/SK-01/discussion.md) · [方案](issues/SK-01/plan-v0.1.md) · [ADR](../../../docs/adr/0153-skill-only-review-mode.md) · [回归报告](../skillonly-regression/REPORT.md) |

## 背景入口

- 两类 Skill 的既有分车道语义：`docs/adr/0144-flow-skill-vs-rule-skill-and-mcp-attribution.md`
- Skill 候选优先于通用候选：`docs/adr/0143-skill-first-candidate-priority.md`
- 当前 Skill 会话实现：`packages/review-pi/src/knowledge/skill-pass.ts`
- 当前主链：`packages/review-pi/src/loop/agent-review-loop.ts`（Phase 5 → Skill → Phase 6）
