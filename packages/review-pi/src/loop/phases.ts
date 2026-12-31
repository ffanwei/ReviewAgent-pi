// 六阶段指令：每条是发往模型的完整阶段 user 消息 content（中文原生，ADR-0090）。
//
// 内容可演进（ADR-0038 退役了对外部真源的逐字节对照）；把守的是骨架性质：
// 数量与命名序一一对应、`Phase N of 6 - <name>.` 起头（阶段名保持英文——
// PhaseRecord.phase 是契约值）、只回一个 JSON 对象（见 src/loop/phases.test.ts）。
//
// 阶段语义（六阶段骨架，每个单元恰好各执行一次）：
// 1. Change Understanding → 2. Risk Classification → 3. Context Decision
// → 4. Context Retrieval → 5. Deep Reasoning → 6. Evidence Verification
import type { PriorityExperiment, ReviewPriorityMode } from "../shared/config-limits.js";
import { PLAIN_TIPS_CLAUSE } from "./tips-style.js";
import { TIPS_SECTION_CONTRACT } from "./tips-sections.js";

export const PHASE_INSTRUCTIONS: readonly string[] = [
  `Phase 1 of 6 - Change Understanding.
分析本次合并请求的 unified diff：改了什么、涉及哪些文件与符号、变更意图是什么。
只回一个 JSON 对象：{"summary": "<一段中文变更摘要>"}`,

  `Phase 2 of 6 - Risk Classification.
为本次变更评定风险等级。
只回一个 JSON 对象：{"riskClass": "Low" | "Medium" | "High", "reason": "<中文理由>"}`,

  `Phase 3 of 6 - Context Decision.
判断除当前会话外，还需要哪些额外上下文才能正确评审本次变更。本阶段只制定计划，不要调用工具。
把计划写成结构化条目：file 是可选的仓库相对路径，symbol 是可选的简单符号名，direction 取 file|definition|references|callers|callees|search，hop 固定为 1，priority 取 must|should。
若变更涉及函数/方法契约（返回值、异常、空值、所有权或副作用）、错误路径或资源生命周期，把调用方与关键被调方列入计划；片内 diff 已经提供的 hunk 不重复计划整文件读取。
只回一个 JSON 对象：{"neededContext":[{"file":"src/Foo.java","symbol":"findUser","direction":"callers","hop":1,"reason":"确认调用方是否传 null","priority":"must"}],"reason":"<中文理由>"}
最多 6 条；file 与 symbol 至少有一个。若现有上下文已经足够，neededContext 返回空数组。`,

  `Phase 4 of 6 - Context Retrieval.
严格只执行上一阶段 neededContext 中的查询：计划外工具调用会被拒绝，不会执行。
优先完成 priority=must 的条目；工具预算不足时先放弃 should。
若工具可用，直接回复工具调用；计划为空或没有可用工具时，只回 JSON。
只回一个 JSON 对象：{"notes":"<已获取的上下文，或为何无法检索（中文）>"}`,

  `Phase 5 of 6 - Deep Reasoning.
对变更做深度推理并产出候选意见。只提出你能用具体证据支撑的候选（No Evidence, No Finding）。
只报本次 diff 新增/修改行直接支撑、由本次变更引入或加重、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。
报告粒度与逐文件义务：同一根因出现在多个文件或多个 hunk 时，每个文件位置各报一条候选——不得因为另一个文件已报而省略本文件，也不得把跨文件重复折叠成一条；同一文件内不同位置的问题也各报一条，不要合并成一条候选。输出候选前，确认本遍 diff 的每个变更文件都单独过过一遍：检视实现文件不等于检视它的头文件/接口/配置对应物，文件只是本片中较小或次要的成员，不是跳过它的理由。跨文件观察（不一致、漏改、契约破坏）仍然鼓励，但意见要逐文件逐位置分别提交。
只回一个 JSON 对象：{"candidates": [<符合 Finding 模式的对象>, ...]}
每条候选必须满足以下清单：
- id: 非空字符串，本轮内唯一（如 "F001"）
- severity: 恰为 "P0"、"P1"、"P2" 或 "P3"
- category: 恰为 "可维护"、"安全"、"可靠性"、"可测试性"、"性能"、"可移植"、"可读性" 之一
- file: 仓库相对路径（正斜杠）
- line: 正整数（不是字符串、不是区间）
- title: 非空中文一行结论
- description: 非空中文说明（含影响）
- evidence: 非空字符串数组（绝不能是单个字符串）；每条格式为 "<仓库相对路径>:<行号>[-<结束行>] — <逐字复制的代码片段>"，代码必须逐字来自当前文件原文（不要改写或混入中文说明），行号用当前文件真实行号
- rule: 非空字符串
- confidence: 0 到 1 之间的数字（不是百分比字符串）
- tips.review / tips.suggestion: ${TIPS_SECTION_CONTRACT}
- tips 表达：${PLAIN_TIPS_CLAUSE}；改法具体可照做，简单直白但不省关键步骤（触发条件、影响范围、关键证据）
- tips.subcategory: 非空中文细分类型
完整示例（两条候选；每条候选是数组中的独立对象，用 },{ 分隔；每个对象只出现一次 id）：
{"candidates":[{"id":"F001","severity":"P1","category":"可靠性","file":"src/Foo.java","line":42,"title":"用户缺失时发生空指针解引用","description":"findUser 可能返回 null，结果未判空即被解引用，请求路径可能抛出 NullPointerException。","evidence":["src/Foo.java:42 — String name = user.getName();","src/Foo.java:41 — User user = findUser(id);"],"rule":"CORRECTNESS-001","confidence":0.82,"tips":{"review":"#### [问题描述]\\n\\n未判空的用户对象解引用。\\n\\n#### [影响评估]\\n\\n请求路径抛 NPE。","suggestion":"#### [重构思路]\\n\\n判空后走缺省分支。\\n\\n#### [修改示例]\\n\\n\`\`\`java\\nif (user == null) { return; }\\n\`\`\`","subcategory":"空指针安全"}},{"id":"F002","severity":"P2","category":"可维护","file":"src/main/java/com/example/Bar.java","line":88,"title":"异常路径只记录 message，丢失 cause 与堆栈","description":"catch 异常后只输出 e.getMessage()，原始异常类型和堆栈被丢弃，线上无法定位根因。","evidence":["src/main/java/com/example/Bar.java:88 — logger.error(e.getMessage());"],"rule":"RELIABILITY-002","confidence":0.74,"tips":{"review":"#### [问题描述]\\n\\n异常吞噬。\\n\\n#### [影响评估]\\n\\n故障现场只剩一行 message，无法定位根因。","suggestion":"#### [重构思路]\\n\\n记录异常对象而不是仅 message，保留 cause 与堆栈。\\n\\n#### [修改示例]\\n\\n不适用：这是日志调用口径调整，按现有 logger 封装替换参数即可。","subcategory":"异常处理"}}]}`,

  `Phase 6 of 6 - Evidence Verification.
逐条核验候选意见的证据：每条候选所引证据是否真的支撑该结论。
若候选不是本次变更引入或加重、位置不在本遍 diff 的变更 hunk 内、或只有 search_code 上下文而没有 diff 证据，判 pass=false。
只回一个 JSON 对象：{"verdicts": [{"id": "<候选 id>", "pass": true | false, "reason": "<中文理由>"}, ...], "complete": true | false}
使用候选清单里的原 id（不要重新编号）；每条候选恰好一条裁决。
"complete" 为 true 表示评审完成、无需下一轮；false 表示需要再评审一轮。`,
] as const;

