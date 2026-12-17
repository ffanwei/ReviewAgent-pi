# SK-01 · 讨论归档

## 2026-12-15 · 需求与现状

**诉求**：生产用户希望跳过通用检视，只使用其传入的 Skill（流程 Skill `--skill`，
可选规则 Skill `--rule-skill`）进行检视；默认行为不变。

**现状**（ADR-0144 / ADR-0143）：

- `--skill` = 流程 Skill；`--rule-skill*` = 规则 Skill；
- 两类 Skill 都在主会话 Phase 5 之后、Phase 6 之前独立跑；
- 候选归并顺序：流程 Skill > 规则 Skill > 通用主候选；
- 通用六阶段始终先跑，Skill 只能叠加，不能替代。

**讨论起点**：先把“跳过通用检视”拆成三种可能：

| 选项 | 保留 | 省掉 | 改动 |
|---|---|---|---|
| A | 通用 Phase 1–5 上下文 | 通用候选 | 最小 |
| B | 通用 Phase 1–4 上下文 | Phase 5 通用候选 | 中 |
| C | admission / 分片 / diff | 整个通用六阶段 | 最大 |

初步判断：

- 如果用户只是“不要通用意见”，A/B 足够；
- 如果用户是“不要为通用检视付 token”，必须 C；
- 无论哪种，Skill 候选都不应被通用 `genericReview` 抑制；
- Skill-only 下不能偷偷回退通用检视；全部 Skill 失败时应显式失败或空结果。

**待确认**：见 `ticket.md` §6 的 8 个问题，优先确认 1（不要意见 vs 不要 token）、
2（flow vs rule 车道）、4（是否保留 Phase 6 及其 scope）。

## 2026-12-15 · 基于现有 workflow 的方案分析

**结论**：A/B 都不足以满足「只使用用户 Skill」；建议做 C（真正跳过通用六阶段），
并保留一个**可关的 Skill 口径 Phase 6 证据核验**作为收口。

**现状（代码事实）**：

- 装载：流程 / 规则 Skill 在 run 级装载一次，`pass-runner.ts` 的
  `loadRuleSkillSet` → `ruleSkillsOf`（`run/pass-runner.ts:812`、`:862`）；
  每遍按同一份顺序传给 `ReviewPassInput.ruleSkills`。
- 主链：`review-pass.ts:615` 调 `runAgentReviewLoop`；loop 从
  `phaseIndex = lite ? 4 : 0` 开始（`loop/agent-review-loop.ts:316`），
  **lite 也仍然跑通用 Phase 5**，不是 Skill-only。
- Skill 会话只在主会话 Phase 5 文本回合收尾后触发
  （`loop/agent-review-loop.ts:956-977`），种子 = 主会话此刻的 messages 快照
  （含 Phase 1–5 的通用分析与工具结果），每个 Skill 一个独立 Agent
  （`knowledge/skill-pass.ts`）。
- 候选合并：`mergeSkillCandidates(..., priority: "skill")`，流程 > 规则 > 主候选
  （`loop/agent-review-loop.ts:1248`）；Phase 6 同时裁定主候选与 Skill 候选
  （`skill-pass-brief.ts:157`），最后过候选门
  （`loop/agent-review-loop.ts:1010-1064`）。
- 主循环之后还有 `coverage.repair` 补漏（默认 `enabled=false`，但开启时是
  通用模型补漏，`run/review-pass.ts:688-711`）；`findingScope` 默认开启
  （`shared/config-limits.ts:581`），对所有候选做 hunk 内位置过滤
  （`gate/candidate-gate.ts:206`）。

**A/B/C 对比**：

