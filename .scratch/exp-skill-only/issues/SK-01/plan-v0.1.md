# SK-01 · Skill-only 检视模式方案 v0.1（供评审）

> 目标读者：产品 / 内核实现 / 生产接入。  
> 依据：当前 `exp/skill-only` 代码、lite 三组真实 session 实测（lite9 / lite5 / full5）、
> `docs/design/大diff跳过与分片-lite-工具预算-最终方案.md`、ADR-0014 / 0143 / 0144。

## 已确认决策（2026-12-17）

| # | 决策 |
|---|---|
| Q1 | 跳过 Phase 1–5 的通用候选生成；保留一次 Skill 口径 Phase 6 证据核验；只允许格式修复类宿主调用；不生成通用候选 |
| Q2 | SKILL.md 对规则/范围/严重级/类别有最终解释权（含存量问题/测试/文档/风格）；宿主只强制 Finding schema、证据存在性、安全边界、去重；`findingScope` 默认关、配置可重开 |
| Q3 | v1 按片检视，默认 5 文件/片；10 文件/片作为配置备选；整份 MR 后置 |
| Q4 | v1 只覆盖 MR `review`；`repo-review` 后置 |
| Q5 | v1 只加 CLI `--skill-only`，不新增配置键 |
| Q6 | `review.submit_candidates` 作为 Skill 会话的主输出契约；文本解析 / 适配回合 / 一次性转换是兜底 |
| Q7 | 全部 Skill 失败 → 非零；部分失败 → 输出 + 警告 exit 0；零候选 → 合法空结果；v1 不设 `--strict-skill` |
| Q8 | Phase 6 拿不到 verdict（解析失败/超时/provider error）时回落确定性接受，审计 `verifyFallback`；显式 `pass:false` 仍尊重 |
| Q9 | 宿主模型调用白名单：Phase 6 + candidate schema repair（开）+ adapter/one-shot 兜底（开）；tips LLM 短修复默认关；确定性 tips 修复始终开 |
| Q10 | `review.submit_candidates` 要求每个 Skill 报片内逐文件覆盖（`checked`/`skipped` + reason）；缺失由工具就地校验/一次适配重试，仍缺失记审计 `coverageMissing`，不 fail |
| Q11 | v1 只做确定性预算，不引入模型压缩；不新增上下文配置键，沿用现有 split / 工具 / bash 上限；审计报 seed/tool 字符数 |
| Q12 | 生产直接调 `review-pi` CLI；v1 只做直接 CLI，`skills/review-pi` wrapper 的 `--skill` / `--skill-only` 透传后置（P1/P2），并修其过时文档 |
| Q13 | `--skill-only` 允许 rule-only（只传 `--rule-skill*`）；至少一个非降级 Skill 即可；rule-only 来源 `rule-reviewer` |
| Q14 | 新契约 / Skill 检视权威提示词 / Skill 口径 Phase 6 **只在 `--skill-only` 生效**；默认路径（含默认 Skill pass）逐字节不变 |
| Q15 | 验收矩阵：现有测试全绿 + `large-mr` 默认/lite/skill-only 三组 + `synthetic-defect-resource-leak` + `real-defect-url-injection`（VUL4J-38）+ 失败语义测试；阈值只看缺陷命中 / 请求计数 / 输出契约，不对 finding 数设硬门槛 |
| Q16 | `review.submit_candidates` 按 §3.4 定稿：`candidates` 必填可空；`files` 必填且每片内文件恰好一条（`skipped` 必填 `reason`，`checked` 可空）；schema 错误工具返回、会话内重试；多次提交按现有 mergeKey 口径合并（后覆盖同键），`files` 取最后一次；最终文本忽略；无工具调用走文本解析 → adapter 回合 → one-shot 兜底 |
| Q17 | 方案确认后、写代码前先落 `docs/adr/0153-skill-only-review-mode.md`，记录 Q1–Q16 取舍与被拒选项 |

> 术语已同步到 `CONTEXT.md`（Skill-only 检视模式 / 通用检视 / Skill 输出契约 / Skill 检视权威 / Skill 检视单元 / Skill-only 失败契约 / 宿主模型调用 / Skill 口径 Phase 6 / Skill 覆盖证明）。