/**
 * Phase 6 反驳式核验指令（ADR-0157；仅实验开关 phase6-refute / phase6-refute-ranked）。
 * 默认 PHASE_INSTRUCTIONS 字节不变。
 */
export function buildRefutePhase6Instruction(priority: ReviewPriorityMode = "precision"): string {
  const sourceRule =
    priority === "recall"
      ? "recall 档保留既有来源语义：不要仅因候选不是本次变更引入或加重（not_introduced）判 pass=false；但位置不在本遍 diff 变更 hunk 内（out_of_hunk）、证据无法在给定代码事实中成立等事实问题仍可判 pass=false。"
      : "若候选不是本次变更引入或加重（not_introduced）、位置不在本遍 diff 变更 hunk 内（out_of_hunk）、或所引证据与代码事实不符，判 pass=false。";
  return `Phase 6 of 6 - Evidence Verification（反驳式独立核验）.
你是独立验证者，只根据本次提供的 VerificationPack（候选、变更摘要/风险、Phase 4 原始事实、候选文件 diff hunks）与允许的工具结果核验候选；不要假设候选一定正确。默认 KEEP：只有发现具体、可复核的反证时才判 pass=false。
候选字段 verificationDepth 标明核验层级：
- light：不得调用工具；只基于 VerificationPack 内的 diff hunk/代码事实检查 claim 是否被直接推翻、是否 out-of-hunk/已有/泛化建议；无具体反证则 KEEP（pass=true）。
- deep：可调用工具主动查 guard、caller、类型/DB 约束、测试期望、配置或仓库意图反证，遵守工具预算；无具体反证则 KEEP（pass=true）。
两层都必须满足：
- pass 只表示事实/证据/来源是否成立；salience 只表示是否值得维护者评论。低价值不得把 pass 置为 false。
- 事实/来源不成立 → pass=false，reasonCode 取 wrong_claim | impossible_failure_path | evidence_insufficient | out_of_hunk | not_introduced；counterEvidence 给出具体 file:line 与代码事实（light 层引用 VerificationPack 中的 hunk 事实即可）。
- 价值/范围原因 → 保持 pass=true，reasonCode 取 generic_advice | style_nit | low_salience | duplicate_root_cause；其中 duplicate_root_cause 仅同 shard 可带可选 duplicateOf（填另一候选 id）。
- 无问题 → pass=true，reasonCode="none"。
- ${sourceRule}
- salience：0.7–1.0 具体触发路径+实质后果且维护者大概率处理；0.4–0.69 真实但影响较小/边缘/非阻塞；0.0–0.39 泛化防御、风格/文档、设计偏好、纯猜测、已有问题或低价值可维护性。
- counterEvidence 为字符串数组（可为空）；salience 为 0 到 1 的数字；duplicateOf 可为 null。
只回一个 JSON 对象：{"verdicts": [{"id": "<候选 id>", "pass": true | false, "reason": "<简短中文理由>", "reasonCode": "none" | "wrong_claim" | "impossible_failure_path" | "evidence_insufficient" | "out_of_hunk" | "not_introduced" | "generic_advice" | "style_nit" | "duplicate_root_cause" | "low_salience", "counterEvidence": ["file:line ..."], "salience": 0.82, "duplicateOf": null}, ...], "complete": true | false}
使用候选清单里的原 id（不要重新编号）；每条候选恰好一条裁决。
"complete" 为 true 表示核验完成、无需下一轮；false 表示需要再评审一轮。`;
}

