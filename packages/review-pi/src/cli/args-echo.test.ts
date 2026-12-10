import { describe, expect, it } from "vitest";

import type { ReviewCliArgs } from "./args.js";
import { formatReviewArgs, type ReviewArgsEcho } from "./args-echo.js";

/**
 * 参数回显的对外契约：一行一个旗标、值已解析/已落成生效值、可重复旗标全列、
 * `--issue` 多行不破行。stdout 契约与本模块无关（只产 stderr 文本）。
 */

const FLAG_WIDTH = 20;
const row = (label: string, value: string): string => `  ${label.padEnd(FLAG_WIDTH)}${value}`;

const BASE_ARGS: ReviewCliArgs = {
  repo: "repo",
  mr: "in/VUL4J-1.diff",
  caseId: "VUL4J-1",
  issue: "",
  taskId: "VUL4J-1",
};

function echo(overrides: Partial<ReviewArgsEcho> = {}): ReviewArgsEcho {
  return {
    repoPath: "D:\\repo",
    mrPath: "D:\\in\\VUL4J-1.diff",
    taskId: "VUL4J-1",
    tasksRoot: "C:\\Users\\me\\.PiAgent\\tasks",
    tasksDirSource: "default",
    configPath: "C:\\Users\\me\\.PiAgent\\PiAgent.jsonc",
    modelId: "deepseek-v4-flash",
    configFromFlag: false,
    progressOn: true,
    ...overrides,
  };
}

describe("formatReviewArgs", () => {
  it("统一 diff 形态：全部旗标各占一行，缺省值标注来源", () => {
    const lines = formatReviewArgs(BASE_ARGS, echo()).split("\n");
    expect(lines[0]).toBe("review-pi: 本次 review 传入参数");
    expect(lines).toContain(row("--repo", "D:\\repo"));
    expect(lines).toContain(row("--mr-diff", "D:\\in\\VUL4J-1.diff"));
    expect(lines).toContain(row("caseId", "VUL4J-1"));
    expect(lines).toContain(row("--issue", "(未传)"));
    expect(lines).toContain(row("--taskId", "VUL4J-1"));
    expect(lines).toContain(
      row("--tasks-dir", "C:\\Users\\me\\.PiAgent\\tasks（缺省）"),
    );
    expect(lines).toContain(row("--model", "(未传)"));
    expect(lines).toContain(row("model.default", "deepseek-v4-flash（生效值）"));
    expect(lines).toContain(row("--config", "C:\\Users\\me\\.PiAgent\\PiAgent.jsonc（缺省用户级路径）"));
    expect(lines).toContain(row("--rule-skill-zip", "(未传)"));
    expect(lines).toContain(row("--rule-skill", "(未传)"));
    expect(lines).toContain(row("--skill", "(未传)"));
    expect(lines).toContain(row("--include", "(未传)"));
    expect(lines).toContain(row("--exclude", "(未传)"));
    expect(lines).toContain(row("--strict-rule-skill", "未启用"));
    expect(lines).toContain(row("--no-progress", "未启用（缺省打印）"));
    // 头部 + 16 个参数行（新增 生效模型 行，ADR-0093）
    expect(lines).toHaveLength(17);
  });

  it("tasks 根来自配置：标注 PiAgent.jsonc 来源（ADR-0137）", () => {
    const text = formatReviewArgs(
      BASE_ARGS,
      echo({ tasksRoot: "/srv/review/tasks", tasksDirSource: "config" }),
    );
    expect(text.split("\n")).toContain(
      row("--tasks-dir", "/srv/review/tasks（PiAgent.jsonc tasksDir）"),
    );
  });

  it("JSON 形态：标签换成 --mr-json；--issue 多行转义后不破行", () => {
    const text = formatReviewArgs(
      {
        ...BASE_ARGS,
        mrFormat: "json",
        mr: "in/files.json",
        issue: "第一行\n第二行",
      },
      echo({ mrPath: "D:\\in\\files.json" }),
    );
    expect(text).toContain(row("--mr-json", "D:\\in\\files.json"));
    expect(text).toContain(row("--issue", '"第一行\\n第二行"'));
    expect(text.split("\n")).toHaveLength(17);
  });

  it("显式参数：不带缺省标注，可重复旗标按传入顺序全列；--model 已废弃并忽略", () => {
    const text = formatReviewArgs(
      {
        ...BASE_ARGS,
        ignoredModel: { raw: "glm-5.3" },
        configPath: "cfg/team.jsonc",
        ruleSkillZips: ["a.zip", "b.zip"],
        ruleSkillDirs: ["rules"],
        skillDirs: ["rules2"],
        includePatterns: ["^src/", "^pkg/"],
        excludePatterns: [],
        strictRuleSkill: true,
        progress: false,
      },
      echo({
        modelId: "deepseek-v4-flash",
        ignoredModel: { raw: "glm-5.3" },
        configFromFlag: true,
        tasksDirSource: "flag",
        progressOn: false,
      }),
    );
    expect(text.split("\n")).toContain(row("--model", "glm-5.3（已废弃，已忽略）"));
    expect(text.split("\n")).toContain(row("model.default", "deepseek-v4-flash（生效值）"));
    expect(text.split("\n")).toContain(row("--config", "C:\\Users\\me\\.PiAgent\\PiAgent.jsonc"));
    expect(text.split("\n")).toContain(row("--tasks-dir", "C:\\Users\\me\\.PiAgent\\tasks"));
    expect(text).toContain(row("--rule-skill-zip", "a.zip, b.zip"));
    expect(text).toContain(row("--rule-skill", "rules"));
    expect(text).toContain(row("--skill", "rules2"));
    expect(text).toContain(row("--include", "^src/, ^pkg/"));
    expect(text).toContain(row("--exclude", "(空：本次清空 exclude)"));
    expect(text).toContain(row("--strict-rule-skill", "已启用"));
    expect(text.split("\n")).toContain(row("--no-progress", "已启用（进度事件行静默）"));
  });
});
