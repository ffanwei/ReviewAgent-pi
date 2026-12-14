import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";

import type { Finding } from "../contracts/finding.js";
import type { TaskCallResult } from "../contracts/mcp-task.js";
import type { FullRepoLifecycle } from "../mcp/full-repo-lifecycle.js";
import type { MrReviewResultArgs } from "../mcp/task-tools.js";
import { findingMergeKey } from "../run/findings-merge.js";
import { reportFullRepoBatch } from "./full-repo-report.js";
import { SubmitCollector } from "./submit-document.js";

const dirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "full-repo-report-"));
  dirs.push(dir);
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\nexport const b = 2;\n");
  writeFileSync(path.join(dir, "src", "b.ts"), "export const c = 3;\n");
  return dir;
}

afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F001",
    severity: "P1",
    category: "可靠性",
    file: "src/a.ts",
    line: 2,
    title: "空指针",
    description: "未判空。",
    evidence: ["src/a.ts:2"],
    rule: "",
    confidence: 0.9,
    tips: {
      review: "[缺陷类型] 未判空。影响评估：请求路径 NPE。",
      suggestion: "[重构思路] 判空。代码示例：```if (a == null) return;```",
      subcategory: "空指针安全",
    },
    ...overrides,
  };
}

function fakeLifecycle(
  result: TaskCallResult = { ok: true },
): FullRepoLifecycle & { readonly calls: Omit<MrReviewResultArgs, "taskId">[] } {
  const calls: Omit<MrReviewResultArgs, "taskId">[] = [];
  return {
    calls,
    started: true,
    start: async () => ({ ok: true }),
    reportFile: async (args) => {
      calls.push(args);
      return result;
    },
    reportCurrentTips: async () => ({ ok: true }),
    setInvalidatedTips: () => undefined,
    finish: async () => ({ ok: true, waitedMs: 0 }),
  };
}

test("按文件上报：有意见带 8 字段 tip，无意见文件补空包", async () => {
  const repoPath = tempRepo();
  const lifecycle = fakeLifecycle();
  const logs: string[] = [];

  await reportFullRepoBatch({
    taskId: "repo-1",
    repoPath,
    batch: {
      index: 1,
      key: "src",
      files: ["src/a.ts", "src/b.ts"],
      findings: [finding()],
    },
    lifecycle,
    group: { slug: "g001-src" },
    confidenceMin: 0.5,
    severityMin: "P3",
    log: (line) => logs.push(line),
  });

  expect(lifecycle.calls.map((call) => call.filePath)).toEqual(["src/a.ts", "src/b.ts"]);
  const tip = lifecycle.calls[0]?.reviewTips[0];
  expect(tip).toEqual({
    code: "export const b = 2;",
    review: "#### [问题描述]\n\n未判空。\n\n#### [影响评估]\n\n请求路径 NPE。",
    suggestion: "#### [重构思路]\n\n判空。\n\n#### [修改示例]\n\n```\nif (a == null) return;\n```",
    category: "可靠性",
    subcategory: "空指针安全",
    level: "Major",
    ruleId: null,
    lineNum: "2",
  });
  expect(lifecycle.calls[1]?.reviewTips).toEqual([]);
  expect(logs.join("\n")).toContain("已上报 2 文件 / 1 条意见（补空 1）");
});

test("ADR-0144：来源表命中的全仓规则意见带 ruleSkillName", async () => {
  const repoPath = tempRepo();
  const lifecycle = fakeLifecycle();
  const target = finding();

  await reportFullRepoBatch({
    taskId: "repo-1",
    repoPath,
    batch: {
      index: 1,
      key: "src",
      files: ["src/a.ts"],
      findings: [target],
      skillByMergeKey: new Map([
        [findingMergeKey(target), { ruleSkillName: "java-review" }],
      ]),
    },
    lifecycle,
    group: { slug: "g001-src" },
    confidenceMin: 0.5,
    severityMin: "P3",
    log: () => undefined,
  });

  expect(lifecycle.calls[0]?.reviewTips[0]).toMatchObject({
    lineNum: "2",
    ruleSkillName: "java-review",
  });
  expect(lifecycle.calls[0]?.reviewTips[0]).not.toHaveProperty("skillName");
});

test("零意见组：每个文件各报一次空 tips（不合并成一条）", async () => {
  const repoPath = tempRepo();
  const lifecycle = fakeLifecycle();
  const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"];

  await reportFullRepoBatch({
    taskId: "repo-1",
    repoPath,
    batch: { index: 1, key: "src", files, findings: [] },
    lifecycle,
    group: { slug: "g001-src" },
    confidenceMin: 0.5,
    severityMin: "P3",
    log: () => undefined,
  });

  expect(lifecycle.calls.map((call) => call.filePath)).toEqual(files);
  for (const call of lifecycle.calls) {
    expect(call.reviewTips).toEqual([]);
  }
});