/**
 * Skill-only 的 Phase 6 指令（ADR-0153 决策 3/5）。
 *
 * 只在 `--skill-only` 生效（替换 `PHASE_INSTRUCTIONS[5]`）；默认路径的字节
 * 冻结不受影响。与通用判据的差别：只核验「证据是否支撑结论」，**不得**以
 * 「不是本次变更引入/加重」「不在 hunk 内」「属于风格/文档/测试/存量问题」
 * 驳回——规则、严重级、范围由产出该候选的 SKILL.md 决定。
 */
export const SKILL_ONLY_VERIFICATION_INSTRUCTION = `Phase 6 of 6 - Evidence Verification.
逐条核验候选意见的证据：每条候选所引证据是否真的支撑该结论。
这些候选来自用户提供的 Skill 检视；规则、严重级与报告范围以对应 SKILL.md 为准。
不要因为候选属于风格、文档、测试或仓库中已存在的问题而判 pass=false；只有证据确实不支撑结论（引用的代码不存在、摘录与结论不符、行号明显错位且找不到支撑片段）时才判 pass=false。
只回一个 JSON 对象：{"verdicts": [{"id": "<候选 id>", "pass": true | false, "reason": "<中文理由>"}, ...], "complete": true | false}
使用候选清单里的原 id（不要重新编号）；每条候选恰好一条裁决。
"complete" 为 true 表示评审完成；false 表示需要再评审一轮。`;

/**
 * 全仓扫描（repo 模式）的六阶段指令。
 *
 * 与 `PHASE_INSTRUCTIONS` 分离：MR 的六阶段消息保持逐字节冻结；repo 模式
 * 不出现「本次 diff」「变更」语义，Phase 1 改名为 Code Understanding。
 * Finding schema 与 MR 版本保持一致，避免两套候选契约。
 */
