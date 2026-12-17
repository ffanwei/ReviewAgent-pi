# 0153. Skill-only 检视模式：跳过通用检视，只跑用户 Skill

**状态**：已接受（2026-12-17）
**关联**：[ADR-0139](0139-large-mr-admission-sharding-budget.md)（大 MR 准入 / 分片 / 预算）、[ADR-0140](0140-generic-review-suppress-rules.md)（通用抑制）、[ADR-0143](0143-skill-first-candidate-priority.md)（skill 候选优先）、[ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md)（车道与归属）、[ADR-0145](0145-reviews-all-skill-attribution.md)（`reviews_all` skill 归属）、[ADR-0146](0146-lite-shard-files-and-tool-budget.md)（lite 分片与工具预算）、[ADR-0108](0108-skill-session-parse-retry-and-contract.md)（skill 会话解析契约）
**范围**：MR 检视（`review`）新增 `--skill-only` 模式：跳过通用 Phase 1–5 候选生成，只跑用户传入的流程 Skill（`--skill`）与规则 Skill（`--rule-skill*`），新增 `review.submit_candidates` 输出契约、Skill 口径 Phase 6、失败语义与审计。默认路径（不传旗标）逐字节不变。`repo-review`、整份 MR、模型上下文压缩不在本 ADR。

## Context

生产用户诉求：跳过通用检视，只用他们传入的 Skill 检视（可能只有 ruleSkill）。现状不满足：

1. 通用六阶段总是先跑（Phase 1–5 生成主候选），Skill 会话在 Phase 5 之后追加、种子是主会话 Phase 5 快照——没有通用会话就没有 Skill 检视；
2. Skill 会话输出靠文本 JSON 解析（`parseCandidatesReply`），格式不合规只能靠一次解析重试；
3. 通用口径（Phase 5「不要报存量 / 测试 / 文档 / 风格」、Phase 6「不是本次变更引入即驳回」、`findingScope` hunk 过滤）会系统性压制用户 Skill 想要报的东西——lite 实测里模型明确跳过存量 `price_order` 连接泄漏；
4. lite 模式（ADR-0146）跳过 Phase 1–4 但仍跑通用 Phase 5，不是答案。

真实 session 实测（`large-mr` 夹具，9 文件）：lite9（10 文件/片单片）33 findings、39/78 期望行命中；lite5（5 文件/片两片）44 findings、52/78；full5 52 findings、57/78；diffOnly 无工具 33 findings、43/78。结论：5 文件/片明显优于 10 文件/片；lite 的确定性脚手架（初始 diff + 计划）是 Skill-only 的正确底座；通用口径抑制是 Skill 检视的主要损失源。

## Decision

### 1. CLI 契约

- `--skill-only`：无值布尔旗标，仅 `review` 子命令；
- 必须至少传一个 `--skill` / `--rule-skill` / `--rule-skill-zip`，否则用法错误（不落 run）；
- rule-only 合法：只有 `--rule-skill*` 也可以，来源 `rule-reviewer`；
- 装载后无可用 Skill（全部降级 / 空）→ fail fast 非零，不回退通用检视；
- `repo-review` 显式报「暂不支持 `--skill-only`」；
- v1 只加 CLI 旗标，不新增配置键；`--lite` 配置与 skill-only 并存时 skill-only 优先，不生成 lite 计划。

### 2. 执行链路

```
admission / mrFilter / boundary / shard
        ↓
初始 diff 消息（每片：片内 diff + 其他文件路径摘要，沿用 composeShardInput）
        ↓
每个 Skill 独立 Agent（流程 → 规则，八工具 + bash）
        ↓
normalize + 跨 Skill 合并（流程 > 规则，ADR-0143）
        ↓
Skill 口径 Phase 6 证据核验（一次/片，无候选跳过）
        ↓
候选门 → tips 修复 → findings → 跨片合并 / 产物落盘
```

- 不创建、不 prompt 通用主会话 Phase 1–5；Skill 会话种子 = **初始上下文消息**（不是 Phase 5 快照）；
- 固定 1 轮；每 Skill 会话独立（互不可见、ledger 独立）；
- 分片缺省 **5 文件/片**（依据 lite5 vs lite9 实测），10 作为配置备选；
- `review.get_diff` 不暴露（diff 已在初始消息）；`coverage.repair` 强制关闭（它是通用候选生成）；lite 计划 / Phase 5 sweep / 语言规则不运行。

