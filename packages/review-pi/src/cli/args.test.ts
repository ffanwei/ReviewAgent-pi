import { describe, expect, test } from "vitest";
import { parseCliArgs, USAGE_TEXT } from "./args.js";

// CLI 参数解析契约（#7 P3b，进程内主缝的第一层）：`review-pi review` /
// `review-pi smoke` / `review-pi config` 三个子命令的 argv 用法面。形态对齐
// DSH 线 args.ts（union 结果、不抛异常——用户输入错误是预期路径），pi 线差异：
// - 检视形态唯一（ADR-0024：A–E 配置矩阵删除，规则 Skill 是唯一形态）；
// - `--config` = 用户级 JSONC 配置路径（ADR-0025；旧的 `--env` 已移除）；
// - 落盘位置由 `--taskId` 决定（ADR-0033；旧的 `--out` 已移除），
//   产物落 `<tasks 根>/<taskId>/{runs,audit}/`；
// - 无 --language 旗标（输出语言是 DSH 线后分家决策，pi 线自立 ADR 前不实装）；
// - smoke = P1b 双探针（网关健康 + 模型可达）。

test("空 argv 与未知子命令 → 用法错误（不抛异常）", () => {
  expect(parseCliArgs([])).toEqual({
    ok: false,
    message: "missing command (expected `review`, `smoke`, `config`, `export`, `clean`, `repo-review`, `repo-spike` or `version`)",
  });
  expect(parseCliArgs(["deploy"])).toEqual({
    ok: false,
    message:
      'unknown command "deploy" (expected `review`, `smoke`, `config`, `export`, `clean`, `repo-review`, `repo-spike` or `version`)',
  });
});

test("version：子命令与 --version / -v 同义；只认 --json（布尔，重复 = 用法错误）", () => {
  expect(parseCliArgs(["version"])).toEqual({ ok: true, command: "version", args: {} });
  expect(parseCliArgs(["--version"])).toEqual({ ok: true, command: "version", args: {} });
  expect(parseCliArgs(["-v"])).toEqual({ ok: true, command: "version", args: {} });
  expect(parseCliArgs(["version", "--json"])).toEqual({
    ok: true,
    command: "version",
    args: { json: true },
  });
  expect(parseCliArgs(["--version", "--json"])).toEqual({
    ok: true,
    command: "version",
    args: { json: true },
  });
  // 版本命令不读配置：--config 不是它的旗标（静默忽略会让「查版本」看起来读过配置）
  expect(parseCliArgs(["version", "--config", "x.jsonc"])).toEqual({
    ok: false,
    message: 'unknown flag "--config"',
  });
  expect(parseCliArgs(["version", "--bogus"])).toEqual({
    ok: false,
    message: 'unknown flag "--bogus"',
  });
  expect(parseCliArgs(["version", "--json", "--json"])).toEqual({
    ok: false,
    message: "duplicate flag --json",
  });
});

test("review 最小 argv：必填旗标 + 全缺省（issue / tasks 根；model 交给配置）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "repo",
    "--mr-diff",
    "case.diff",
    "--taskId",
    "t-1",
  ]);
  expect(parsed).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "repo",
      mr: "case.diff",
      caseId: "case",
      issue: "",
      taskId: "t-1",
    },
  });
});

test("caseId 派生：--mr-diff / --mr-json 文件名去扩展名（含路径与无扩展名形态）", () => {
  const withPath = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "a/b/VUL4J-1.diff",
    "--taskId",
    "t-1",
  ]);
  expect(withPath.ok && withPath.command === "review" && withPath.args.caseId).toBe("VUL4J-1");
  const noExtension = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "diffs/mr-7",
    "--taskId",
    "t-1",
  ]);
  expect(noExtension.ok && noExtension.command === "review" && noExtension.args.caseId).toBe("mr-7");
  const doubleDot = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "x/case.old.diff",
    "--taskId",
    "t-1",
  ]);
  expect(doubleDot.ok && doubleDot.command === "review" && doubleDot.args.caseId).toBe("case.old");
  // JSON 输入同款派生：MR-1234.json → MR-1234（扩展名不参与 caseId）
  const json = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-json",
    "d/MR-1234.json",
    "--taskId",
    "t-1",
  ]);
  expect(json.ok && json.command === "review" && json.args.caseId).toBe("MR-1234");
});

test("MR 输入形态（ADR-0029）：--mr-diff 省键 = 统一 diff；--mr-json 标 json；二选一", () => {
  const diff = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
  ]);
  expect(diff.ok && diff.command === "review" && "mrFormat" in diff.args).toBe(false);

  const json = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-json",
    "m.json",
    "--taskId",
    "t-1",
  ]);
  expect(json).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m.json",
      mrFormat: "json",
      caseId: "m",
      issue: "",
      taskId: "t-1",
    },
  });

  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--mr-json",
      "m.json",
      "--taskId",
      "t-1",
    ]),
  ).toEqual({
    ok: false,
    message: "conflicting flags --mr-diff and --mr-json (give exactly one)",
  });
});