test("上报失败只留痕：不抛错，失败文件不重复补空包", async () => {
  const repoPath = tempRepo();
  const lifecycle = fakeLifecycle({ ok: false, reason: "server rejected" });
  const logs: string[] = [];

  await expect(
    reportFullRepoBatch({
      taskId: "repo-1",
      repoPath,
      batch: {
        index: 1,
        key: "src",
        files: ["src/a.ts", "src/b.ts"],
        findings: [finding()],
      },
      lifecycle,
      group: { slug: "g001-src" },
      confidenceMin: 0.5,
      severityMin: "P3",
      log: (line) => logs.push(line),
    }),
  ).resolves.toBeUndefined();

  // a.ts 有过一次上报尝试（失败），不再补空包；b.ts 正常补空。
  expect(lifecycle.calls.map((call) => call.filePath)).toEqual(["src/a.ts", "src/b.ts"]);
  expect(logs.join("\n")).toContain("server rejected");
});

test("非法 filePath 的 finding 跳过，不阻塞同批文件", async () => {
  const repoPath = tempRepo();
  const lifecycle = fakeLifecycle();
  const logs: string[] = [];

  await reportFullRepoBatch({
    taskId: "repo-1",
    repoPath,
    batch: {
      index: 1,
      key: "src",
      files: ["src/a.ts"],
      findings: [{ ...finding(), file: "../escape.ts" }],
    },
    lifecycle,
    group: { slug: "g001-src" },
    confidenceMin: 0.5,
    severityMin: "P3",
    log: (line) => logs.push(line),
  });

  expect(lifecycle.calls.map((call) => call.filePath)).toEqual(["src/a.ts"]);
  expect(logs.join("\n")).toContain("跳过文件组");
});

/** 与 MR 共用的过滤链：Repo 也按置信度 / 严重级裁剪上报集 */
function submitCollector(): SubmitCollector {
  return new SubmitCollector({
    mode: "repo",
    taskId: "repo-1",
    transport: { kind: "mcp", enabled: true },
    filters: { confidenceMin: 0.5, severityMin: "P3", genericReview: true },
  });
}

test("Repo 补齐置信度 / 严重级过滤：被裁意见进 excluded，文件补空包", async () => {
  const repoPath = tempRepo();
  const lifecycle = fakeLifecycle();
  const submit = submitCollector();

  await reportFullRepoBatch({
    taskId: "repo-1",
    repoPath,
    batch: {
      index: 1,
      key: "src",
      files: ["src/a.ts"],
      findings: [finding({ id: "F-low", confidence: 0.1 })],
    },
    lifecycle,
    group: { slug: "g001-src" },
    confidenceMin: 0.5,
    severityMin: "P3",
    submit,
    log: () => undefined,
  });

  const doc = submit.build({ runId: "run-1", generatedAt: new Date() });
  expect(doc.filters).toMatchObject({ confidenceMin: 0.5, severityMin: "P3" });
  expect(doc.excluded).toEqual([
    { findingId: "F-low", filePath: "src/a.ts", lineNum: 2, reason: "below-confidence" },
  ]);
  expect(lifecycle.calls).toEqual([
    { filePath: "src/a.ts", reviewTips: [] },
  ]);
  expect(doc.files).toEqual([
    { filePath: "src/a.ts", group: "g001-src", reviewTips: [], ok: true, reason: null },
  ]);
});

test("Repo MCP 关闭：lifecycle=null 仍采集逐文件上报集（ok=false）", async () => {
  const repoPath = tempRepo();
  const submit = submitCollector();

  await reportFullRepoBatch({
    taskId: "repo-1",
    repoPath,
    batch: {
      index: 1,
      key: "src",
      files: ["src/a.ts", "src/b.ts"],
      findings: [finding()],
      attempt: 2,
    },
    lifecycle: null,
    group: { slug: "g001-src", attempt: 2 },
    confidenceMin: 0.5,
    severityMin: "P3",
    submit,
    log: () => undefined,
  });

  const doc = submit.build({ runId: "run-1", generatedAt: new Date() });
  expect(doc.files.map((file) => file.filePath)).toEqual(["src/a.ts", "src/b.ts"]);
  expect(doc.files[0]?.reviewTips).toHaveLength(1);
  expect(doc.files[0]).toMatchObject({
    group: "g001-src",
    attempt: 2,
    ok: false,
    reason: "mcp-disabled",
  });
  expect(doc.summary).toEqual({ files: 2, tips: 1, filesFailed: 2 });
});
