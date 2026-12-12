import { expect, test } from "vitest";
import type { RuleSkill } from "./rule-skill.js";
import {
  buildSkillCandidatesBrief,
  buildSkillPassInvocation,
  skillCandidateIdTemplate,
} from "./skill-pass-brief.js";

// skill 检视会话提示词（ADR-0014 / ADR-0090 中文原生）：会话首消息 =
// skill 块 + 输出契约；Phase 6 简报 = 存活候选清单（无候选 ⇒ undefined，
// 阶段消息逐字节不变）。

const SKILL: RuleSkill = {
  name: "sample-rule",
  description: "Sample project rule skill",
  content: "Check every public method for a null guard.",
  filePath: "C:\\cache\\deadbeef\\sample-rule\\SKILL.md",
  digest: "deadbeef",
  source: { kind: "zip", path: ".review-rules/rules.zip" },
  diagnostics: [],
};

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "RULE-CHECK@sample-rule@src/Foo.java:42",
    severity: "P1",
    category: "可靠性",
    file: "src/Foo.java",
    line: 42,
    title: "空指针解引用",
    description: "该调用点的返回值可能为 null。",
    evidence: ["method Foo.bar at src/Foo.java:42"],
    rule: "sample-rule",
    confidence: 0.7,
    tips: {
      review: "[缺陷类型] 未判空即解引用。影响评估：抛 NullPointerException。",
      suggestion: "[重构思路] 判空。代码示例：`if (x == null) return;`",
      subcategory: "空指针安全",
    },
    ...overrides,
  };
}

test("会话首消息：内核 skill 块（真实 pack 路径）+ 宿主平台提示 + 输出契约", () => {
  const prompt = buildSkillPassInvocation(SKILL, { platform: "win32", arch: "x64" });

  expect(prompt).toContain('<skill name="sample-rule" location="C:\\cache\\deadbeef\\sample-rule\\SKILL.md">');
  expect(prompt).toContain("References are relative to C:\\cache\\deadbeef\\sample-rule.");
  expect(prompt).toContain(SKILL.content);
  // ADR-0020：平台信息进会话指令（按当前 OS 选 bash 命令）
  expect(prompt).toContain("Host platform: Windows (win32, x64)");
  expect(prompt).toContain("prefer `python` over `python3`");
  expect(prompt).toContain('{"candidates": [<符合 Finding 模式的对象>, ...]}');
  // ADR-0108：输出外壳以宿主契约为准；无候选也必须给空数组
  expect(prompt).toContain("输出格式以本节契约为准");
  expect(prompt).toContain('即使没有候选，也必须输出 {"candidates": []}');
  expect(prompt).toContain("不要使用 findings / issues / violations 等其它键");
  expect(prompt).toContain("多条候选必须是多个独立对象");
  expect(prompt).toContain("每个对象只出现一次 id");
  expect(prompt).toContain("RULE-CHECK@sample-rule@<file>:<line>");
  expect(prompt).toContain('1) skill 的 rules/ 文件里该规则若有 `#### 规则ID：<数字>`');
  expect(prompt).toContain('填完整标记（如 "规则ID：1852"，不要只填数字）');
  expect(prompt).toContain('2) 否则填该规则 frontmatter 的 id（如 "GEN-SQL-001"）');
  expect(prompt).toContain('3) 只有无法对应到单条规则时才用 "sample-rule"');
  expect(prompt).toContain("自然语言字段（title / description / tips 各字段）一律中文");
  expect(prompt).toContain("证据必填");
  // 代码 MR：保持旧的代码口径（既有 trace 逐字节不变）
  expect(prompt).toContain("再按本 skill 的规则检查变更代码");
  expect(prompt).toContain("证据必填（符号 + 行号 + 摘录）");
  expect(prompt).not.toContain("检查本次变更文件（代码与文档）");
  // 规则 Skill 去重软约束：硬去重仍由 category 归一 + candidate-merge 承担
  expect(prompt).toContain("不要重复主会话已报告的同一文件同一行的问题");
  // 规则 Skill 优先：不受通用“少提建议类”口径限制（代码模式同样生效）
  expect(prompt).toContain("不受通用“少提建议类”口径限制");
  // 包内文件读取口径（ADR-0107）：get_file 回退包根 / skill:// 强制读包
  expect(prompt).toContain("仓库里找不到时回退到包根");
  expect(prompt).toContain("skill://<包内相对路径> 强制读包");
  expect(prompt).toContain('{"candidates": []}');
});

test("docMode：通用契约改用文档证据口径，并让位给专用 SKILL.md", () => {
  const prompt = buildSkillPassInvocation(
    SKILL,
    { platform: "linux", arch: "x64" },
    { docMode: true },
  );

  expect(prompt).toContain("检查本次变更文件（代码与文档）");
  expect(prompt).toContain("文档用引文 + 目标文件:行 + review.get_file 的结果");
  expect(prompt).toContain("若本 skill 的 SKILL.md 对证据、示例或严重级有更具体规定，以其为准");
  expect(prompt).toContain("检视被检对象请用 review.* 工具");
  expect(prompt).toContain("规则违例或文档问题");
  expect(prompt).not.toContain("再按本 skill 的规则检查变更代码");
});