test("taskId（ADR-0033）：必需；单段目录名；首尾空白 trim 后生效", () => {
  expect(parseCliArgs(["review", "--repo", "r", "--mr-diff", "m.diff"])).toEqual({
    ok: false,
    message: "missing required flag --taskId (output goes to <tasks root>/<taskId>)",
  });
  const trimmed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "  VUL4J-38  ",
  ]);
  expect(trimmed.ok && trimmed.command === "review" && trimmed.args.taskId).toBe("VUL4J-38");
  // 校验口径单源在 shared/tasks-dir.ts（该单测覆盖全部分支）；这里只钉「透传成用法错误」
  expect(
    parseCliArgs(["review", "--repo", "r", "--mr-diff", "m.diff", "--taskId", "../escape"]),
  ).toMatchObject({ ok: false, message: expect.stringContaining("invalid --taskId") });
});

test("--tasks-dir：根目录透传（相对路径原样保留，由 main 按 cwd 解析）；缺席省键；空白拒绝", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--tasks-dir",
    "sandbox/tasks",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.tasksDir).toBe("sandbox/tasks");
  const absent = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
  ]);
  expect(absent.ok && absent.command === "review" && "tasksDir" in absent.args).toBe(false);
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--tasks-dir",
      "  ",
    ]),
  ).toEqual({
    ok: false,
    message: 'invalid --tasks-dir "  ": must be a non-empty directory path',
  });
});

test("--out 已移除：给专用迁移提示（不是裸 unknown flag）", () => {
  expect(
    parseCliArgs(["review", "--repo", "r", "--mr-diff", "m.diff", "--out", "out"]),
  ).toEqual({
    ok: false,
    message:
      "--out 已移除（ADR-0033）：产物改落 <tasks 根>/<taskId>/（缺省 /opt/review-pi/tasks 或 ~/.PiAgent/tasks），改用 --taskId <id>（--tasks-dir <dir> 只覆盖 tasks 根目录）",
  });
});

test("--mr 旧旗标：给专用迁移提示（不是裸 unknown flag）", () => {
  expect(parseCliArgs(["review", "--repo", "r", "--mr", "m.diff"])).toEqual({
    ok: false,
    message: "--mr 已改名（ADR-0029）：统一 diff 文件用 --mr-diff，接口 JSON 用 --mr-json",
  });
});

test("--config：路径透传（review / smoke / config 三面）；缺席省键；空白拒绝", () => {
  const review = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m",
    "--taskId",
    "t-1",
    "--config",
    "conf/pi.json",
  ]);
  expect(review.ok && review.command === "review" && review.args.configPath).toBe("conf/pi.json");
  const absent = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m",
    "--taskId",
    "t-1",
  ]);
  expect(absent.ok && absent.command === "review" && "configPath" in absent.args).toBe(false);
  expect(parseCliArgs(["smoke", "--config", "x.json"])).toEqual({
    ok: true,
    command: "smoke",
    args: { configPath: "x.json" },
  });
  expect(parseCliArgs(["config", "show", "--config", "x.json"])).toEqual({
    ok: true,
    command: "config",
    args: { action: "show", configPath: "x.json" },
  });
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--config",
      "  ",
    ]),
  ).toEqual({
    ok: false,
    message: 'invalid --config "  ": must be a non-empty file path',
  });
});

test("--env 已移除：任何子命令都给专用迁移提示（不是裸 unknown flag）", () => {
  const message = "--env 已移除（配置见 --config <file> 或 ~/.PiAgent/PiAgent.jsonc）";
  expect(
    parseCliArgs(["review", "--repo", "r", "--mr-diff", "m", "--taskId", "t-1", "--env", "creds.env"]),
  ).toEqual({
    ok: false,
    message,
  });
  expect(parseCliArgs(["smoke", "--env=x.env"])).toEqual({ ok: false, message });
});

test("规则 Skill 旗标：--rule-skill-zip / --strict-rule-skill（布尔无值）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "packs/rules.zip",
    "--strict-rule-skill",
  ]);
  expect(parsed).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m.diff",
      caseId: "m",
      issue: "",
      taskId: "t-1",
      ruleSkillZips: ["packs/rules.zip"],
      strictRuleSkill: true,
    },
  });
});

test("--rule-skill-zip 可重复，顺序 = CLI 顺序（ADR-0014 多包）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "b.zip",
    "--rule-skill-zip",
    "a.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "b.zip",
    "a.zip",
  ]);
});

test("--rule-skill 可重复（目录形态）；与 --rule-skill-zip 共存且各自保持 CLI 顺序（ADR-0018）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "b.zip",
    "--rule-skill",
    "dirs/second",
    "--rule-skill-zip",
    "a.zip",
    "--rule-skill",
    "dirs/first",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "b.zip",
    "a.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillDirs).toEqual([
    "dirs/second",
    "dirs/first",
  ]);
});

test("--skill 与 --rule-skill 分车道（ADR-0144）：各自保持 CLI 顺序、互不合并", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--skill",
    "dirs/rule-b",
    "--rule-skill",
    "dirs/skill-b",
    "--skill",
    "dirs/rule-a",
    "--rule-skill",
    "dirs/skill-a",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillDirs).toEqual([
    "dirs/skill-b",
    "dirs/skill-a",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.skillDirs).toEqual([
    "dirs/rule-b",
    "dirs/rule-a",
  ]);
});

