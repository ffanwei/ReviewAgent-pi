# 0143. 规则 Skill 候选优先于通用检视候选

**后续修订**（[ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md)，2026-12-08）：优先级扩为「流程 Skill > 规则 Skill > 通用主候选」；本文的「规则 Skill > 通用主候选」与 `priority: "skill"` 机制保留，流程 Skill 批次只是排在规则批次之前。

**状态**：已接受（2026-12-08，用户决策）
**关联**：[ADR-0014](0014-rule-skill-review-pass-after-candidates-phase.md)（决策 9：候选门之前跨 skill 合并；本文改其优先级）、[ADR-0110](0110-semantic-aware-skill-candidate-merge.md)（同根因判定口径；本文只改胜负方）、[ADR-0140](0140-generic-review-suppress-rules.md)（通用检视抑制）
**范围**：只改 `gate/candidate-merge.ts` 的合并优先级与规则 Skill 归并调用的入参；同根因判定、候选门、Phase 6 指令、工具面不变。

## Context

ADR-0014 决策 9 / ADR-0110 的预合并是**主候选优先**：主会话（Phase 5）候选先占同根因键且永不被丢弃，skill 候选与主候选重复时被合并。这对「通用检视 + 用户规则 Skill」同时命中同一缺陷的场景不利：

- 用户显式装载的规则 Skill 是本仓规则的真源，产出的候选通常带规则 id、证据更贴规则；
- 主会话的通用候选只是同一缺陷的另一种表述，却因为先占键而成为 Phase 6 的唯一代表；
- tips 的 `skillName`（ADR-0133）也随之丢失——用户无法看出该意见来自其规则包。

通用检视抑制（ADR-0140）只能覆盖「可测试性 / 可读性」等软类别，无法表达「规则 Skill 权威性更高」这一通用偏好。

## Decision

`mergeSkillCandidates` 新增 `priority?: "primary" | "skill"`：

- **`"primary"`（缺省）**：保持 ADR-0014 / ADR-0110 的旧行为——主候选先占键、永不被丢弃；skill 候选重复被合并。Phase 5 的六镜头二次扫描（`phase5-sweep`）仍用这一档，行为零变化。
- **`"skill"`**：规则 Skill 优先。
  - 批次按 **CLI 传入顺序**依次占键：多个 skill 重复时第一个批次胜出；
  - 同一批次内先出现者胜出（与旧口径一致）；
  - 主候选最后并入，与 skill 同根因的重复被合并，计入 `mergedPrimaryCount`；
  - 不与任何 skill 重复的主候选原样保留；
  - `survivingBatches` / `mergedCounts` 语义不变：`mergedCount` 现在只统计「与更早 skill 批次重复」被合并的 skill 候选；
  - schema 非法候选仍不参与去重、不占键。

规则 Skill 归并调用（`loop/agent-review-loop.ts` 的 Phase 5 之后 skill 会话合并）改传 `priority: "skill"`。候选流顺序不变（存活主候选在前、存活 skill 候选追加在后）；只有同根因冲突时代表项由主候选换成 skill 候选，下游 tips / MCP 里的 `skillName` 因此出现。

## Options（为什么不是别的）

- **保持主优先，只调 tips 展示**：同一缺陷仍只保留主候选，规则 id / `skillName` 仍丢失；否。
- **全部 skill 优先、phase5-sweep 也改**：sweep 是主会话内部的二次扫描，改动会改变无 skill 路径行为；否。
- **按 severity / 类别决定胜负**：规则未给出、难以解释，且与「用户规则 Skill 是权威来源」的产品定位不符；否。
- **保留双方，交给 Phase 6 裁定**：同一缺陷在候选清单里重复出现，Phase 6 成本上升且仍可能选错；预合并已经以同根因判定保证了「同一条缺陷」；否。

## Consequences

- **正**：同一缺陷由规则 Skill 候选代表，Phase 6 裁决与 tips / MCP 上报保留 skill 来源与规则 id；
- **正**：多个 skill 之间的胜负稳定可预期（CLI 顺序第一个）；
- **负 / 风险**：
  - 主候选可能被合并，若规则 Skill 候选证据更弱，最终意见质量取决于该 skill；错误成本从「通用候选」转移到用户规则包；
  - 无冲突候选的顺序与请求字节不变，冻结 trace 回放不需要重录；但有同根因冲突的 run 才会改变代表项，历史审计间 `mergedCount` 不可直接同比（与 ADR-0110 同类风险）。
- **中性**：无规则 Skill 的 run 完全不变（不走该合并）；Phase 5 六镜头扫描不变；tips 全量投影（ADR-0106）不变。

## 验收

1. skill 优先时，与 skill 同根因的主候选被合并，skill 候选进入候选流，`mergedPrimaryCount` 计数。
2. 多个 skill 重复时，CLI 顺序第一个批次胜出。
3. 不与 skill 重复的主候选原样保留。
4. 无 skill 会话时主候选原样返回（`mergedPrimaryCount = 0`）。
5. phase5-sweep 合并仍为主优先，行为与旧版一致。
6. 全包测试、typecheck、build 与 replay 六场景全绿。