## 0. 目标与非目标

### 目标

生产用户通过 CLI 显式开启 Skill-only：

- **不跑通用检视**（Phase 1–5 的通用候选生成）；
- 只运行用户传入的流程 Skill（`--skill`）和/或规则 Skill（`--rule-skill` / `--rule-skill-zip`）；
- 输出契约不变：英文 findings + 中文 tips；`source` 只出现 `flow-reviewer` / `rule-reviewer`；
- **绝不回退**通用检视；
- 默认路径（不传 `--skill-only`）逐字节不变。

### 非目标（v1）

- 全仓 `repo-review` 的 Skill-only（v2 再接）；
- 整份 MR 的 Skill（v1 仍按分片；`--skill-scope whole` 后置）；
- 模型级上下文压缩（v1 只做确定性预算，见 §8）；
- 新的 MCP 字段 / 新的 Finding schema；
- 把通用 Phase 6 的判据原样套到 Skill 候选上。

## 1. CLI 契约

```bash
review-pi review \
  --repo <head 侧快照> \
  --mr-diff <diff 文件> \
  --taskId <id> \
  --skill ./my-flow-skill \
  --skill-only
```

| 规则 | 行为 |
|---|---|
| `--skill-only` | 无值布尔旗标；只加在 `review` 子命令 |
| 必须至少一个 Skill | `--skill` / `--rule-skill` / `--rule-skill-zip` 都没有 → 用法错误 |
| 装载后无可用 Skill | 全部降级 / 空名 → **fail fast**（退出非零），不回退 |
| `--strict-rule-skill` | 语义不变：装载失败即报错 |
| `--lite`（配置） | Skill-only 优先；不生成 lite 计划，审计 `phaseProfile: "skill-only"` |
| `repo-review` | v1 显式报「暂不支持 --skill-only」；v2 再接 |
| 无 Skill 候选 | 合法空结果（exit 0） |
| 部分 Skill 会话失败 | 输出 + stderr/audit 警告（exit 0）；全部失败 → 非零 |
| `--skill-only` + 无 `--skill` | 用法错误，不落 run |

## 2. 执行链路

```
admission / mrFilter / boundary / shard
        ↓
初始 diff 消息（每片：片内 diff + 其他文件路径摘要）
        ↓
每个 Skill 独立 Agent（流程 → 规则，八工具 + bash）
        ↓
normalize + 跨 Skill 合并（流程 > 规则）
        ↓
可选：Skill 口径 Phase 6 证据核验
        ↓
候选门 → tips 修复 → findings
        ↓
跨片合并 / 产物落盘
```

- **不创建/不 prompt 通用主会话的 Phase 1–5**；
- 以上整条链路只在 `--skill-only` 生效；默认路径（含默认 Skill pass 的文本契约与通用 Phase 6）保持现状、逐字节不变；
- Skill 会话种子 = **初始上下文消息**（不是 Phase 5 快照）；
- 固定 1 轮；`rounds = 1`；
- 每个 Skill 会话独立：互不可见、ledger 从空/种子分叉；
- 片内 diff / 其他文件摘要沿用 `composeShardInput`（`run/shard-planner.ts:326`）；
- 分片建议：Skill-only 缺省 **5 文件/片**（新增 `maxFilesPerShardSkillOnly`，或复用
  `maxFilesPerShard`）。依据：同样 9 文件，lite9 单篇 33 条、lite5 5+4 片 44 条，
  单条成本几乎不变；10 文件/片会放大计划截断与注意力稀释。
- `review.get_diff` 不可用（Skill-only 不需要；diff 已在初始消息）；
- 工具预算 / retrieval 预算 / skillBash 上限沿用现有配置；
- 跨片文件可读：`review.get_file` 片外文件受 `externalFileCap` 限制；
  `search_code` / `get_symbol` / `get_call_chain` 全局。

## 3. 两类 Skill 与提示词

### 3.1 车道与顺序