test("--skill 逗号列表：与重复旗标等价，空白不敏感", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--skill",
    "r1/, r2/ ,r3/",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.skillDirs).toEqual([
    "r1/",
    "r2/",
    "r3/",
  ]);
});

test("--rule-skill-zip 逗号列表：引号内的 `a.zip, b.zip` 展开为多个包，顺序 = 列表顺序（ADR-0034）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "r1.zip, r2.zip,r3.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "r1.zip",
    "r2.zip",
    "r3.zip",
  ]);
});

test("逗号列表对空白不敏感：逗号前后有没有空格等价（ADR-0034）", () => {
  for (const raw of ["a.zip,b.zip", "a.zip, b.zip", "a.zip , b.zip", "  a.zip ,b.zip  "]) {
    const parsed = parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--rule-skill-zip",
      raw,
    ]);
    expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
      "a.zip",
      "b.zip",
    ]);
  }
  // shell 已经按空白切开、逗号前还带空格的 token 形态
  const split = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill",
    "r1/ ,",
    " r2/",
  ]);
  expect(split.ok && split.command === "review" && split.args.ruleSkillDirs).toEqual(["r1/", "r2/"]);
});

test("--rule-skill-zip 逗号列表：shell 按空白切开的 `r1.zip, r2.zip` 归并成一个列表（ADR-0034）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "r1.zip,",
    "r2.zip,",
    "r3.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "r1.zip",
    "r2.zip",
    "r3.zip",
  ]);
});

test("--rule-skill-zip 逗号列表：PowerShell 吞掉逗号的形态（`r1.zip r2.zip r3.zip`）同样成立（ADR-0034）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "r1.zip",
    "r2.zip",
    "r3.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "r1.zip",
    "r2.zip",
    "r3.zip",
  ]);
});

test("--rule-skill 目录逗号列表：`r1/, r2/, r3/` 与重复旗标等价；与 zip 各自保持顺序", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill",
    "r1/,",
    "r2/,",
    "r3/",
    "--rule-skill-zip",
    "a.zip,b.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillDirs).toEqual([
    "r1/",
    "r2/",
    "r3/",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "a.zip",
    "b.zip",
  ]);
});

test("逗号列表与重复旗标混用：按出现顺序展开，空项丢弃（`a.zip,,b.zip` 仍两项）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill-zip",
    "a.zip,,b.zip",
    "--rule-skill-zip",
    "c.zip",
  ]);
  expect(parsed.ok && parsed.command === "review" && parsed.args.ruleSkillZips).toEqual([
    "a.zip",
    "b.zip",
    "c.zip",
  ]);
});

test("逗号列表整值无有效项 → 按未传处理并登记（空串 / 纯空白 / 纯逗号都不报用法错误）", () => {
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--rule-skill-zip",
      " , ",
    ]),
  ).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m.diff",
      caseId: "m",
      issue: "",
      taskId: "t-1",
      emptyRuleSkillFlags: ["--rule-skill-zip"],
    },
  });
});

test("--rule-skill-name 已移除（ADR-0034）：给专用迁移文案，不是裸 unknown flag", () => {
  const message =
    "--rule-skill-name 已移除（ADR-0034）：一个规则包就是一个 skill；多个包用 --rule-skill-zip a.zip,b.zip（或重复旗标）一次传入";
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--rule-skill-name",
      "sample-rule",
    ]),
  ).toEqual({ ok: false, message });
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--rule-skill-name=sample-rule",
    ]),
  ).toEqual({ ok: false, message });
});

test("规则 Skill 旗标缺席即省键（缺省形态不带任何规则键）", () => {
  const parsed = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
  ]);
  expect(parsed.ok && parsed.command === "review" && "ruleSkillZips" in parsed.args).toBe(false);
  expect(parsed.ok && parsed.command === "review" && "ruleSkillDirs" in parsed.args).toBe(false);
  expect(parsed.ok && parsed.command === "review" && "strictRuleSkill" in parsed.args).toBe(false);
});

test("--strict-rule-skill 重复 → 用法错误", () => {
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--strict-rule-skill",
      "--strict-rule-skill",
    ]),
  ).toEqual({ ok: false, message: "duplicate flag --strict-rule-skill" });
});