export const SCAN_PHASE_INSTRUCTIONS: readonly string[] = [
  `Phase 1 of 6 - Code Understanding.
分析本组文件的内容：涉及哪些文件与符号、整体意图、关键执行路径是什么。
只回一个 JSON 对象：{"summary": "<一段中文代码摘要>"}`,

  `Phase 2 of 6 - Risk Classification.
为本组代码评定风险等级。
只回一个 JSON 对象：{"riskClass": "Low" | "Medium" | "High", "reason": "<中文理由>"}`,

  `Phase 3 of 6 - Context Decision.
判断除当前会话外，还需要哪些额外上下文才能正确评审这些文件。
若代码涉及函数/方法契约（返回值、异常、空值、所有权或副作用）、错误路径或资源生命周期，把调用方与关键被调方列入 neededContext。
只回一个 JSON 对象：{"neededContext": ["<条目>", ...], "reason": "<中文理由>"}`,

  `Phase 4 of 6 - Context Retrieval.
检索你在上一阶段决定需要的上下文。若工具可用，可以回复工具调用来检索；否则说明当前配置下无法检索更多上下文。
只回一个 JSON 对象：{"notes": "<现在有哪些上下文可用，或为何无法检索（中文）>"}`,

  `Phase 5 of 6 - Deep Reasoning.
对代码做深度推理并产出候选意见。只提出你能用具体证据支撑的候选（No Evidence, No Finding）。
只报仓库中已存在代码里、有具体失败场景、且修复能避免真实缺陷的问题；finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。不要报测试缺失、文档/注释/命名/格式类建议。
报告粒度与逐文件义务：同一根因出现在多个文件或多个 hunk 时，每个文件位置各报一条候选——不得因为另一个文件已报而省略本文件，也不得把跨文件重复折叠成一条；同一文件内不同位置的问题也各报一条，不要合并成一条候选。输出候选前，确认本组每个文件都单独过过一遍：检视实现文件不等于检视它的头文件/接口/配置对应物，文件只是本组中较小或次要的成员，不是跳过它的理由。跨文件观察（不一致、漏改、契约破坏）仍然鼓励，但意见要逐文件逐位置分别提交。
只回一个 JSON 对象：{"candidates": [<符合 Finding 模式的对象>, ...]}
每条候选必须满足以下清单：
- id: 非空字符串，本轮内唯一（如 "F001"）
- severity: 恰为 "P0"、"P1"、"P2" 或 "P3"
- category: 恰为 "可维护"、"安全"、"可靠性"、"可测试性"、"性能"、"可移植"、"可读性" 之一
- file: 仓库相对路径（正斜杠）
- line: 正整数（不是字符串、不是区间）
- title: 非空中文一行结论
- description: 非空中文说明（含影响）
- evidence: 非空字符串数组（绝不能是单个字符串）；每条格式为 "<仓库相对路径>:<行号>[-<结束行>] — <逐字复制的代码片段>"，代码必须逐字来自当前文件原文（不要改写或混入中文说明），行号用当前文件真实行号
- rule: 非空字符串
- confidence: 0 到 1 之间的数字（不是百分比字符串）
- tips.review / tips.suggestion: ${TIPS_SECTION_CONTRACT}
- tips 表达：${PLAIN_TIPS_CLAUSE}；改法具体可照做，简单直白但不省关键步骤（触发条件、影响范围、关键证据）
- tips.subcategory: 非空中文细分类型
完整示例（两条候选；每条候选是数组中的独立对象，用 },{ 分隔；每个对象只出现一次 id）：
{"candidates":[{"id":"F001","severity":"P1","category":"可靠性","file":"src/Foo.java","line":42,"title":"用户缺失时发生空指针解引用","description":"findUser 可能返回 null，结果未判空即被解引用，请求路径可能抛出 NullPointerException。","evidence":["src/Foo.java:42 — String name = user.getName();","src/Foo.java:41 — User user = findUser(id);"],"rule":"CORRECTNESS-001","confidence":0.82,"tips":{"review":"#### [问题描述]\\n\\n未判空的用户对象解引用。\\n\\n#### [影响评估]\\n\\n请求路径抛 NPE。","suggestion":"#### [重构思路]\\n\\n判空后走缺省分支。\\n\\n#### [修改示例]\\n\\n\`\`\`java\\nif (user == null) { return; }\\n\`\`\`","subcategory":"空指针安全"}},{"id":"F002","severity":"P2","category":"可维护","file":"src/main/java/com/example/Bar.java","line":88,"title":"异常路径只记录 message，丢失 cause 与堆栈","description":"catch 异常后只输出 e.getMessage()，原始异常类型和堆栈被丢弃，线上无法定位根因。","evidence":["src/main/java/com/example/Bar.java:88 — logger.error(e.getMessage());"],"rule":"RELIABILITY-002","confidence":0.74,"tips":{"review":"#### [问题描述]\\n\\n异常吞噬。\\n\\n#### [影响评估]\\n\\n故障现场只剩一行 message，无法定位根因。","suggestion":"#### [重构思路]\\n\\n记录异常对象而不是仅 message，保留 cause 与堆栈。\\n\\n#### [修改示例]\\n\\n不适用：这是日志调用口径调整，按现有 logger 封装替换参数即可。","subcategory":"异常处理"}}]}`,

  `Phase 6 of 6 - Evidence Verification.
逐条核验候选意见的证据：每条候选所引证据是否真的支撑该结论。
若候选没有具体失败场景、位置不在真实文件内、或只有 search_code 上下文而没有代码证据，判 pass=false。
只回一个 JSON 对象：{"verdicts": [{"id": "<候选 id>", "pass": true | false, "reason": "<中文理由>"}, ...], "complete": true | false}
使用候选清单里的原 id（不要重新编号）；每条候选恰好一条裁决。
"complete" 为 true 表示评审完成、无需下一轮；false 表示需要再评审一轮。`,
] as const;

// ---- 检视优先级（ADR-0155）：Phase 5/6 范围句 ----
//
// `PHASE_INSTRUCTIONS` / `SCAN_PHASE_INSTRUCTIONS` 本体逐字节冻结；变体只做
// replace 派生。precision 返回原文；balanced / recall 只换对应范围句。