| 选项 | 实际运行 | 省掉的成本 | 提示词干扰 | 改动量 |
|---|---|---|---|---|
| A 丢弃通用候选 | Phase 1–6 + N 个 Skill | 无 | Skill 种子仍含通用分析 | 最小 |
| B 跳过 Phase 5 生成 | Phase 1–4 + Skill + Phase 6 | 一次 Phase 5（+sweep） | Phase 1–4 仍进 Skill 种子 | 中 |
| C 跳过通用六阶段 | admission/分片 + Skill + 可选 Phase 6 | Phase 1–5（+sweep） | Skill 只看到初始 diff | 大 |

**C 的建议链路**：

1. CLI 新增 `--skill-only`；要求至少一个非降级 `--skill` / `--rule-skill*`，
   否则用法错误；装载后仍无可用 Skill ⇒ fail fast，绝不回退通用检视。
2. admission / `mrFilter` / boundary / 分片计划不变；初始 user 消息仍是本遍
   diff（或 repo 文件快照）。
3. Skill 会话种子改为**初始消息**（不再等 Phase 5 快照）；执行顺序、八工具 +
   `bash`、ledger 分叉、单会话超时、abort 语义全部沿用。
4. 归一化 / 跨 Skill 合并 / 候选门沿用；没有主候选，`priority: "skill"` 下
   流程 > 规则仍然成立。
5. 收口二选一：
   - **C2（推荐）**：Phase 6 改成 Skill 口径，只核验「证据是否支撑结论」；
     规则、严重级、范围由 SKILL.md 决定，不套「必须本次变更引入 / 必须在 hunk
     内 / 不许报测试、文档、命名」等通用判据；无候选时跳过。
   - **C1**：确定性收口，给所有 Skill 候选合成 `pass: true` 裁决；零额外模型
     调用，但失去证据核验安全网。
6. 禁用 `coverage.repair`（通用补漏）；`findingScope` 建议在 Skill-only 下
   关闭（否则「存量问题」类 Skill 意见会被丢）；evidence grounding、
   `genericReview` 抑制、tips 置信度 / 严重级过滤保持现有语义。
7. 审计新增 `skillOnly` 记录（`phaseProfile: "skill-only"`、`verify`、
   `maxRounds: 1`、`skippedPhases: [1..5]`）；`phaseLog` 为空或只有 Phase 6；
   `skillPassLog` 照旧；runId 的 `firstRequestAt` 取最早 Skill 请求。
8. 失败语义：全部 Skill 装载降级 / 全部会话 failed ⇒ 报错；部分 failed ⇒
   输出 + stderr/audit；全部成功但 0 候选 ⇒ 合法空结果。

**主要风险**：没有通用 Phase 1–4 的上下文准备，Skill 必须自己用工具检索；
关闭 `findingScope` 可能产出不在 diff hunk 内的意见，下游按行上报需要确认；
C2 的 Phase 6 解析失败时建议回落到确定性收口并留痕，不能静默丢候选。

**待确认**：finalize 用 C1 还是 C2；`findingScope` 是否在 Skill-only 下关闭；
范围只做 MR 还是同时做 repo-review；开关只加 CLI 还是同时进配置。

## 2026-12-15 · 补充：lite 的上下文来源与可复用性

前一段把 lite 说成「不是答案」只对了一半。lite 确实仍跑通用 Phase 5 + Phase 6，
但它**不是「没读上下文」**，而是把上下文准备压缩到三个确定性 / 运行时来源：

1. 初始 user 消息里就是本片完整 diff（分片路径 = 片内 diff + 其他文件摘要），
   `review-pass.ts:540-558`；
2. lite 确定性探索计划由 diff 直接生成，随 Phase 5 注入：每文件一条 hunk 读取
   （前后 30 行）+ 一条 1-hop 计划，`run/lite-exploration-plan.ts:59-113`，
   `review-pass.ts:496-526`；
3. Phase 5 是 agentic 回合：工具调用会让 `shouldStopAfterTurn` 返回 false，
   模型可以在 Phase 5 里 `get_file` / `get_symbol` / `get_call_chain` 等；
   lite 只禁用 `review.get_diff`，因为 diff 已在初始消息里
   （`loop/agent-review-loop.ts:486-498`、`:688-690`）。lite 固定 1 轮
   （`agent-review-loop.ts:377`）。