test("规则包旗标缺值：按未传处理并登记（B 档：忽略但零静默；不报用法错误）", () => {
  // ① argv 末尾缺值
  expect(
    parseCliArgs(["review", "--repo", "r", "--mr-diff", "m", "--taskId", "t-1", "--rule-skill"]),
  ).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m",
      caseId: "m",
      issue: "",
      taskId: "t-1",
      emptyRuleSkillFlags: ["--rule-skill"],
    },
  });
  // ② 值位置被相邻旗标占掉（PowerShell 变量为空时就是这个形态）
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--rule-skill",
      "--strict-rule-skill",
    ]),
  ).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m",
      caseId: "m",
      issue: "",
      taskId: "t-1",
      emptyRuleSkillFlags: ["--rule-skill"],
      strictRuleSkill: true,
    },
  });
  // ③ 只有缺值的那次被摘掉，后面有效的照常生效
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--rule-skill",
      "--rule-skill",
      "a",
    ]),
  ).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m",
      caseId: "m",
      issue: "",
      taskId: "t-1",
      ruleSkillDirs: ["a"],
      emptyRuleSkillFlags: ["--rule-skill"],
    },
  });
  // ④ 三个旗标都缺值：按 argv 顺序登记
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--rule-skill-zip",
      "--rule-skill",
      "--skill",
    ]),
  ).toEqual({
    ok: true,
    command: "review",
    args: {
      repo: "r",
      mr: "m",
      caseId: "m",
      issue: "",
      taskId: "t-1",
      emptyRuleSkillFlags: ["--rule-skill-zip", "--rule-skill", "--skill"],
    },
  });
  // ⑤ 空串 / 纯空白 / 纯逗号也按未传处理（bash 的 `--skill "$dirs"` 变量为空就是这个形态）
  for (const emptyValue of ["", "   ", ","]) {
    expect(
      parseCliArgs(["review", "--repo", "r", "--mr-diff", "m", "--taskId", "t-1", "--rule-skill", emptyValue]),
    ).toEqual({
      ok: true,
      command: "review",
      args: {
        repo: "r",
        mr: "m",
        caseId: "m",
        issue: "",
        taskId: "t-1",
        emptyRuleSkillFlags: ["--rule-skill"],
      },
    });
    expect(
      parseCliArgs(["review", "--repo", "r", "--mr-diff", "m", "--taskId", "t-1", "--skill", emptyValue]),
    ).toEqual({
      ok: true,
      command: "review",
      args: {
        repo: "r",
        mr: "m",
        caseId: "m",
        issue: "",
        taskId: "t-1",
        emptyRuleSkillFlags: ["--skill"],
      },
    });
  }
});

test("未知旗标 / 重复旗标 / 值缺席（含值吞旗标）→ 用法错误", () => {
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--language",
      "zh",
    ]),
  ).toEqual({
    ok: false,
    message: 'unknown flag "--language"',
  });
  expect(
    parseCliArgs(["review", "--repo", "r", "--repo", "r2", "--mr-diff", "m", "--taskId", "t-1"]),
  ).toEqual({
    ok: false,
    message: "duplicate flag --repo",
  });
  expect(parseCliArgs(["review", "--repo"])).toEqual({
    ok: false,
    message: "flag --repo requires a value",
  });
  // 值以 -- 开头 = 相邻旗标被吞（如 `--issue --taskId x`）——fail fast 不静默
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--issue",
      "--taskId",
      "x",
    ]),
  ).toEqual({
    ok: false,
    message: "flag --issue requires a value",
  });
});

test("--env：显式凭据文件路径已不再支持（ADR-0025 废止 ADR-0019）", () => {
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m",
      "--taskId",
      "t-1",
      "--env",
      "creds\\team.env.local",
    ]),
  ).toEqual({
    ok: false,
    message: "--env 已移除（配置见 --config <file> 或 ~/.PiAgent/PiAgent.jsonc）",
  });
});

test("config 子命令：init/show + 旗标组合校验", () => {
  expect(parseCliArgs(["config"])).toEqual({
    ok: false,
    message: "missing config action (expected `init` or `show`)",
  });
  expect(parseCliArgs(["config", "edit"])).toEqual({
    ok: false,
    message: 'unknown config action "edit" (expected `init` or `show`)',
  });
  expect(parseCliArgs(["config", "init"])).toEqual({
    ok: true,
    command: "config",
    args: { action: "init" },
  });
  expect(parseCliArgs(["config", "init", "--force", "--from-env", ".env.local"])).toEqual({
    ok: true,
    command: "config",
    args: { action: "init", force: true, fromEnv: ".env.local" },
  });
  expect(parseCliArgs(["config", "show", "--json"])).toEqual({
    ok: true,
    command: "config",
    args: { action: "show", json: true },
  });
  // 旗标面互斥：show 不写盘，init 不产出 JSON
  expect(parseCliArgs(["config", "show", "--force"])).toEqual({
    ok: false,
    message: "--force / --from-env are only valid with `config init`",
  });
  expect(parseCliArgs(["config", "init", "--json"])).toEqual({
    ok: false,
    message: "--json is only valid with `config show`",
  });
  expect(parseCliArgs(["config", "init", "--from-env"])).toEqual({
    ok: false,
    message: "flag --from-env requires a value",
  });
  expect(parseCliArgs(["config", "init", "--from-env", "  "])).toEqual({
    ok: false,
    message: 'invalid --from-env "  ": must be a non-empty file path',
  });
  expect(parseCliArgs(["config", "init", "--nope"])).toEqual({
    ok: false,
    message: 'unknown flag "--nope"',
  });
});