test("会话首消息缺省用当前进程平台（有平台行即可；不钉死具体 OS）", () => {
  const prompt = buildSkillPassInvocation(SKILL);
  expect(prompt).toMatch(/Host platform: .+ \((win32|darwin|linux|freebsd|openbsd|sunos|aix|android), .+\)/);
});

test("流程 Skill 会话（ADR-0144）：流程措辞 + FLOW-CHECK id 模板，规则路径字节不变", () => {
  const flowSkill: RuleSkill = {
    ...SKILL,
    name: "flow-review",
    lane: "flow",
    filePath: "C:\\cache\\deadbeef\\flow-review\\SKILL.md",
    source: { kind: "dir", path: "packs/flow-review" },
  };
  const flowPrompt = buildSkillPassInvocation(flowSkill, { platform: "win32", arch: "x64" });

  expect(flowPrompt).toContain("## 流程 Skill 检视遍（本会话）");
  expect(flowPrompt).toContain("按本 skill 的检视流程检查变更代码");
  expect(flowPrompt).toContain("本会话按用户流程 Skill 检视");
  expect(flowPrompt).toContain("FLOW-CHECK@flow-review@<file>:<line>");
  expect(flowPrompt).not.toContain("RULE-CHECK@");
  expect(flowPrompt).not.toContain("## 规则 Skill 检视遍");

  // 规则 Skill 的旧字节保持不变
  const rulePrompt = buildSkillPassInvocation(SKILL, { platform: "win32", arch: "x64" });
  expect(rulePrompt).toContain("## 规则 Skill 检视遍（本会话）");
  expect(rulePrompt).toContain("再按本 skill 的规则检查变更代码");
  expect(rulePrompt).toContain("RULE-CHECK@sample-rule@<file>:<line>");
});

test("候选 id 形态不含 round（跨轮稳定）", () => {
  expect(skillCandidateIdTemplate("beta")).toBe("RULE-CHECK@beta@<file>:<line>");
  expect(skillCandidateIdTemplate("beta", "flow")).toBe("FLOW-CHECK@beta@<file>:<line>");
});

test("无候选（无批次 / 批次全空）⇒ undefined（阶段消息逐字节不变）", () => {
  expect(buildSkillCandidatesBrief([])).toBeUndefined();
  expect(
    buildSkillCandidatesBrief([
      { skill: "a", candidates: [] },
      { skill: "b", candidates: [] },
    ]),
  ).toBeUndefined();
});

test("候选清单：按 skill 分组、固定键序、提示逐条裁定", () => {
  const brief = buildSkillCandidatesBrief([
    { skill: "a", candidates: [candidate()] },
    { skill: "b", candidates: [] },
    { skill: "c", candidates: [candidate({ id: "S002", line: 9 })] },
  ]);

  expect(brief).toBeDefined();
  const text = brief as string;
  expect(text).toContain('<skill name="a">');
  expect(text).toContain('<skill name="c">');
  expect(text).not.toContain('<skill name="b">');
  expect(text).toContain(
    '{"id":"RULE-CHECK@sample-rule@src/Foo.java:42","severity":"P1","category":"可靠性","file":"src/Foo.java","line":42,"title":"空指针解引用"',
  );
  // 键序固定：与入参键序无关（id 恒在首位）
  expect(text.indexOf('"id"')).toBeLessThan(text.indexOf('"severity"'));
  expect(text).toContain("上面每条候选 id 都必须出现在你的 verdicts 数组里");
  expect(text).toContain("不要以“只是建议/风格/文档/测试”为由驳回");
});

test("候选清单：流程批次用 flow-skill 标签，规则批次保持旧字节", () => {
  const flowBrief = buildSkillCandidatesBrief([
    { skill: "flow-a", lane: "flow", candidates: [candidate({ id: "FLOW-CHECK@flow-a@src/Foo.java:42" })] },
    { skill: "rule-a", candidates: [candidate()] },
  ]);
  expect(flowBrief).toContain("## Skill 候选");
  expect(flowBrief).toContain('<flow-skill name="flow-a">');
  expect(flowBrief).toContain('<skill name="rule-a">');
  expect(flowBrief).toContain("这些候选来自用户提供的 Skill（流程 / 规则）");

  const ruleBrief = buildSkillCandidatesBrief([
    { skill: "rule-a", candidates: [candidate()] },
  ]);
  expect(ruleBrief).toContain("## 规则 Skill 候选");
  expect(ruleBrief).not.toContain("<flow-skill");
  expect(ruleBrief).toContain("这些候选来自用户规则 Skill");
});

test("schema 非法候选原样序列化（交给候选拦截链的 SCHEMA_INVALID）", () => {
  const brief = buildSkillCandidatesBrief([
    { skill: "a", candidates: [{ id: "broken", line: 0 }] },
  ]);
  expect(brief).toContain('{"id":"broken","line":0}');
});