所以 lite 的 stage scaffolding 正是 Skill-only 的理想底座：
**从 Phase 5 开始的 profile + 初始 diff + 工具子循环**。Skill-only 与 lite 的差别
只剩「Phase 5 这一步由谁产生候选」：

- lite：通用 Phase 5 产生通用候选，Skill 叠加，Phase 6 一起裁定；
- skill-only：不跑通用 Phase 5；Skill 会话直接从初始消息分叉，Phase 6（Skill 口径）
  只裁定 Skill 候选。

这样实现量比前一段的 C 更小：复用 lite 的起始 index / 1 轮 / 工具面，只把
Phase 5 的通用候选生成换成 Skill 会话。代价对比：

| 模式 | 通用阶段 | Skill | Phase 6 |
|---|---|---|---|
| full | Phase 1–5 | N 个 | 1 次 |
| lite | Phase 5 | N 个 | 1 次 |
| skill-only | 无 | N 个 | 1 次（可关） |

即 skill-only 相对 lite 再省一次通用 Phase 5 调用；相对 full 省 Phase 1–5。

## 2026-12-15 · lite 的 Phase 5 具体做什么

lite 的 Phase 5 不是“没读上下文的裸生成”，而是一个**带初始 diff、确定性计划和
工具预算的 agentic 候选回合**：

1. **进入前**：system prompt = `SYSTEM_PROMPT` + `LITE_SYSTEM_PROMPT_NOTE`
   （`run/review-pass.ts:93-98`），明确“Phase 1–4 已跳过，系统不会提供变更摘要、
   风险分级、上下文决策或检索记录；工具仍然可用”；
   初始 user 消息 = 本片 diff（`review-pass.ts:540-558`）；
   计划 = `buildLiteExplorationPlan(diff)`（`run/lite-exploration-plan.ts:59-113`）；
   工具预算 = lite profile（base 10 / perFile 8 / min 20 / max 80，
   Phase 6 另留 20%，`shared/config-limits.ts:615-619`）。
2. **Phase 5 消息**：基础指令仍是 `PHASE_INSTRUCTIONS[4]`（深度推理 + 候选 schema +
   “本次变更引入/加重”等通用判据），后面追加 lite note、确定性计划
   （每文件一条 hunk 读取 + 一条 1-hop 提示）、工具预算告知、语言规则、
   可选的 skill 包检视覆盖段（`review-pass.ts:506-531`）。
3. **回合内**：模型可调八工具；`review.get_diff` 在 lite 下被禁用
   （diff 已在初始消息里，`loop/agent-review-loop.ts:486-498`）；
   计划外调用**不拒绝**，只计 `planUnplannedCalls`（`:499-521`）；
   工具预算与 retrieval 预算照常拦截；有 toolCall 的回合恒继续
   （`shouldStopAfterTurn`，`:688-690`）。
4. **回复**：期望 `{"candidates":[...],"explorationCoverage":[...]}`；
   候选走 `parseCandidatesReply` + `normalizeCandidates`；coverage 缺失时同一会话
   补一次（`explorationCoverageRetryMessage`），仍缺失则按 missingFiles 收口；
   解析失败走离线 salvage → 同会话重试一次 → 至多两次短 LLM 修复。
5. **收尾**：`finalizeExplorationPlan` / `finalizeExplorationCoverage` 写审计；
   可选 phase5Sweep；`collectGenericReviewSuppression`；然后
   `runRoundSkillPasses`（种子 = 当前 messages，含通用 Phase 5 结果）；
   最后 Phase 6 一次裁定；lite 固定 1 轮（`agent-review-loop.ts:377`）。