test("--model（ADR-0093 阶段 1）：接受但忽略；裸旗标/空值/重复都不再是用法错误", () => {
  const base = ["review", "--repo", "r", "--mr-diff", "m", "--taskId", "t-1"];
  const free = parseCliArgs([...base, "--model", "custom-gateway-model"]);
  expect(free.ok && free.command === "review" && free.args.ignoredModel).toEqual({
    raw: "custom-gateway-model",
  });
  expect(free.ok && free.command === "review" && "model" in free.args).toBe(false);

  const absent = parseCliArgs(base);
  expect(absent.ok && absent.command === "review" && "ignoredModel" in absent.args).toBe(false);

  // 空值 / 纯空白：传过即留痕，但不保留值
  for (const blank of ["", "  "]) {
    const parsed = parseCliArgs([...base, "--model", blank]);
    expect(parsed.ok && parsed.command === "review" && parsed.args.ignoredModel).toEqual({});
  }

  // 裸旗标（后接另一个旗标 / argv 结束）：仍然接受
  const bare = parseCliArgs([...base, "--model"]);
  expect(bare.ok && bare.command === "review" && bare.args.ignoredModel).toEqual({});
  const bareBeforeFlag = parseCliArgs([...base, "--model", "--config", "c.jsonc"]);
  expect(
    bareBeforeFlag.ok && bareBeforeFlag.command === "review" && bareBeforeFlag.args.ignoredModel,
  ).toEqual({});

  // 重复出现：首次非空值留作回显，不报 duplicate
  const duplicate = parseCliArgs([...base, "--model", "a", "--model", "b"]);
  expect(
    duplicate.ok && duplicate.command === "review" && duplicate.args.ignoredModel,
  ).toEqual({ raw: "a" });
});

test("--model（smoke）：仍是真实的探针目标，空值报用法错误", () => {
  expect(parseCliArgs(["smoke", "--model", "  "])).toEqual({
    ok: false,
    message: 'invalid --model "  ": must be a non-empty model id (free ids accepted)',
  });
});

test("缺必填旗标：--repo / （--mr-diff | --mr-json）/ --taskId", () => {
  expect(parseCliArgs(["review", "--mr-diff", "m.diff", "--taskId", "t-1"])).toEqual({
    ok: false,
    message: "missing required flag --repo",
  });
  expect(parseCliArgs(["review", "--repo", "r", "--taskId", "t-1"])).toEqual({
    ok: false,
    message: "missing required flag --mr-diff (or --mr-json)",
  });
  expect(parseCliArgs(["review", "--repo", "r", "--mr-diff", "m.diff"])).toEqual({
    ok: false,
    message: "missing required flag --taskId (output goes to <tasks root>/<taskId>)",
  });
});

test("smoke：窄旗标面（仅 --model / --config）；review 专属旗标对 smoke 是未知旗标", () => {
  const smoke = parseCliArgs(["smoke"]);
  expect(smoke).toEqual({ ok: true, command: "smoke", args: {} });
  const withModel = parseCliArgs(["smoke", "--model", "probe-model"]);
  expect(withModel).toEqual({ ok: true, command: "smoke", args: { model: "probe-model" } });
  expect(parseCliArgs(["smoke", "--repo", "r"])).toEqual({
    ok: false,
    message: 'unknown flag "--repo"',
  });
});

test("USAGE_TEXT：宣告六个子命令（stderr 错误路径同款文案，单一来源）", () => {
  expect(USAGE_TEXT).toContain("review-pi review --repo");
  expect(USAGE_TEXT).toContain("review-pi smoke");
  expect(USAGE_TEXT).toContain("review-pi config <init|show>");
  // export（ADR-0036 / ADR-0072）：四个旗标都在用法面
  expect(USAGE_TEXT).toContain("review-pi export [--taskId <id>] [--tasks-dir <dir>] [--path <dir>] [--jsonl | --html] [--native] [--opencode] [--trace <dir>]");
  // repo-review：全仓扫描产品命令；repo-spike 保留为兼容别名
  expect(USAGE_TEXT).toContain("review-pi repo-review --repo <path>");
  expect(USAGE_TEXT).toContain("review-pi repo-spike --repo <path>");
  expect(USAGE_TEXT).toContain("--out <dir>");
  expect(USAGE_TEXT).toContain("--group-by directory|files|language|none");
  // version（ADR-0079）：子命令 + 顶层别名都在用法面；没有 --help
  expect(USAGE_TEXT).toContain("review-pi version [--json]");
  expect(USAGE_TEXT).toContain("review-pi --version");
  expect(USAGE_TEXT).not.toContain("--help");
  // 落盘位置只在 taskId 面上出现（--out 已从 review 用法面移除；repo-spike 用自己的 --out）
  expect(USAGE_TEXT).toContain("--taskId <id>");
  expect(USAGE_TEXT).toContain("--tasks-dir <dir>");
  // 一个包就是一个 skill（ADR-0034）：包内消歧旗标不再宣告
  expect(USAGE_TEXT).not.toContain("--rule-skill-name");
  // `--skill` 是规则 Skill 目录输入的等价旗标
  expect(USAGE_TEXT).toContain("--skill <dir>[,<dir>…]");
  // 纯文本用法面不带 markdown 记号与内部票号
  expect(USAGE_TEXT).not.toContain("**");
  expect(USAGE_TEXT).not.toContain("P1b");
});