### 3. Skill 检视权威

SKILL.md 对**规则、范围、严重级、报告类别**有最终解释权（含存量问题 / 测试 / 文档 / 命名 / 格式 / 风格）。宿主只强制：

- Finding schema（结构合法）；
- 证据存在性（`evidence.mode` 沿用配置：warn 留痕 / drop 丢弃）；
- 安全边界（bash / 工具预算）；
- 去重（mergeKey）。

`findingScope` 在 skill-only 下**默认关闭**（Skill 可报存量 / 整文件问题），配置可重开。通用 Phase 6 判据（「不是本次变更引入 / 不在 hunk 内 / 属于风格文档测试存量」）不适用于 Skill 候选。

### 4. `review.submit_candidates` 输出契约（Skill-only 的 Skill 会话专属工具）

```jsonc
{
  "candidates": [ /* Finding schema，允许空数组 */ ],
  "files": [
    { "file": "<片内仓库相对路径>", "status": "checked" | "skipped", "reason": "<skipped 必填>" }
  ]
}
```

- `candidates` 必填（可空）；`files` 必填且片内每个文件恰好一条；`skipped` 必须带非空 `reason`，`checked` 可空；
- **覆盖证明**（Skill 覆盖证明）：缺失 / 非法 → 工具返回具体 schema 错误、模型同会话重试；仍缺失记审计 `coverageMissing`，不 fail；
- 多次提交：候选按现有 mergeKey 口径合并去重（后提交覆盖同键），`files` 取最后一次；
- 最终文本忽略；没调用提交工具时走文本解析 → adapter 回合 → one-shot 转换兜底；
- 审计 `submission: "tool" | "text" | "adapter" | "one-shot"`（每 Skill）；
- 仅 skill-only 的 Skill 会话暴露该工具；主会话与默认 Skill 会话工具面不变。

### 5. Skill 口径 Phase 6

- 每片一次验证调用；无候选跳过；保留 Phase 6 工具与 phase6 预算；
- 指令只核验「证据是否真实支撑结论」；不得以通用判据驳回（见决策 3）；
- 拿不到 verdict（解析失败 / 超时 / provider error）→ **确定性接受全部存活候选**（不静默丢候选），审计 `verifyFallback`；显式 `pass:false` 仍尊重；
- 确定性收口（零 Phase 6，全部合成 `{pass:true, reason:"skill-only"}`）作为后续可选开关，不是 v1 默认。

### 6. 宿主模型调用白名单

Skill-only 下除 Skill 会话外，宿主模型调用只允许：

- Skill 口径 Phase 6 核验；
- candidate schema repair（`candidateRepair`，开）；
- adapter / one-shot 输出兜底（开）；
- tips LLM 短修复**默认关**（可配置开）；确定性 tips 修复始终开。

这些调用只做证据核验或格式修复，**不生成通用候选**。

### 7. 失败语义

| 场景 | 退出 | 产物 |
|---|---|---|
| 全部 Skill 成功、0 候选 | 0 | 空 findings + audit（合法空结果） |
| 部分 Skill 会话失败 | 0 + stderr/audit 警告 | 存活 Skill 的 findings |
| 全部 Skill 会话失败 | 非零 | 失败原因；绝不写「成功 0 条」 |
| 装载后无可用 Skill | 非零 | fail fast，不落 run |
| Phase 6 无 verdict | 0 | 确定性接受 + `verifyFallback` |

v1 不设 `--strict-skill`（部分失败即非零），后置。

### 8. 上下文管理

v1 只做**确定性预算**，不引入模型压缩：种子 = 片 diff + 其他文件摘要（`contextSummaryChars`）；工具结果 / bash / 工具调用上限沿用现有配置；每 Skill 独立 Context Ledger；不共享可变 history（共享不可变初始 pack + system prompt，利于 prefix cache）；审计每 Skill 的 seed / 工具字符数。上游 `pi-agent-core` 的 `CompactionSettings` / `compact()` 接入是独立改造，不在本 ADR。