**对 Skill-only 的含义**：可复用的是 lite 的起始 index、1 轮、初始 diff + 工具子循环、
Phase 6 骨架；必须替换的是基础 Phase 5 指令（通用候选判据）和 coverage 要求，
并且 Skill 会话种子要改回初始消息、不再等 Phase 5 快照。

## 2026-12-15 · 真实 lite session 实测（large-mr 夹具）

用真实网关跑三组（同一模型、同一夹具、无 rule skill）：

| 运行 | 分片 | 文件/片 | 计划覆盖 | 1-hop 执行 | 请求 | 工具 | findings | 成本 | 耗时 |
|---|---|---|---|---|---|---|---|---|---|
| lite9 | 1 | 9 | 6/9 文件，0 hop | 0 | 7 | 10（全 get_file） | 33 | $0.0124 | 142s |
| lite5 | 2 | 5+4 | 每片全文件 + hop | 0 | 8 | 9（全 get_file） | 44 | $0.0164 | 112s |
| full5 | 2 | 5+4 | Phase 3 计划 | get_call_chain / search_code / find_references | 18 | 22 attempt / 16 executed | 52 | $0.0210 | 144s |

**结论**：lite 机制能正常工作（只发 P5/P6、无 get_diff、无预算拒绝、9/9 文件 checked、
schema 拒绝 0、Phase 6 在 lite5 真的驳回了一条位置填错的候选），但有明确流程缺陷：

1. **确定性计划被 `maxItems` 截断（P1，违反设计）**：`lite-exploration-plan.ts:93`
   先放全部 hunk 项再 slice；9 文件只出 6 条计划，后 3 个文件没有计划项、0 条 1-hop。
   设计 `大diff跳过与分片-lite-工具预算-最终方案.md:561` 要求「确定性计划每文件至少一条」，
   `:452` 要求 `unplanned ≤20%`；实测 `unplanned=4`（40%）。单元测试
   `lite-exploration-plan.test.ts:49` 还把截断当预期，需改。
2. **默认 10 文件/片（ADR-0146）与 recall 的 tradeoff**：lite9 33 条 → lite5 44 条
   （+33%），成本只从 $0.0124 到 $0.0164，单条成本几乎不变。固定 10 文件/片时
   计划截断、注意力稀释、模型自限条数（thinking 里出现「already 5」「skip to limit noise」）
   都会放大。
3. **通用 scope 提示词会压掉有效意见**：模型 thinking 明确写
   `price_order` 连接泄漏「original ... never closed too. So the leak existed before.
   I'll skip to avoid 'pre-existing' complaint.」；对应 Phase 5 的
   「不要报仓库里本来存在 / 由本次变更引入或加重」（`loop/phases.ts:37`）。
   full5 无 rule skill 也漏了同一类存量项；rule skill 才补上。
4. **逐位置粒度丢失**：lite9 的 F021 一条覆盖 OrderRepository 多处 SQL 拼接
   （31/75/93/111/125/142），只锚 line 31；full5 分成多条。模型 thinking 自己写了
   「Instruction says ... separate ... I'll skip to limit noise」。Phase 6 只核验证据，
   不检查粒度。
5. **证据接地**：lite9 1/33、lite5 3/45 条 `unverified`（只有行区间描述、无代码摘录）；
   当前 `evidence.mode=warn` 不丢，改 `drop` 会丢。
6. **覆盖口径误导**：`explorationCoverage` 9/9 checked，但 coverage 账本
   `candidate 7 / no-issue 0 / not-reached 4`；4 个 not-reached hunk 模型都读过，
   只是没有 finding。CLI 日志只打「not-reached 4」，容易被读成漏审。
7. **lite 日志标签**：`cli/stage-clock.ts:65` 硬编码「六阶段审计」，lite 实际只有
   P5/P6；同一段日志里自相矛盾。
8. **1-hop 计划未被使用**：lite5 的每片计划已含 hop 项，但模型 0 次执行
   （全用 get_file）；full5 在 Phase 4 真正用了 get_call_chain / search_code /
   find_references。lite 与 full 同分片下的 44 vs 52 差距，主要落在这里。

