import { formatSkillInvocation, type Skill } from "@earendil-works/pi-agent-core";
import type { SkillCandidateBatch } from "../gate/candidate-merge.js";
import { formatHostPlatformNote } from "../tools/skill-bash.js";
import type { RuleSkill } from "./rule-skill.js";

/**
 * skill 检视会话的两段提示词（ADR-0014）。
 *
 * 1. `buildSkillPassInvocation`：skill 会话的 user 消息 = 内核 skill 块 +
 *    输出契约。**与 ADR-0012 的相反**：这里不再净化路径——skill 会话属
 *    **非测量档**，真实 pack 路径（`References are relative to …`）正是
 *    bash cwd 与脚本位置的诚实说明（验收 6 允许 skill 会话含真实路径）。
 *    （净化的是反向：skill 候选进主会话请求前，见 `skill-pass.ts`。）
 * 2. `buildSkillCandidatesBrief`：Phase 6 指令消息尾部的候选清单，告诉主
 *    会话「另有一批 skill 候选要一起裁定」。并入哪一相由 loop 决定（本模块
 *    不持有相位下标）。
 */

/** 规则 Skill 候选 id 形态（跨轮稳定：不含 round；同 file/line 同 skill 恒同 id） */
export function skillCandidateIdTemplate(
  skillName: string,
  lane: "flow" | "rule" = "rule",
): string {
  return lane === "flow"
    ? `FLOW-CHECK@${skillName}@<file>:<line>`
    : `RULE-CHECK@${skillName}@<file>:<line>`;
}

/** skill 会话的平台注入缝（缺省当前进程；测试用） */
export interface SkillPassRuntimeInfo {
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
}

/** skill 会话的输出契约：压住候选拦截链的 gate 陷阱 + JSON 外壳（中文，ADR-0090） */
function invocationContract(
  name: string,
  runtime: SkillPassRuntimeInfo,
  docMode: boolean,
  lane: "flow" | "rule",
  skillOnly: boolean,
): string {
  const isFlow = lane === "flow";
  const opening = isFlow
    ? docMode
      ? skillOnly
        ? "上面的会话只有本次检视的初始上下文（本片 diff 与仓库快照），没有通用检视结果。以它为起点，按本 skill 的检视流程检查本次变更文件（代码与文档）。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录；检视被检对象请用 review.* 工具）。"
        : "上面的会话是主检视会话到 Phase 5 为止的内容。以它为上下文，按本 skill 的检视流程检查本次变更文件（代码与文档）。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录；检视被检对象请用 review.* 工具）。"
      : skillOnly
        ? "上面的会话只有本次检视的初始上下文（本片 diff 与仓库快照），没有通用检视结果。以它为起点，按本 skill 的检视流程检查变更代码。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录）。"
        : "上面的会话是主检视会话到 Phase 5 为止的内容。以它为上下文，按本 skill 的检视流程检查变更代码。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录）。"
    : docMode
      ? skillOnly
        ? "上面的会话只有本次检视的初始上下文（本片 diff 与仓库快照），没有通用检视结果。以它为起点，按本 skill 的规则检查本次变更文件（代码与文档）。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录；检视被检对象请用 review.* 工具）。"
        : "上面的会话是主检视会话到 Phase 5 为止的内容。以它为上下文，按本 skill 的规则检查本次变更文件（代码与文档）。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录；检视被检对象请用 review.* 工具）。"
      : skillOnly
        ? "上面的会话只有本次检视的初始上下文（本片 diff 与仓库快照），没有通用检视结果。以它为起点，再按本 skill 的规则检查变更代码。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录）。"
        : "上面的会话是主检视会话到 Phase 5 为止的内容。以它为上下文，再按本 skill 的规则检查变更代码。你可以调用检视工具，也可以用 `bash` 工具运行本 skill 的辅助命令（PATH 上的任意可执行文件；工作目录是本 skill 的根目录）。";
  const evidence = docMode
    ? "- 证据必填：代码用符号 + 行号 + 摘录；文档用引文 + 目标文件:行 + review.get_file 的结果。没有证据的候选会被丢弃。"
    : "- 证据必填（符号 + 行号 + 摘录）；没有证据的候选会被丢弃。";
  const precedence = isFlow
    ? [
        "- 本会话按用户流程 Skill 检视；SKILL.md 对检视方法、规则、证据、严重级与报告范围有最终解释权，不受通用“少提建议类”口径限制。",
        ...(skillOnly
          ? ["- 本次运行没有通用检视：不要套用通用“只报本次变更引入/加重、不要报存量/测试/文档/命名/格式问题”的口径——是否报告由 SKILL.md 决定。"]
          : []),
        ...(docMode
          ? ["- 若本 skill 的 SKILL.md 对证据、示例或严重级有更具体规定，以其为准。"]
          : []),
      ]
    : [
        "- 本会话按用户规则 Skill 检视；SKILL.md 对规则、证据、严重级与报告范围有最终解释权，不受通用“少提建议类”口径限制。",
        ...(skillOnly
          ? ["- 本次运行没有通用检视：不要套用通用“只报本次变更引入/加重、不要报存量/测试/文档/命名/格式问题”的口径——是否报告由 SKILL.md 决定。"]
          : []),
        ...(docMode
          ? ["- 若本 skill 的 SKILL.md 对证据、示例或严重级有更具体规定，以其为准。"]
          : []),
      ];
  const closing = skillOnly
    ? "- 检视完成后调用 review.submit_candidates 工具提交结果（候选 + 逐文件覆盖）；只有工具不可用时才回 JSON。"
    : isFlow
      ? docMode
        ? '- 若检查后没有流程要求或文档问题存活，回复 {"candidates": []}。'
        : '- 若检查后没有流程要求的问题存活，回复 {"candidates": []}。'
      : docMode
        ? '- 若检查后没有规则违例或文档问题存活，回复 {"candidates": []}。'
        : '- 若检查后没有规则违例存活，回复 {"candidates": []}。';
  return [
    isFlow ? "## 流程 Skill 检视遍（本会话）" : "## 规则 Skill 检视遍（本会话）",
    opening,
    `- ${formatHostPlatformNote(runtime.platform, runtime.arch)}`,
    "",
    ...(skillOnly ? skillOnlyOutputContract() : defaultOutputContract(name, lane)),
    "- 本 skill 包内的文件（SKILL.md 引用的 rules/、references/、scripts/ 等）用 review.get_file 读取：直接写包内相对路径即可（仓库里找不到时回退到包根）；也可写成 skill://<包内相对路径> 强制读包。被检视仓库的文件仍用普通相对路径。",
    `- "rule" 字段按以下优先级填：1) skill 的 rules/ 文件里该规则若有 \`#### 规则ID：<数字>\`，填完整标记（如 "规则ID：1852"，不要只填数字）；2) 否则填该规则 frontmatter 的 id（如 "GEN-SQL-001"）；3) 只有无法对应到单条规则时才用 "${name}"。只有第 1 种形态会被当作平台 ruleId 上报。`,
    "- 自然语言字段（title / description / tips 各字段）一律中文；代码标识符与专有名词保留英文。",
    evidence,
    ...precedence,
    ...(skillOnly
      ? [
          "- 同一文件内不同位置的问题各报一条，不要为控制条数把多处合并成一条（下游按行锚定意见位置）。",
          "- 文档/说明文件是否出候选，由 SKILL.md 决定。",
        ]
      : ["- 不要重复主会话已报告的同一文件同一行的问题。只有确实是另一个缺陷时才再次报告该位置，并在 description 里明确说明差异。"]),
    closing,
  ].join("\n");
}