### 9. 审计与输出

- `SkillOnlyAuditRecord { enabled, phaseProfile: "skill-only", skippedPhases:[1..5], maxRounds:1, verify, verifyFallback?, shardCount, skillCount, submission?, coverageMissing? }`；
- `phaseLog`：只有 Evidence Verification；`requests[]` 只有 Phase 6（Skill 会话走独立转录）；`usage` 从 `source="skill"` + Phase 6 汇总；`runId`/`firstRequestAt` 取最早 Skill 请求；
- `source` 只出现 `flow-reviewer` / `rule-reviewer`；`skillByMergeKey` 覆盖全部 findings；
- 输出三件套（ADR-0152）契约不变；覆盖账本 `notReached` 标注「无 finding signal」；
- CLI 阶段标签不写「六阶段审计」。

### 10. 兼容边界（默认路径零改动）

新契约（submit 工具 / Skill 检视权威提示词 / Skill 口径 Phase 6 / findingScope 关）**只在 `--skill-only` 生效**。默认路径含默认 Skill pass 的文本契约与通用 Phase 6 判据保持现状，冻结 trace（`rule-skill-single-finding` 等）与现有回归逐字节不变。

## Consequences

- **收益**：生产用户获得「只跑我的 Skill」的检视模式；Skill 想报的存量 / 风格 / 文档问题不再被通用口径压制；输出格式从「祈祷模型回合法 JSON」变成结构化工具契约 + 三级兜底；失败诚实（全失败非零，不伪装 0 条）。
- **成本**：`shards × skills` 会话数（每片每 Skill 一个会话）；宿主多一条 submit 工具与覆盖证明链路；Skill 会话种子从 Phase 5 快照改为初始上下文，意味着 Skill 失去主会话已检索的上下文，需要自己用工具补。
- **风险与对策**：格式不合规 Skill → in-session 重试 + 三级兜底 + `submission` 审计；Phase 6 失效 → 确定性接受 + `verifyFallback`（宁多报不静默丢）；覆盖不报 → `coverageMissing` 审计（不 fail，保留 Skill 方法自主权）。
- **验收**：现有测试全绿（默认路径零 diff）；`large-mr` 默认/lite/skill-only 三组（skill-only 断言通用 Phase 1–5 请求 = 0）；`synthetic-defect-resource-leak` 与 `real-defect-url-injection`（VUL4J-38）真实命中；失败语义测试；不对 finding 数量设硬门槛。

## Alternatives

1. **失败时回退通用检视**：否决。用户明确要求跳过通用；回退会烧双份钱且结果口径混血。全失败直接非零。
2. **v1 整份 MR 不分片**：后置（P2 `--skill-scope whole`）。大 MR 不分片会爆上下文；先按片拿稳，5 文件/片有 lite5 vs lite9 实测支撑。
3. **v1 引入模型上下文压缩**：后置。确定性预算先兜住；上游 compaction 接入是独立改造。
4. **`--strict-skill` 部分失败即非零**：后置。v1 默认部分失败 exit 0 + 警告，生产先用起来再决定要不要更硬。
5. **默认路径同时切换 submit 工具**：否决。会动冻结 trace 与一批回归断言；新契约只在 skill-only 生效（决策 10）。
6. **确定性收口（无 Phase 6）作为 v1 默认**：后置为可选开关。Phase 6 的证据核验对「Skill 幻觉行号」有实测价值，默认保留。
7. **同时做 repo-review**：后置。`repo-review` 的组级聚合 / resume / skill 指纹是独立工作量。
8. **新增配置键开关**：否决（v1）。CLI 旗标足够，避免配置矩阵分裂；分片 10 文件备选与 tips LLM 修复等走现有配置键。

## References

- `.scratch/exp-skill-only/issues/SK-01/plan-v0.1.md`：方案全文与 Q1–Q17 决策表
- `.scratch/exp-skill-only/issues/SK-01/discussion.md`：现状分析、lite session 实测、需求与方案讨论归档
- `docs/design/大diff跳过与分片-lite-工具预算-最终方案.md`：lite 设计（Skill-only 的脚手架来源）