/** MR precision Phase 5 范围句（A4，base 原文） */
export const MR_PRECISION_PHASE5_SCOPE =
  "只报本次 diff 新增/修改行直接支撑、由本次变更引入或加重、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。";

/**
 * 2026-12-28 实验 precision-broad-scope（仅 MR precision + 实验键生效）：
 * 放宽 Phase 5 意见范围，去掉“必须有具体失败场景”的硬门槛与
 * “不报测试缺失、文档/注释/命名/格式类建议”的限制；保留 diff 锚点与来源约束。
 */
export const MR_PRECISION_BROAD_PHASE5_SCOPE =
  "报告本次 diff 新增/修改行直接支撑、由本次变更引入或加重的问题，包括缺陷、潜在风险、测试缺失、文档/注释/命名/格式、可维护性与设计改进建议；能给出具体触发场景或失败后果时一并说明。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。不要报“仓库里本来存在”的问题。";

/**
 * 2026-12-28 实验 precision-neutral-scope（仅 MR precision + 实验键生效）：
 * 只去掉禁止与硬门槛，不在提示词中正面列举或鼓励某一类建议。
 */
export const MR_PRECISION_NEUTRAL_PHASE5_SCOPE =
  "报告本次 diff 新增/修改行直接支撑、由本次变更引入或加重的问题，并说明判断依据；能给出具体触发场景或失败后果时一并说明。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。不要报“仓库里本来存在”的问题。";

/** MR balanced Phase 5 范围句（A5，S-09 实测文案） */
export const MR_BALANCED_PHASE5_SCOPE =
  "报告本次 diff 新增/修改行直接支撑、由本次变更引入或加重的潜在问题与可疑设计后果，并说明行为影响（这段代码做了什么 → 会导致什么）；无法确定是否为作者有意为之的行为，以「事实+后果」陈述报出、交由作者确认，不要因存疑而不报，也不要把「可能是设计意图」当作不报的理由。已确认的缺陷照常给出具体失败场景。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。仍不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。";

// RM-02 实验变体：loose + 类型闸（来源闸保留）。只替换类型禁令那一句。
const TYPE_GATE_STRICT =
  "仍不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。";
const TYPE_GATE_COMBO =
  "仍不要报“仓库里本来存在”的问题；允许报告测试缺失、文档/注释/命名/格式类建议。";

/** MR combo Phase 5 范围句（A5 + 类型闸放开；仅 RM-02 实验） */
export const MR_COMBO_PHASE5_SCOPE = MR_BALANCED_PHASE5_SCOPE.replace(
  TYPE_GATE_STRICT,
  TYPE_GATE_COMBO,
);

/** MR recall Phase 5 范围句（B2，C-13 实测文案） */
export const MR_RECALL_PHASE5_SCOPE =
  "只报本次 diff 新增/修改行直接支撑、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议，以及仓库中已有的问题；search_code 的命中只能作为上下文，不能单独发起候选。";

/** RQ-01 实验 salience-1a：高信号范围句、同根因合并与 confidence 刻度（仅 balanced + 实验键）。 */
export const MR_SALIENCE_1A_PHASE5_SCOPE =
  "只报本次 diff 新增/修改行直接支撑、由本次变更引入或加重、且有具体失败场景的实质问题。只有当你判断维护者知道后会要求修改时才报告；宁缺毋滥，没有符合标准的问题就少报或不报，不凑数。不报：风格、命名、格式、注释/文档、测试缺失，泛化防御性校验（缺少空值检查/限流/鉴权/异常兜底等），可观测性/日志/指标，设计偏好或替代实现，仅凭猜测的边界情况，以及仓库中本来存在的问题。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。";

export const MR_SALIENCE_1A_REPORT_GRANULARITY =
  "报告粒度：同一根因出现在多个文件或多个 hunk 时，合并为一条候选，file/line 指向最主要位置，并在 description 或 evidence 中列出其他受影响位置；同一文件内不同位置若是不同根因才分别报告；不要为同一根因重复报多条候选。输出候选前，确认本遍 diff 的每个变更文件都单独过过一遍。";

export const MR_SALIENCE_1A_CONFIDENCE_LINE =
  "- confidence: 0 到 1 的确定性分数（定义见系统提示；不是严重度，也不是修复把握；低于 0.5 或没有具体失败路径不要报）";