- 流程 Skill（`--skill`）在前，规则 Skill（`--rule-skill*`）在后；
- 两类都要求至少一个非降级；降级占位不跑会话；
- 同名跨车道保留；同车道先装载者胜出；
- 来源表：流程 → `skillName`；规则 → `ruleSkillName`（有流程时 `skillName` = 第一个流程 Skill）；
- 主会话不存在，所以 `skillByMergeKey` 覆盖全部 findings，不会出现 `common-reviewer`。

### 3.2 system prompt

在现有 `SYSTEM_PROMPT` 后追加 Skill-only 注记（新常量，默认路径字节不变）：

```
## Skill-only 运行

本次运行没有通用检视。唯一规则来源是用户提供的 Skill；
不要套用通用「只报本次变更引入/加重、不要报测试/文档/命名/格式/存量问题」的口径。
规则、范围、严重级、报告类别由 SKILL.md 决定。
```

### 3.3 Skill 调用语

`buildSkillPassInvocation` 增加 `skillOnly` 模式：

- 开头从「上面的会话是主检视会话到 Phase 5 为止的内容」改为
  「上面的会话只有本次检视的初始上下文（本片 diff / 仓库快照），没有通用检视结果」；
- 删除「不要重复主会话已报告的同一文件同一行的问题」；
- 主输出契约为 `review.submit_candidates`（§3.4）；文本只回 `{"candidates":[...]}` 仅作兜底；
- Skill-only 不需要 `explorationCoverage`（那是 lite 的契约）；改为提交工具的 `files` 覆盖证明；
- 明确「同一文件不同位置各报一条，不要为控制条数合并」——lite 实测里模型会主动合并
  SQL 注入多位置、密钥硬编码+日志等多条，导致下游 line 锚点丢失；
- 文档/说明文件是否出候选，由 SKILL.md 决定。

### 3.4 `review.submit_candidates` 契约

仅 Skill-only 的 Skill 会话暴露；主会话与默认 Skill 会话的工具面不变。

```jsonc
{
  "candidates": [ /* Finding schema，允许空数组 */ ],
  "files": [
    { "file": "<片内仓库相对路径>", "status": "checked" | "skipped", "reason": "<skipped 必填>" }
  ]
}
```

- `candidates` 必填；`files` 必填，每个片内文件恰好一条；`status="skipped"` 必须带非空 `reason`，`checked` 可空；
- 缺失/非法：工具返回具体 schema 错误，模型在同会话重提（不额外发请求）；
- 多次提交：候选按现有 mergeKey 口径（file + line + category 归一化）合并去重（后提交覆盖同键），`files` 取最后一次；
- 最终文本忽略；没调用提交工具时走文本解析 → adapter turn → one-shot 兜底；
- 审计：`submission: "tool" | "text" | "adapter" | "one-shot"`、`coverageMissing`、`verifyFallback`。

### 3.5 失败语义

| 情况 | 行为 |
|---|---|
| 装载时某包降级，但仍有可用 Skill | 继续；审计 `degradedReason`；stderr 一行 |
| 装载后 0 个可用 Skill | 报错退出（不落 run / 不调用模型） |
| 某 Skill 会话 failed（超时/provider/解析） | 记录 `failed` + `failureStage`；继续其他 Skill |
| 全部 Skill 会话 failed | 非零退出，错误包含各 Skill 的失败原因 |
| 全部成功但 0 候选 | 合法空结果（exit 0） |
| Phase 6 解析失败 | 回落确定性收口（全部候选按 pass 处理）并审计，不静默丢候选 |

## 4. 收口

### 4.1 默认：Skill 口径 Phase 6（推荐）

- 每个分片一次验证调用；无候选时跳过；
- 指令只核验「证据是否真实支撑结论」；
- **不套**通用判据：不得以「不是本次变更引入/加重」「不在 hunk 内」
  「属于风格、文档、测试、存量问题」为由驳回；
- 规则、严重级、范围以对应 SKILL.md 为准；
- 输出仍为 `{"verdicts":[...],"complete":true}`；
- 拿不到 verdict（解析失败 / 超时 / provider error）→ 回落确定性接受全部存活候选（不静默丢候选），审计 `verifyFallback`；显式 `pass:false` 仍尊重；
- 保留 Phase 6 工具与 phase6 工具预算；
- 成本：1 次/片（+ 工具预算内可能的核验工具调用）。