/** 默认（非 skill-only）输出契约：文本 JSON 外壳（字节冻结，ADR-0014/0108） */
function defaultOutputContract(name: string, lane: "flow" | "rule"): readonly string[] {
  return [
    "输出契约：",
    "- 完成后只回一个 JSON 对象：{\"candidates\": [<符合 Finding 模式的对象>, ...]}。",
    "- 输出格式以本节契约为准；SKILL.md 只覆盖规则、证据与严重级，不得改变 JSON 外壳。",
    "- 即使没有候选，也必须输出 {\"candidates\": []}；不要使用 findings / issues / violations 等其它键，也不要在 JSON 前后添加解释或总结。",
    "- 多条候选必须是多个独立对象；每个对象只出现一次 id，用 },{ 分隔，不要把后一条候选的字段追加到前一个对象里。",
    `- 每条候选的 id 形如 \`${skillCandidateIdTemplate(name, lane)}\`（不含轮次号）。`,
  ];
}

/** skill-only 输出契约（ADR-0153 决策 4）：submit 工具为主，文本 JSON 只是兜底 */
function skillOnlyOutputContract(): readonly string[] {
  return [
    "输出契约：",
    "- 检视完成后调用 review.submit_candidates 工具提交结果：{\"candidates\": [<符合 Finding 模式的对象>, ...], \"files\": [{\"file\": \"<片内路径>\", \"status\": \"checked\" | \"skipped\", \"reason\": \"<skipped 必填>\"}]}。",
    "- candidates 允许空数组（没有发现就提交 []）；files 必须覆盖本片每个变更文件恰好一条——skipped 必须给中文 reason。",
    "- 多次提交按内容键合并候选（后提交覆盖同键），files 以最后一次为准；补全覆盖时可只提交 files、candidates 给空数组。提交后只需回一句简短确认。",
    "- 输出格式以本节契约为准；SKILL.md 只覆盖规则、证据与严重级，不得改变提交外壳。",
    "- 只有工具调用失败时，才改回一个 JSON 对象：{\"candidates\": [...]}。",
    "- 多条候选必须是多个独立对象；每个对象只出现一次 id，用 },{ 分隔，不要把后一条候选的字段追加到前一个对象里。",
  ];
}