/** RQ-01 实验 salience-1b：保留同根因合并与 confidence 刻度，但放宽高信号范围、取消 <0.5 硬抑制。 */
export const MR_SALIENCE_1B_PHASE5_SCOPE =
  "只报本次 diff 新增/修改行直接支撑、由本次变更引入或加重、且有具体失败场景的实质问题。只要能在本次 diff 上指出具体触发路径和失败后果就应报告（包括依赖 diff 外合理假设、但很可能成立的缺陷）；无法确定是否为作者有意为之的行为，以「事实+后果」陈述报出、交由作者确认，不要因存疑而不报，也不要把「可能是设计意图」当作不报的理由。不报：风格、命名、格式、注释/文档、测试缺失，泛化防御性校验（缺少空值检查/限流/鉴权/异常兜底等），可观测性/日志/指标，设计偏好或替代实现，仅凭猜测且没有具体触发路径的边界情况，以及仓库中本来存在的问题。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。";

export const MR_SALIENCE_1B_REPORT_GRANULARITY = MR_SALIENCE_1A_REPORT_GRANULARITY;

export const MR_SALIENCE_1B_CONFIDENCE_LINE =
  "- confidence: 0 到 1 的确定性分数（定义见系统提示；不是严重度，也不是修复把握；按证据强度如实评分，不要用低置信度凑数，但确有具体触发路径与失败后果的问题不要仅因置信度偏低而省略）";

/** RQ-01 实验 precision-confidence：只替换 precision 档 Phase 5 的 confidence 字段说明。 */
export const MR_PRECISION_CONFIDENCE_FIELD_LINE =
  "- confidence: 0 到 1 的确定性分数（定义见系统提示；不是严重度，也不是修复把握；按证据强度如实评分，不要用低置信度凑数）";


const MR_REPORT_GRANULARITY = `报告粒度与逐文件义务：同一根因出现在多个文件或多个 hunk 时，每个文件位置各报一条候选——不得因为另一个文件已报而省略本文件，也不得把跨文件重复折叠成一条；同一文件内不同位置的问题也各报一条，不要合并成一条候选。输出候选前，确认本遍 diff 的每个变更文件都单独过过一遍：检视实现文件不等于检视它的头文件/接口/配置对应物，文件只是本片中较小或次要的成员，不是跳过它的理由。跨文件观察（不一致、漏改、契约破坏）仍然鼓励，但意见要逐文件逐位置分别提交。`;
const MR_CONFIDENCE_FIELD_LINE = "- confidence: 0 到 1 之间的数字（不是百分比字符串）";

/** MR precision Phase 6 判句（base 原文） */
export const MR_PRECISION_PHASE6_VERDICT =
  "若候选不是本次变更引入或加重、位置不在本遍 diff 的变更 hunk 内、或只有 search_code 上下文而没有 diff 证据，判 pass=false。";

/** MR recall Phase 6 判句（B3，去掉「引入或加重」来源判定） */
export const MR_RECALL_PHASE6_VERDICT =
  "若候选位置不在本遍 diff 的变更 hunk 内、或只有 search_code 上下文而没有 diff 证据，判 pass=false。";

/** SCAN precision Phase 5 范围句（base 原文） */
export const SCAN_PRECISION_PHASE5_SCOPE =
  "只报仓库中已存在代码里、有具体失败场景、且修复能避免真实缺陷的问题；finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。不要报测试缺失、文档/注释/命名/格式类建议。";

/** SCAN balanced Phase 5 范围句（新写草案，零实测） */
export const SCAN_BALANCED_PHASE5_SCOPE =
  "报告仓库中已存在代码里的潜在问题与可疑设计，并说明行为影响（这段代码做了什么 → 会导致什么）；无法确定是否为有意设计的，以「事实+后果」陈述报出、交由维护者确认，不要因存疑而不报；已确认的缺陷照常给出具体失败场景。finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。仍不要报测试缺失、文档/注释/命名/格式类建议。";

/** SCAN recall Phase 5 范围句（新写草案，零实测） */
export const SCAN_RECALL_PHASE5_SCOPE =
  "报告仓库中已存在代码里的问题，包括潜在问题、可疑设计与维护性隐患；无法确定是否为有意设计的，以「事实+后果」陈述报出、交由维护者确认。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议。finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。";

/** SCAN precision Phase 6 判句（base 原文） */
export const SCAN_PRECISION_PHASE6_VERDICT =
  "若候选没有具体失败场景、位置不在真实文件内、或只有 search_code 上下文而没有代码证据，判 pass=false。";

/** SCAN balanced/recall Phase 6 判句（只去定性判据，保留位置/证据） */
export const SCAN_RELAXED_PHASE6_VERDICT =
  "若候选位置不在真实文件内、或只有 search_code 上下文而没有代码证据，判 pass=false。";

export const PHASE_COUNT = PHASE_INSTRUCTIONS.length;

/**
 * 压缩阶段指令（`limits.loop.stageCompression = "compact"`，ADR-0113）：
 *
 * - Phase 1 吸收 Phase 2：一次请求同时产出变更摘要与风险分级；
 * - Phase 3 显式允许空 `neededContext`，让循环可以跳过 Phase 4；
 * - 其余阶段逐字节沿用 `PHASE_INSTRUCTIONS`。
 *
 * 阶段编号与名称保持不变（`Phase N of 6 - <name>.`），审计仍按六阶段记录。
 */