### 4.2 备选：确定性收口（零额外模型调用，后置）

- 不跑 Phase 6；
- 给每个存活候选合成 `{pass:true, reason:"skill-only"}` 裁决；
- 仍走 `applyCandidateGate` 的 schema / evidence / scope / 去重；
- 适合「只要 Skill 判断、不要任何通用模型意见」的生产口径；
- 通过配置/旗标切换（v1 先做 Phase 6，确定性收口作为后续开关）。

### 4.3 候选门与修复

- `applyCandidateGate` 不变：SCHEMA_INVALID → NO_EVIDENCE → EVIDENCE_UNGROUNDED
  → VERIFICATION_FAILED → OUT_OF_SCOPE → DUPLICATE_ID；
- `candidateRepair`：保留（只修 schema 信封，不改内容），有界；
- `tipsFormatRepair`：确定性修复保留；**LLM 短修复 v1 默认关闭**（避免额外通用调用），可配置开启；
- `coverage.repair`：**强制关闭**（它是通用候选生成）。

## 5. Scope / evidence / 通用机制

| 机制 | Skill-only 行为 |
|---|---|
| `findingScope` | **默认关闭**（由 Skill 决定是否报存量/整文件问题）；配置可重新开启 |
| `genericReview` 抑制 | 不生效（没有主候选；Skill 候选天然豁免） |
| `evidence.mode` | 沿用配置：`warn` 只留痕，`drop` 丢弃 unverified |
| `coverage` | findings 回填 source 改 `"skill"`；不做 `explorationCoverage`；`notReached` 仅作诊断 |
| Phase 5 sweep / lite plan / 语言规则 | 不运行 |
| `review.get_diff` | 不暴露 / 禁用 |
| MR 硬截止 / abort | 沿用；一个 Skill 会话超时不影响其他 Skill，但受外层 abort |

## 6. 输出、审计、转录

### 6.1 输出

- `reviews_all.json` / `reviews_en.json` / `reviews_tips_zh.json` 契约不变；
- `source` 只有 `flow-reviewer` / `rule-reviewer`；
- `skillByMergeKey` 覆盖全部 findings；
- 跨片 findings 合并去重沿用 `mergeShardFindings`；
- 覆盖账本/run.json/MCP 的 summary 要能看出「skill-only，无通用检视」。

### 6.2 审计

新增：

```ts
interface SkillOnlyAuditRecord {
  readonly enabled: true;
  readonly phaseProfile: "skill-only";
  readonly skippedPhases: readonly number[]; // [1,2,3,4,5]
  readonly maxRounds: 1;
  readonly verify: "phase6" | "off";
  readonly verifyFallback?: true;
  readonly shardCount: number;
  readonly skillCount: number;
  readonly submission?: "tool" | "text" | "adapter" | "one-shot"; // 每 Skill
  readonly coverageMissing?: readonly string[];                    // 每 Skill，片内缺失文件
}
```

- `phaseLog`：`verify=off` 为空；`verify=phase6` 只有 `Evidence Verification`；
- `requests[]`：只有 Phase 6 的请求；Skill 会话仍走独立转录（非测量档）；
- `toolCallLog`：主会话为空或 Phase 6 调用；Skill 工具按 `skillPassLog[].toolCallCount` 计；
- `usage`：从 usage ledger 的 `source="skill"`（+ Phase 6 的 agent）汇总；
- `rounds = 1`；
- `runId` / `firstRequestAt`：取**最早 Skill 请求**；没有 Skill 请求且全部失败 → 报错；
- 主转录：初始消息（+ 可选 Phase 6 回合）；Skill 转录按现有 `persistSkillTranscripts`；
- CLI `[time]` 标签：`skill-only` 显示 `Skill 检视` / `P6`，不要写「六阶段审计」；
- 覆盖账本：`notReached` 标注为「无 finding signal」，不要与「未检视」混读。

## 7. 失败与退出码