test("进度旗标：缺省打印（省键），--no-progress → false", () => {
  const auto = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
  ]);
  expect(auto.ok && auto.command === "review" && "progress" in auto.args).toBe(false);

  const off = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--no-progress",
  ]);
  expect(off.ok && off.command === "review" && off.args.progress).toBe(false);
});

test("--progress 已移除（ADR-0055）：给迁移提示而不是裸 unknown flag", () => {
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--progress",
    ]),
  ).toEqual({
    ok: false,
    message: "--progress 已移除（ADR-0055）：进度事件行缺省打印；不需要时传 --no-progress",
  });
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--no-progress",
      "--no-progress",
    ]),
  ).toEqual({ ok: false, message: "duplicate flag --no-progress" });
});

test("进度旗标：smoke 面不认（只有 review 显示进度）", () => {
  expect(parseCliArgs(["smoke", "--progress"])).toEqual({
    ok: false,
    message: 'unknown flag "--progress"',
  });
  expect(parseCliArgs(["smoke", "--no-progress"])).toEqual({
    ok: false,
    message: 'unknown flag "--no-progress"',
  });
});

test("export 子命令：有值旗标全可选 + --native 布尔旗标 + --trace，缺省全缺席", () => {
  expect(parseCliArgs(["export"])).toEqual({
    ok: true,
    command: "export",
    args: {},
  });
  expect(
    parseCliArgs(["export", "--taskId", "t-1", "--tasks-dir", "D:/tasks", "--path", "out"]),
  ).toEqual({
    ok: true,
    command: "export",
    args: { taskId: "t-1", tasksDir: "D:/tasks", destPath: "out" },
  });
  expect(parseCliArgs(["export", "--trace", "D:/trace"])).toEqual({
    ok: true,
    command: "export",
    args: { traceDir: "D:/trace" },
  });
  expect(parseCliArgs(["export", "--native"])).toEqual({
    ok: true,
    command: "export",
    args: { native: true },
  });
  expect(parseCliArgs(["export", "--native", "--native"])).toEqual({
    ok: false,
    message: "duplicate flag --native",
  });
  expect(parseCliArgs(["export", "--jsonl"])).toEqual({
    ok: true,
    command: "export",
    args: { jsonl: true },
  });
  expect(parseCliArgs(["export", "--html"])).toEqual({
    ok: true,
    command: "export",
    args: { html: true },
  });
  expect(parseCliArgs(["export", "--html", "--path", "out"])).toEqual({
    ok: true,
    command: "export",
    args: { html: true, destPath: "out" },
  });
});

test("export 子命令：格式旗标互斥与重复检测", () => {
  expect(parseCliArgs(["export", "--jsonl", "--html"])).toEqual({
    ok: false,
    message: "--jsonl and --html are mutually exclusive",
  });
  expect(parseCliArgs(["export", "--html", "--native"])).toEqual({
    ok: false,
    message: "--html and --native are mutually exclusive",
  });
  expect(parseCliArgs(["export", "--jsonl", "--opencode"])).toEqual({
    ok: false,
    message: "--jsonl and --opencode are mutually exclusive",
  });
  expect(parseCliArgs(["export", "--html", "--trace", "out"])).toEqual({
    ok: false,
    message: "--html and --trace are mutually exclusive",
  });
  expect(parseCliArgs(["export", "--jsonl", "--jsonl"])).toEqual({
    ok: false,
    message: "duplicate flag --jsonl",
  });
  expect(parseCliArgs(["export", "--html", "--html"])).toEqual({
    ok: false,
    message: "duplicate flag --html",
  });
});

test("export 子命令：taskId 走 review 同口径校验；--path / --tasks-dir 不许空值", () => {
  expect(parseCliArgs(["export", "--taskId", "../escape"])).toEqual({
    ok: false,
    message: 'invalid --taskId "../escape": must not start with "." (task dirs stay visible in ~/.PiAgent/tasks)',
  });
  expect(parseCliArgs(["export", "--taskId", "a/b"])).toEqual({
    ok: false,
    message: 'invalid --taskId "a/b": must not contain path separators (taskId is a single directory name)',
  });
  expect(parseCliArgs(["export", "--tasks-dir", " "])).toEqual({
    ok: false,
    message: 'invalid --tasks-dir " ": must be a non-empty directory path',
  });
  expect(parseCliArgs(["export", "--path", " "])).toEqual({
    ok: false,
    message: 'invalid --path " ": must be a non-empty directory path',
  });
  expect(parseCliArgs(["export", "--config", "x.json"])).toEqual({
    ok: false,
    message: 'unknown flag "--config"',
  });
});

// ---- 检视范围正则（ADR-0078） ----

const reviewBase = (extra: readonly string[]) =>
  parseCliArgs(["review", "--repo", "repo", "--mr-diff", "case.diff", "--taskId", "t-1", ...extra]);

