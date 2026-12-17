# SK-01 · Skill-only 检视模式

## 1. 诉求

生产用户希望**跳过我们的通用检视**，只使用他们传入的 Skill 进行检视；
可能同时使用规则 Skill（`--rule-skill` / `--rule-skill-zip`）。

默认行为不变：不传新开关时，仍是“通用六阶段 + Skill 叠加”。

## 2. 当前行为

- `--skill` 是**流程 Skill**（用户自定义检视方法/流程）；
- `--rule-skill` / `--rule-skill-zip` 是**规则 Skill**（项目/组织规则包）；
- 两类 Skill 都在主会话 Phase 5 之后、Phase 6 之前，各自从 Phase 5 快照分叉独立运行；
- 候选归并优先级：流程 Skill > 规则 Skill > 通用主候选；
- 也就是说，**通用检视始终先跑**，Skill 只是叠加，不能替代。

依据：ADR-0144、ADR-0143。

## 3. 要解决的问题

1. 通用检视的候选/提示词可能干扰用户 Skill 的口径；
2. 用户只想为自己的规则/流程付费，不想为通用检视付费；
3. 用户可能希望在通用检视“不该报”的类别（风格/文档/测试/存量问题）上，
   由自己的 Skill 决定是否报。

## 4. 设计选项（待讨论）

### A. 只丢通用候选，仍跑通用六阶段

- 保留 Phase 1–5 以准备上下文；
- Phase 5 后丢弃主候选，只保留 Skill 批次，Phase 6 只裁定 Skill 候选；
- 改动最小，但**没有真正省掉通用检视成本**。

### B. 跳过 Phase 5 通用候选生成，保留 Phase 1–4 上下文准备

- Phase 1–4 继续跑，Phase 5 不产出通用候选；
- Skill 会话从 Phase 4 后的消息快照分叉；
- Phase 6 只裁定 Skill 候选；
- 比 A 省，但仍付 Phase 1–4 的成本。

### C. 完全跳过通用六阶段，Skill 直接从初始 diff 分叉

- 只做 admission / 分片 / diff 解析；
- Skill 会话以“初始 diff 消息”为种子，不再有通用 Phase 1–5；
- 需要新的收口层（候选归一化 + Phase 6 或 Skill-only finalizer + tips 投影）；
- 最符合“只使用用户 Skill”，但改动最大，输出质量风险最高。

> 初步倾向：先确认用户说的“跳过通用检视”是**不要通用意见**还是**不要通用 token**。
> 如果是前者，A/B 就够；如果是后者，必须走 C。

## 5. 关键约束

- **不能默认回退通用检视**：Skill-only 下通用检视失败/为空，不应偷偷跑通用；
- **Skill 候选的 scope 由 Skill 决定**：Phase 6 的“必须本次变更引入/加重”等通用判据
  可能与用户 Skill 冲突；Skill-only 下需要明确 Phase 6 是否仍套通用判据；
- **输出契约不变**：`reviews_en.json` / `reviews_tips_zh.json` 的 finding schema、tips 四段式、
  `source`（flow-reviewer / rule-reviewer）保持；
- **genericReview 抑制**：Skill 候选已天然豁免（ADR-0140），Skill-only 下不应再套通用抑制；
- **失败语义**：`--strict-rule-skill` 的严格/降级语义要沿用；全部 Skill 失败时返回显式空结果，
  还是 fail fast，需要定；
- **安全边界**：Skill 会话带 `bash` 工具；生产用户传入的 Skill 等于可执行代码，
  Skill-only 模式需要显式开关 + 审计 digest，不能默认开启；
- **分片/成本**：Skill-only 仍可能分片；每片 × 每个 Skill 的会话成本要单独核算。

## 6. 需要用户确认的问题

1. “跳过通用检视”是指**不要通用意见**，还是**连通用 Phase 1–4 的上下文准备也不要**？
2. 主输入是 `--skill`（流程 Skill），对吗？`--rule-skill` 是可选的第二车道；
   只传 rule skill、不传 flow skill 时，是否也允许 skill-only？
3. Skill 加载失败 / 零候选时：fail fast，还是返回空结果？**绝不回退通用检视**，对吗？
4. Skill-only 是否仍要 Phase 6 复核？如果要，Phase 6 应服从 Skill 的 scope
   （允许存量/风格/文档/测试），还是继续用通用“本次变更引入”判据？
5. 输出是否仍要求 `reviews_en.json` + `reviews_tips_zh.json` 双产物？
   `source` 只允许 flow-reviewer / rule-reviewer，不出现 common-reviewer，对吗？
6. 范围是 MR、repo，还是两者都要？
7. 开关形态：CLI `--skill-only`、配置 `limits.review.scope`，还是两者都要？
8. 生产环境是否接受用户 Skill 执行 `bash`？如果不接受，Skill-only 需要单独的沙箱/工具面。