const COMPACT_UNDERSTANDING = `Phase 1 of 6 - Change Understanding.
分析本次合并请求的 unified diff：改了什么、涉及哪些文件与符号、变更意图是什么；同时评定本次变更的风险等级。
本阶段不要调用工具：只基于会话中已有的 diff 与上下文作答；需要检索的上下文留给后续阶段。
只回一个 JSON 对象：{"summary": "<一段中文变更摘要>", "riskClass": "Low" | "Medium" | "High", "reason": "<中文分级理由>"}`;

const COMPACT_CONTEXT_DECISION = `Phase 3 of 6 - Context Decision.
判断除当前会话外，还需要哪些额外上下文才能正确评审本次变更。本阶段只制定计划，不要调用工具。
把计划写成结构化条目：file 是可选的仓库相对路径，symbol 是可选的简单符号名，direction 取 file|definition|references|callers|callees|search，hop 固定为 1，priority 取 must|should。
若变更涉及函数/方法契约（返回值、异常、空值、所有权或副作用）、错误路径或资源生命周期，把调用方与关键被调方列入计划；片内 diff 已经提供的 hunk 不重复计划整文件读取。
只回一个 JSON 对象：{"neededContext":[{"file":"src/Foo.java","symbol":"findUser","direction":"callers","hop":1,"reason":"确认调用方是否传 null","priority":"must"}],"reason":"<中文理由>"}
最多 6 条；file 与 symbol 至少有一个。若当前会话里的 diff 与已有上下文已经足够评审，neededContext 返回空数组。`;

export function buildStageInstruction(
  index: number,
  skipTestFiles: boolean,
  compression: "off" | "compact",
  reviewMode: "diff" | "repo" = "diff",
  priority: ReviewPriorityMode = "precision",
  experiment: PriorityExperiment = "none",
): string {
  if (reviewMode === "repo") {
    const instruction = SCAN_PHASE_INSTRUCTIONS[index];
    if (instruction === undefined) {
      throw new Error(`missing scan phase instruction at index ${String(index)}`);
    }
    return applyScanPriority(instruction, index, priority);
  }
  if (compression === "compact") {
    if (index === 0) {
      return COMPACT_UNDERSTANDING;
    }
    if (index === 2) {
      return COMPACT_CONTEXT_DECISION;
    }
  }
  return buildPhaseInstruction(index, skipTestFiles, priority, experiment);
}

/** 候选生成阶段（Phase 5 / 0-based 4）：测试文件提示的挂载点 */
export const CANDIDATES_PHASE_INDEX = 4;
/** 证据核验阶段（Phase 6 / 0-based 5） */
const VERIFICATION_PHASE_INDEX = 5;

/** MR 档位替换：precision 原样；balanced 只换 Phase 5；recall 换 Phase 5/6。 */
function applyMrPriority(
  instruction: string,
  index: number,
  priority: ReviewPriorityMode,
  experiment: PriorityExperiment = "none",
): string {
  if (
    experiment === "precision-broad-scope" &&
    priority === "precision" &&
    index === CANDIDATES_PHASE_INDEX
  ) {
    return instruction.replace(MR_PRECISION_PHASE5_SCOPE, MR_PRECISION_BROAD_PHASE5_SCOPE);
  }
  if (
    experiment === "precision-neutral-scope" &&
    priority === "precision" &&
    index === CANDIDATES_PHASE_INDEX
  ) {
    return instruction.replace(MR_PRECISION_PHASE5_SCOPE, MR_PRECISION_NEUTRAL_PHASE5_SCOPE);
  }
  if (
    experiment === "salience-1a" &&
    priority === "balanced" &&
    index === CANDIDATES_PHASE_INDEX
  ) {
    return instruction
      .replace(MR_PRECISION_PHASE5_SCOPE, MR_SALIENCE_1A_PHASE5_SCOPE)
      .replace(MR_REPORT_GRANULARITY, MR_SALIENCE_1A_REPORT_GRANULARITY)
      .replace(MR_CONFIDENCE_FIELD_LINE, MR_SALIENCE_1A_CONFIDENCE_LINE);
  }
  if (
    experiment === "salience-1b" &&
    priority === "balanced" &&
    index === CANDIDATES_PHASE_INDEX
  ) {
    return instruction
      .replace(MR_PRECISION_PHASE5_SCOPE, MR_SALIENCE_1B_PHASE5_SCOPE)
      .replace(MR_REPORT_GRANULARITY, MR_SALIENCE_1B_REPORT_GRANULARITY)
      .replace(MR_CONFIDENCE_FIELD_LINE, MR_SALIENCE_1B_CONFIDENCE_LINE);
  }
  if (
    experiment === "precision-confidence" &&
    priority === "precision" &&
    index === CANDIDATES_PHASE_INDEX
  ) {
    return instruction.replace(MR_CONFIDENCE_FIELD_LINE, MR_PRECISION_CONFIDENCE_FIELD_LINE);
  }
  if (
    experiment === "combo-type-gate" &&
    priority === "balanced" &&
    index === CANDIDATES_PHASE_INDEX
  ) {
    return instruction.replace(MR_PRECISION_PHASE5_SCOPE, MR_COMBO_PHASE5_SCOPE);
  }
  if (priority === "balanced" && index === CANDIDATES_PHASE_INDEX) {
    return instruction.replace(MR_PRECISION_PHASE5_SCOPE, MR_BALANCED_PHASE5_SCOPE);
  }
  if (priority === "recall") {
    if (index === CANDIDATES_PHASE_INDEX) {
      return instruction.replace(MR_PRECISION_PHASE5_SCOPE, MR_RECALL_PHASE5_SCOPE);
    }
    if (index === VERIFICATION_PHASE_INDEX) {
      return instruction.replace(MR_PRECISION_PHASE6_VERDICT, MR_RECALL_PHASE6_VERDICT);
    }
  }
  return instruction;
}