test("--include / --exclude：重复旗标按顺序累积、完全相同去重", () => {
  const parsed = reviewBase([
    "--include",
    "^src/",
    "--include",
    "^pkg/",
    "--include",
    "^src/",
    "--exclude",
    "\\.test\\.ts$",
  ]);
  expect(parsed.ok && parsed.command === "review").toBe(true);
  if (!parsed.ok || parsed.command !== "review") {
    return;
  }
  expect(parsed.args.includePatterns).toEqual(["^src/", "^pkg/"]);
  expect(parsed.args.excludePatterns).toEqual(["\\.test\\.ts$"]);
  expect(parsed.args.emptyPathFilterFlags).toBeUndefined();
});

test("--include / --exclude：缺席省键（交给配置默认）", () => {
  const parsed = reviewBase([]);
  expect(parsed.ok && parsed.command === "review").toBe(true);
  if (!parsed.ok || parsed.command !== "review") {
    return;
  }
  expect(parsed.args.includePatterns).toBeUndefined();
  expect(parsed.args.excludePatterns).toBeUndefined();
});

test("空值 = 本次清空该维度（空串 / 纯空白 / 缺值都登记，不报用法错误）", () => {
  const emptyString = reviewBase(["--include", "", "--exclude", "   "]);
  expect(emptyString.ok && emptyString.command === "review").toBe(true);
  if (!emptyString.ok || emptyString.command !== "review") {
    return;
  }
  expect(emptyString.args.includePatterns).toEqual([]);
  expect(emptyString.args.excludePatterns).toEqual([]);
  expect(emptyString.args.emptyPathFilterFlags).toEqual(["--include", "--exclude"]);

  const missingValue = reviewBase(["--include"]);
  expect(missingValue.ok && missingValue.command === "review").toBe(true);
  if (!missingValue.ok || missingValue.command !== "review") {
    return;
  }
  expect(missingValue.args.includePatterns).toEqual([]);
  expect(missingValue.args.emptyPathFilterFlags).toEqual(["--include"]);
});

test("空值与有效值并存：有效值保留，空值只留痕", () => {
  const parsed = reviewBase(["--include", "", "--include", "^src/"]);
  expect(parsed.ok && parsed.command === "review").toBe(true);
  if (!parsed.ok || parsed.command !== "review") {
    return;
  }
  expect(parsed.args.includePatterns).toEqual(["^src/"]);
  expect(parsed.args.emptyPathFilterFlags).toEqual(["--include"]);
});

test("非法正则：只忽略该条并留痕，不中断命令", () => {
  const parsed = reviewBase(["--include", "*.java", "--exclude", "["]);
  expect(parsed.ok && parsed.command === "review").toBe(true);
  if (!parsed.ok || parsed.command !== "review") {
    return;
  }
  // 旗标出现过、有效条目为零 → 该维度按「清空」处理
  expect(parsed.args.includePatterns).toEqual([]);
  expect(parsed.args.excludePatterns).toEqual([]);
  expect(parsed.args.ignoredPathFilterPatterns?.map((item) => item.flag)).toEqual([
    "--include",
    "--exclude",
  ]);
  expect(parsed.args.ignoredPathFilterPatterns?.[0]?.pattern).toBe("*.java");
  expect(parsed.args.ignoredPathFilterPatterns?.[0]?.reason).toContain("Nothing to repeat");
});

test("非法与合法正则混用：合法条目照常生效", () => {
  const parsed = reviewBase(["--include", "*.java", "--include", "^src/", "--exclude", "["]);
  expect(parsed.ok && parsed.command === "review").toBe(true);
  if (!parsed.ok || parsed.command !== "review") {
    return;
  }
  expect(parsed.args.includePatterns).toEqual(["^src/"]);
  expect(parsed.args.excludePatterns).toEqual([]);
  expect(parsed.args.ignoredPathFilterPatterns).toHaveLength(2);
});

test("多条正则必须重复旗标：裸 token 仍然报 unknown flag（不做空格列表）", () => {
  const parsed = reviewBase(["--include", "^src/", "^pkg/"]);
  expect(parsed.ok).toBe(false);
  if (parsed.ok) {
    return;
  }
  expect(parsed.message).toContain('unknown flag "^pkg/"');
});

// ---------------------------------------------------------------------------
// clean（ADR-0138）
// ---------------------------------------------------------------------------

test("clean：批量模式解析（默认 dry-run；older-than / keep-latest / roots / 布尔旗标）", () => {
  expect(
    parseCliArgs([
      "clean",
      "--older-than",
      "30d",
      "--keep-latest",
      "3",
      "--root",
      "/a",
      "--root",
      "/b",
      "--all-known",
      "--only-logs",
      "--json",
      "--quiet",
    ]),
  ).toEqual({
    ok: true,
    command: "clean",
    args: {
      apply: false,
      olderThanMs: 30 * 86_400_000,
      keepLatest: 3,
      roots: ["/a", "/b"],
      allKnown: true,
      onlyLogs: true,
      json: true,
      quiet: true,
    },
  });
});