**对 Skill-only 的直接含义**：

- 不要复用 lite 的 10 文件/片默认值作为 skill-only 的分片策略；5 文件/片在实测中
  明显更稳（+33% findings，单条成本不变）。
- 如果要给 Skill 传确定性计划，先修「每文件至少一条」，并把 hop 项做成
  可执行/可审计的提示，而不是被截断的 should 项。
- lite 的通用 scope 与 Phase 6 判据必须替换成 Skill 口径；实测证明通用
  「不要报存量」会真实压掉 finding。
- 覆盖/证据/日志口径要单独为 skill-only 定义，否则 `not-reached` 与
  `checked` 的矛盾会继续出现。

## 2026-12-17 · grill 共识（Q1–Q17）与 ADR-0153

经 grill-with-docs 三轮质询（Q1–Q13 两轮 + Q14–Q17 一轮），用户逐项确认全部推荐答案：

- **执行**：跳过 Phase 1–5 通用候选生成；保留 Skill 口径 Phase 6；分片默认 5 文件/片；
  v1 只覆盖 MR `review`；只加 CLI `--skill-only`。
- **权威**：SKILL.md 对规则/范围/严重级/类别有最终解释权；宿主只管 Finding schema、
  证据存在性、安全边界、去重；`findingScope` 默认关。
- **输出契约**：`review.submit_candidates` 主路径（candidates + 逐文件覆盖证明）；
  文本解析 → adapter → one-shot 三级兜底；覆盖缺失记 `coverageMissing` 不 fail。
- **宿主调用白名单**：Phase 6 + candidate repair + adapter/one-shot；tips LLM 短修复默认关。
- **失败语义**：全失败非零；部分失败 exit 0 + 警告；零候选合法空；无 Skill fail fast；
  Phase 6 无 verdict 确定性接受 + `verifyFallback`；v1 无 `--strict-skill`。
- **上下文**：v1 只做确定性预算，不引入模型压缩。
- **兼容**：新契约只在 `--skill-only` 生效，默认路径（含默认 Skill pass）逐字节不变。
- **验收**：现有测试全绿 + `large-mr` 三组 + 两个真实缺陷夹具 + 失败语义测试；
  不对 finding 数设硬门槛。

方案全文见 `plan-v0.1.md`（决策表 Q1–Q17）；共识已落
`docs/adr/0153-skill-only-review-mode.md`（被拒选项：回退通用、整份 MR、模型压缩、
`--strict-skill`、默认路径同改、确定性收口为默认、repo-review v1、配置键开关）。
术语已入 `CONTEXT.md`（9 条 Skill-only 相关词条）。

## 2026-12-17 · P0 实现（ADR-0153 落地）

按 Q1–Q17 共识实现 `--skill-only`，默认路径零改动（全量回归绿）：

**代码面**（`packages/review-pi/src/`）：

- `cli/args.ts` / `cli/main.ts`：`--skill-only` 无值布尔旗标（review 专属）；不带
  Skill 输入 = 用法错误（不落 run）；repo-review / repo-spike 不认识该旗标。
- `run/review-run.ts`：`ReviewRunInput.skillOnly`；`prepareReview` 里
  `skillOnlyRuntimeOf` 做确定性口径覆写——findingScope 默认关（配置
  `overridden` 显式含 `limits.findingScope` 才尊重配置值）、coverage.repair
  强制关；lite 整体压制（不生成 lite 计划 / 不用 lite 分片档）；repo 模式
  显式拒绝。
- `run/pass-runner.ts` / `run/review-pass.ts`：skillOnly 透传；系统提示追加
  Skill-only 注记；skillPass 请求带 `skillOnly` + `shardFiles`；覆盖回填
  source = "skill"。