| 场景 | 退出码 | 产物 |
|---|---|---|
| 正常完成 | 0 | findings / tips / audit / transcript |
| 全部 Skill 成功、0 候选 | 0 | 空 findings + audit |
| 部分 Skill 会话 failed | 0（stderr/audit 警告） | 存活 Skill 的 findings |
| 全部 Skill 会话 failed | 非零 | 失败错误；不写「成功 0 条」 |
| 无可用 Skill（装载后） | 非零 | fail fast，不落 run |
| `--skill-only` 无 Skill 参数 | 用法错误 | 不落 run |
| Phase 6 解析失败 | 0（回落确定性收口） | findings + audit `verifyFallback` |

## 8. 上下文管理

### v1：确定性预算，不做模型压缩

- 种子 = 本片 diff + 其他文件摘要（`contextSummaryChars` 8k）；
- 分片：建议 5 文件/片（Skill-only 新默认），控制 seed；
- 工具结果上限 / bash 输出上限 / 工具调用上限沿用现有配置；
- Context Ledger：每个 Skill 独立；可选改进「整读后再读区间」的 containment 命中；
- 不共享可变 history；共享的只有不可变初始 pack / system prompt（利于 prefix cache）；
- 审计每个 Skill 的 seed 字符数、工具结果总量、是否截断。

### L2 后置：模型压缩

- 只在单 Skill 会话接近窗口（如 80%）时触发；
- 保留 system prompt、initial pack、SKILL.md、最近 N 轮工具结果、候选/coverage；
- 摘要调用计入 Skill usage；转录写 compaction 条目；
- 每 Skill 独立压缩，不跨 Skill 共享摘要；
- 接受一次 cache miss；只在 turn 边界做；
- 上游 `@earendil-works/pi-agent-core` 的 harness 已有 `CompactionSettings` / `compact()`，
  但本仓现在用低层 `Agent`，接入是独立改造，不放进 v1。

### 成本模型

- 每片 × 每 Skill 一个会话；CLI/审计显式报 `shards × skills`；
- 用 lite 实测做基线：5 文件/片比 10 文件/片多约 33% findings，单条成本几乎不变；
- 真正的成本杠杆是片大小、Skill 数、工具/bash 调用，而不是模型压缩。

## 9. 代码改动

| 文件 | 改动 | 量 |
|---|---|---|
| `cli/args.ts` | `--skill-only` 旗标 / 无值布尔 / 用法文本 / 校验 | S |
| `cli/main.ts` | 透传 `skillOnly` | S |
| `run/review-run.ts` | `ReviewRunInput.skillOnly`；Skill 可用性校验；分片默认值 | S |
| `run/pass-runner.ts` | `ReviewRunContext` / `ReviewPassInput.skillOnly` 透传 | S |
| `run/review-pass.ts` | Skill-only system prompt；禁 coverage.repair；传 `skillOnly`；coverage source | S/M |
| `loop/agent-review-loop.ts` | 跳过 Phase 1–5；初始消息跑 Skill；收口；firstRequestAt / transcript / audit | M |
| `knowledge/skill-pass.ts` | `skillOnly` 选项；种子语义 | S/M |
| `knowledge/skill-pass-brief.ts` | Skill-only invocation / Phase 6 候选清单 | S |
| `loop/phases.ts` | Skill 口径 Phase 6 指令 | S |
| `loop/system-prompt.ts` | Skill-only 注记 | S |
| `contracts/run.ts` | `SkillOnlyAuditRecord` | S |
| 测试 | CLI / fake-fetch 集成 / 失败语义 / 默认回归 / 分片 | M |
| 文档 | ADR-0153、使用手册、host skill 包装（如需要） | S |
| `repo-review` | 组级聚合 / resume / skill 指纹（v2） | M |

### Loop 伪代码