/** Repo 档位替换：precision 原样；balanced/recall 换 Phase 5 + Phase 6 定性判据。 */
function applyScanPriority(
  instruction: string,
  index: number,
  priority: ReviewPriorityMode,
): string {
  if (priority === "precision") {
    return instruction;
  }
  let result = instruction;
  if (index === CANDIDATES_PHASE_INDEX) {
    result = result.replace(
      SCAN_PRECISION_PHASE5_SCOPE,
      priority === "balanced" ? SCAN_BALANCED_PHASE5_SCOPE : SCAN_RECALL_PHASE5_SCOPE,
    );
  }
  if (index === VERIFICATION_PHASE_INDEX) {
    result = result.replace(SCAN_PRECISION_PHASE6_VERDICT, SCAN_RELAXED_PHASE6_VERDICT);
  }
  return result;
}

/**
 * 测试文件提示（`limits.testFiles.skip`）：只作阶段消息的**可选附加段**，
 * `PHASE_INSTRUCTIONS` 本体保持稳定（与 Phase 6 skill brief 同缝）。
 *
 * 跳过检视时，测试文件块已从 diff 中整块剔除；提示模型不要凭文件名猜测或
 * 为测试文件产出 finding。关闭跳过时，提示模型按生产代码同等检视。
 */
export function buildTestFilePhaseNote(skipTestFiles: boolean): string {
  return skipTestFiles
    ? "注意：测试文件已按配置从本 diff 中剔除（limits.testFiles.skip = true），包括 test/tests/spec 等测试目录、testdata 目录及测试文件命名约定。文件清单中仍出现的文件属于本遍检视范围，不要仅因路径看起来像测试文件或测试基线就 skipped；确需 skipped 时 reason 必须说明具体不可检视原因。"
    : "注意：测试文件已按配置包含在本 diff 中（limits.testFiles.skip = false）。当变更影响行为时，请按生产代码同等标准检视测试文件。";
}

/**
 * 单个阶段的完整指令（`PHASE_INSTRUCTIONS[index]` + 配置驱动的附加段）。
 * Phase 5 按 `skipTestFiles` 附加测试文件提示；其余阶段逐字节等于原指令。
 */
export function buildPhaseInstruction(
  index: number,
  skipTestFiles: boolean,
  priority: ReviewPriorityMode = "precision",
  experiment: PriorityExperiment = "none",
): string {
  const base = PHASE_INSTRUCTIONS[index];
  if (base === undefined) {
    throw new Error(`missing phase instruction at index ${index}`);
  }
  const instruction = applyMrPriority(base, index, priority, experiment);
  if (index !== CANDIDATES_PHASE_INDEX) {
    return instruction;
  }
  return `${instruction}\n\n${buildTestFilePhaseNote(skipTestFiles)}`;
}

/** 六阶段名（固定顺序；PhaseRecord.phase 与指令前缀一一对应，保持英文契约值） */
export const PHASE_ORDER: readonly string[] = [
  "Change Understanding",
  "Risk Classification",
  "Context Decision",
  "Context Retrieval",
  "Deep Reasoning",
  "Evidence Verification",
];

/** 全仓扫描的六阶段名（Phase 1 为代码理解，不是变更理解） */
export const SCAN_PHASE_ORDER: readonly string[] = [
  "Code Understanding",
  "Risk Classification",
  "Context Decision",
  "Context Retrieval",
  "Deep Reasoning",
  "Evidence Verification",
];