- `loop/agent-review-loop.ts`：`runSkillOnlyFlow`——初始上下文消息为种子跑
  Skill 会话 → 无候选跳过 Phase 6 → 有候选跑一次 Skill 口径 Phase 6；
  provider error / 解析失败 → `verifyFallback`（`syntheticPassVerdicts`
  只补缺失裁决，显式 pass:false 保留）；全失败抛错；`firstRequestAt` 取
  最早 Skill 请求；audit 新增 `skillOnly` 键；`finalizeRound` 从
  advancePhase 抽出共用。
- `loop/phases.ts`：`SKILL_ONLY_VERIFICATION_INSTRUCTION`（不套通用判据）。
- `tools/submit-candidates.ts`（新模块）：`review.submit_candidates`——
  信封校验（Error 文本 + 不记录）、逐文件覆盖证明（缺失提交照常记录 +
  提示补全）、多次提交按 file+line+归一 category 内容键合并、files 取
  最后一次、片外文件忽略。
- `knowledge/skill-pass.ts`：skill-only 会话工具面 = 八工具（去 get_diff）
  + submit + bash；候选通道 tool → text → adapter → one-shot 兜底；
  记录带 `submission` / `coverageMissing`。
- `knowledge/skill-pass-brief.ts`：skill-only 调用语（初始上下文措辞、
  submit 契约、粒度纪律）与 Phase 6 候选清单措辞；默认字节不变。
- `contracts/run.ts` / `audit/audit-writer.ts`：`SkillOnlyAuditRecord`、
  `RuleSkillPassRecord.submission/coverageMissing`。
- `cli/stage-clock.ts`：skill-only 的阶段账本标签 =「Skill 检视」。

**测试**：148 文件 / 1713 用例全绿（默认路径含 golden / 冻结 trace 全过）：
args 3 组、loop 7 组（零通用请求、空结果、全失败、verifyFallback ×2、
显式 pass:false 尊重、无可用 Skill fail fast）、skill-pass 8 组（工具面 /
覆盖 / 合并 / 兜底链）、submit 工具单测 6 组、run 级 4 组（findingScope
强制关与显式重开、lite 压制、repo 拒绝、coverage source=skill）、进程级
2 组（真 bin + loopback：审计 skillOnly + Skill 检视标签；用法错误不落 run）。

**未做（下一步）**：Q15 真实夹具回归（`large-mr` 三组 / 
`synthetic-defect-resource-leak` / `real-defect-url-injection` 跑真实
`--skill-only`）——需真实模型配置，未在本轮执行。

## 2026-12-17 · Q15 真实夹具回归（验收完成）

三组真实回归全绿（模型 deepseek-v4.1-flash，临时配置在 %TEMP%，总花费 ≈$0.06）：

1. **large-mr 三组**：默认 52（12-15 基线）/ lite 44（基线）/ **skill-only 74**
   （通用 Phase 1–5 请求 = 0、Skill 请求 24、source 只含 rule、
   submission=tool、覆盖证明完整、lite=on 被压制）；skill-only 覆盖 full5 的
   96%（50/52）、lite5 的 95%（42/44），额外 24 条为 Skill 口径的存量/规则类
   问题（Q2 设计意图）。
2. **synthetic-defect-resource-leak**：`--skill-only` 命中 GEN-RES-001
   （config.go:7，rule 匹配，exit 0，20s）。
3. **real-defect-url-injection（VUL4J-38 / CVE-2014-4172）**：`--skill-only`
   命中真实缺陷（P0 + P2 双条 location 匹配，exit 0，87s）。

失败语义（全失败非零 / 部分失败 exit 0 / 零候选合法空 / 无 Skill fail fast /
verifyFallback / coverageMissing 不 fail）由离线测试矩阵覆盖（1713 用例全绿）。

详见 `../skillonly-regression/REPORT.md`。SK-01 验收完成；P1（host wrapper
透传 + 文档修正）/ P2（repo-review、整份 MR、L2 压缩、确定性收口开关）按
方案后置。