```ts
if (inputs.skillOnly) {
  assertUsableSkills(inputs.skillPass?.skills);
  const seed = inputs.initialContextMessages.map(toUserMessage);
  await runRoundSkillPasses(seed);          // 复用现有闭包
  firstRequestAt ??= earliestSkillRequest(); // 没有则报错
  if (verify) {
    phaseIndex = VERIFICATION_PHASE_INDEX;
    await agent.prompt(phaseMessage(phaseIndex)); // Skill 口径 Phase 6
  } else {
    roundVerdicts = syntheticPassVerdicts(roundCandidates);
    roundComplete = true;
    await finalizeRound();                   // 从 advancePhase 抽出
  }
}
```

## 10. 测试与验收

### 必测

1. 不传 `--skill-only`：现有 full / lite / 默认 Skill pass 测试与 golden 全绿，请求字节不变；
2. `--skill-only` + 1 流程 Skill：**零通用 Phase 1–5 请求**；只有 Skill + 可选 Phase 6；
3. `--skill-only` + 流程 + 规则：执行顺序、候选合并、来源字段（flow → `skillName`，rule-only → `ruleSkillName`）；
4. 分片：N 片 × M Skill；findings 合并；`shards × skills` 审计；
5. 无可用 Skill / 全部 failed → 非零；部分 failed → 输出 + 警告 exit 0；
6. `--strict-rule-skill` 装载失败 → 非零；
7. 候选门：schema / evidence / scope / dedupe；
8. `review.submit_candidates`：合法提交 / 非法 schema 会话内重试 / 多次提交合并与 `files` 取最后一次 / 缺失覆盖记 `coverageMissing` 不 fail / 无工具调用走文本 → adapter → one-shot 兜底；
9. Phase 6：显式 `pass:false` 尊重；解析失败 / 超时 / provider error 回落确定性接受并审计 `verifyFallback`；
10. 默认关闭 `findingScope` 的存量问题能产出；开启后按配置过滤；
11. 审计：`skillOnly`、`phaseLog`、`requests`、`firstRequestAt`、`skillPassLog`、usage、`submission`、`coverageMissing`、`verifyFallback`；
12. 真实夹具回归：
    - `large-mr`（9 文件）：默认 / lite / `--skill-only` 三组；skill-only 断言通用 Phase 1–5 请求 = 0、Skill 请求 > 0、`source` 只含 flow/rule；
    - `synthetic-defect-resource-leak`：真实 `review-pi --skill-only --rule-skill general-code-review` 命中 GEN-RES-001；
    - `real-defect-url-injection`（VUL4J-38）：`--skill-only` 命中真实缺陷；
    - 真实 run 留痕进 `.scratch/exp-skill-only/`。

### 验收口径

- 默认路径逐字节不变；
- skill-only 的通用阶段请求数 = 0（Phase 6 与白名单宿主调用除外）；
- 无 fallback：日志/审计中不出现通用 Phase 5 候选；
- findings 的 `source` 只有 flow/rule；
- 全部失败时绝不返回 `exit 0 + 0 findings`；
- 审计能回答：跑了几个 Skill、每个 Skill 的请求/工具/失败原因/提交方式/覆盖缺失、哪个分片、是否 Phase 6、是否 `verifyFallback`；
- 不对 finding 数量设硬门槛；只验缺陷命中、请求计数、输出契约。

## 11. 分阶段交付

### 前置

ADR-0153（`docs/adr/0153-skill-only-review-mode.md`）：记录 Q1–Q16 取舍与被拒选项，作为实现与评审锚点。

### P0（1–1.5 周）

CLI + 透传 + loop Skill-only + 初始消息种子 + `review.submit_candidates` + Skill 口径 Phase 6（含 `verifyFallback`）+ 审计 + 测试 + Q15 验收矩阵。
范围：MR only；5 文件/片；`findingScope` 关闭；`coverage.repair` 关闭。

### P1（+3–5 天）

文档/使用手册、host skill 包装透传 `--skill` / `--skill-only` 与过时文档修正。
可选：确定性收口开关（零 Phase 6）。

### P2

`repo-review` Skill-only；`--skill-scope whole`（整份 MR）；L2 上下文压缩；
可选 `--strict-skill`（任一 Skill 会话失败即非零）。

## 12. 待确认

无。Q1–Q17 已全部确认（2026-12-17）；待用户确认共识后进入 ADR-0153 与实现。