/**
 * 构造一个 skill 会话的首条 user 消息：内核 skill 块（真实 pack 路径）+
 * 宿主平台提示 + 输出契约。植入 `description` 与 `content` 由调用方的
 * `RuleSkill` 决定；`runtime` 只用于测试注入平台（缺省当前进程）。
 *
 * `docMode`：本次被检视的 diff 命中 skill / 文档时置 true——通用契约改用
 * 模态中性的证据口径，并让位给专用 SKILL.md 的具体规定；代码 MR 保持旧
 * 字节（离线 trace 与代码侧回归零漂移）。
 */
export function buildSkillPassInvocation(
  skill: RuleSkill,
  runtime: SkillPassRuntimeInfo = {},
  options: { readonly docMode?: boolean; readonly skillOnly?: boolean } = {},
): string {
  const raw: Skill = {
    name: skill.name,
    description: skill.description,
    content: skill.content,
    filePath: skill.filePath,
  };
  return formatSkillInvocation(
    raw,
    invocationContract(
      skill.name,
      runtime,
      options.docMode === true,
      skill.lane ?? "rule",
      options.skillOnly === true,
    ),
  );
}

/** Finding 字段的固定投影顺序（与 `gate/candidate-gate.ts` 的 toFinding 对齐） */
const FINDING_KEYS = [
  "id",
  "severity",
  "category",
  "file",
  "line",
  "title",
  "description",
  "evidence",
  "rule",
  "confidence",
  "tips",
] as const;

/** 候选 → 单行 JSON（合法候选按固定键序；非法候选原样序列化，交给 SCHEMA_INVALID） */
function serializeCandidate(candidate: unknown): string {
  if (typeof candidate === "object" && candidate !== null) {
    const record = candidate as Record<string, unknown>;
    if (FINDING_KEYS.every((key) => key in record)) {
      const ordered: Record<string, unknown> = {};
      for (const key of FINDING_KEYS) {
        ordered[key] = record[key];
      }
      return JSON.stringify(ordered);
    }
  }
  return JSON.stringify(candidate);
}

/**
 * 构造 Phase 6 的 skill 候选清单段。无候选（N=0 / 零产出）⇒ `undefined`
 * （阶段消息逐字节不变——N=0 的「F = E」断言由此成立）。
 *
 * 只列**存活**候选（跨 skill 去重后的批次，见 `gate/candidate-merge.ts`）：
 * 被合并者不会进入候选流，也就不该被要求裁定。
 *
 * `skillOnly`（ADR-0153）：本次运行没有通用候选，清单措辞改为「本次 Skill
 * 检视的全部产出」；默认路径的措辞字节不变。
 */
export function buildSkillCandidatesBrief(
  batches: readonly SkillCandidateBatch[],
  options: { readonly skillOnly?: boolean } = {},
): string | undefined {
  const nonEmpty = batches.filter((batch) => batch.candidates.length > 0);
  if (nonEmpty.length === 0) {
    return undefined;
  }
  const hasFlow = nonEmpty.some((batch) => batch.lane === "flow");
  const lines: string[] = hasFlow
    ? [
        "## Skill 候选",
        "Phase 5 之后独立运行的 Skill 检视遍产出了以下候选。请把它们与你自己的候选一起核验，采用同一标准。",
        "",
      ]
    : [
        "## 规则 Skill 候选",
        "Phase 5 之后独立运行的规则 Skill 检视遍产出了以下候选。请把它们与你自己的候选一起核验，采用同一标准。",
        "",
      ];
  if (options.skillOnly === true) {
    lines.splice(
      0,
      lines.length,
      hasFlow ? "## Skill 候选" : "## 规则 Skill 候选",
      "以下候选来自用户提供的 Skill 检视会话（本次运行没有通用检视，这就是本次评审的全部候选）。请逐条核验其证据。",
      "",
    );
  }
  for (const batch of nonEmpty) {
    const tag = batch.lane === "flow" ? "flow-skill" : "skill";
    lines.push(`<${tag} name="${batch.skill}">`);
    for (const candidate of batch.candidates) {
      lines.push(serializeCandidate(candidate));
    }
    lines.push(`</${tag}>`);
  }
  lines.push(
    "",
    "上面每条候选 id 都必须出现在你的 verdicts 数组里。只复述候选自身主张的证据不算核验。",
    hasFlow
      ? "这些候选来自用户提供的 Skill（流程 / 规则），按 Skill 的规则与严重级核验；不要以“只是建议/风格/文档/测试”为由驳回。"
      : "这些候选来自用户规则 Skill，按 Skill 的规则与严重级核验；不要以“只是建议/风格/文档/测试”为由驳回。",
  );
  return lines.join("\n");
}