test("clean：--apply 与各时长单位", () => {
  const parsed = parseCliArgs(["clean", "--apply", "--older-than", "12H"]);
  expect(parsed.ok && parsed.command === "clean").toBe(true);
  if (!parsed.ok || parsed.command !== "clean") {
    return;
  }
  expect(parsed.args.apply).toBe(true);
  expect(parsed.args.olderThanMs).toBe(12 * 3_600_000);
});

test("clean：--task 定向模式（可重复、去重、校验 taskId）", () => {
  const parsed = parseCliArgs([
    "clean",
    "--apply",
    "--task",
    "a",
    "--task",
    "b",
    "--task",
    "a",
  ]);
  expect(parsed.ok && parsed.command === "clean").toBe(true);
  if (!parsed.ok || parsed.command !== "clean") {
    return;
  }
  expect(parsed.args.tasks).toEqual(["a", "b"]);
  expect(parsed.args.apply).toBe(true);

  expect(parseCliArgs(["clean", "--task", "a/b"])).toMatchObject({
    ok: false,
    message: expect.stringContaining("must not contain path separators"),
  });
});

test("clean：边界必备、模式互斥、--apply/--dry-run 互斥", () => {
  expect(parseCliArgs(["clean", "--apply"])).toEqual({
    ok: false,
    message: "clean requires one of --task <id>, --older-than <duration>, or --keep-latest <n>",
  });
  expect(
    parseCliArgs(["clean", "--apply", "--task", "a", "--older-than", "1d"]),
  ).toMatchObject({ ok: false, message: expect.stringContaining("choose one cleanup mode") });
  expect(
    parseCliArgs(["clean", "--apply", "--dry-run", "--older-than", "1d"]),
  ).toMatchObject({ ok: false, message: expect.stringContaining("conflicting flags") });
});

test("clean：非法时长 / keep-latest / root / 重复布尔旗标", () => {
  expect(parseCliArgs(["clean", "--older-than", "30"])).toMatchObject({
    ok: false,
    message: expect.stringContaining("expected <n><s|m|h|d|w>"),
  });
  expect(parseCliArgs(["clean", "--older-than", "30d", "--keep-latest", "-1"])).toMatchObject({
    ok: false,
    message: expect.stringContaining("non-negative integer"),
  });
  expect(parseCliArgs(["clean", "--older-than", "1d", "--root", " "])).toMatchObject({
    ok: false,
    message: expect.stringContaining("non-empty directory path"),
  });
  expect(parseCliArgs(["clean", "--older-than", "1d", "--apply", "--apply"])).toMatchObject({
    ok: false,
    message: expect.stringContaining("duplicate flag --apply"),
  });
});

test("usage 文案包含 clean", () => {
  expect(USAGE_TEXT).toContain(
    "review-pi clean (--task <id>... | --older-than <duration> [--keep-latest <n>])",
  );
});

// ---- --skill-only（ADR-0153）----

test("--skill-only：布尔旗标，必须至少配一个 Skill 输入", () => {
  // 配了规则 Skill → 解析成功，skillOnly: true
  const withSkill = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--rule-skill",
    "packs/rules",
    "--skill-only",
  ]);
  expect(withSkill).toMatchObject({
    ok: true,
    command: "review",
    args: { skillOnly: true, ruleSkillDirs: ["packs/rules"] },
  });
  // 配了流程 Skill（rule-only 的对偶：flow-only）也合法
  const withFlow = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--skill",
    "packs/flow",
    "--skill-only",
  ]);
  expect(withFlow).toMatchObject({
    ok: true,
    command: "review",
    args: { skillOnly: true, skillDirs: ["packs/flow"] },
  });
  // 一个 Skill 都不传 → 用法错误（不落 run；没有 Skill 就没有检视者）
  const bare = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
    "--skill-only",
  ]);
  expect(bare).toMatchObject({
    ok: false,
    message: expect.stringContaining("--skill-only 需要至少一个 Skill 输入"),
  });
  // 重复旗标 = 用法错误
  expect(
    parseCliArgs([
      "review",
      "--repo",
      "r",
      "--mr-diff",
      "m.diff",
      "--taskId",
      "t-1",
      "--rule-skill",
      "a",
      "--skill-only",
      "--skill-only",
    ]),
  ).toMatchObject({ ok: false, message: "duplicate flag --skill-only" });
  // 不传 = 缺省路径（省键）
  const plain = parseCliArgs([
    "review",
    "--repo",
    "r",
    "--mr-diff",
    "m.diff",
    "--taskId",
    "t-1",
  ]);
  expect(plain.ok && "skillOnly" in plain.args).toBe(false);
});

test("--skill-only 只属于 review：repo-review / repo-spike 不认（未知旗标）", () => {
  expect(
    parseCliArgs(["repo-review", "--repo", "r", "--taskId", "t", "--skill-only"]),
  ).toMatchObject({ ok: false, message: expect.stringContaining("--skill-only") });
  expect(
    parseCliArgs(["repo-spike", "--repo", "r", "--taskId", "t", "--skill-only"]),
  ).toMatchObject({ ok: false, message: expect.stringContaining("--skill-only") });
});

test("usage 文案包含 --skill-only", () => {
  expect(USAGE_TEXT).toContain("[--strict-rule-skill] [--skill-only] [--no-progress]");
});
