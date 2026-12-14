import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";

import type { Finding } from "../contracts/finding.js";
import type { SemanticTipEntry } from "./report-payload.js";
import { reportShardFindings } from "./shard-report.js";
import { SubmitCollector } from "./submit-document.js";

const dirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "shard-report-"));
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

function collector(): SubmitCollector {
  return new SubmitCollector({
    mode: "mr",
    taskId: "task-1",
    transport: { kind: "none" },
    filters: { confidenceMin: 0.5, severityMin: "P3", genericReview: true },
  });
}

test("MCP 关闭：仍采集逐文件上报集（有 tips / 空 tips 都在，ok=false）", async () => {
  const submit = collector();
  const semanticByMergeKey = new Map<string, SemanticTipEntry>();
  const uncoveredReasonByMergeKey = new Map<string, string>();

  await reportShardFindings({
    label: { index: 1, total: 1 },
    findings: [finding()],
    files: ["src/a.ts", "src/b.ts"],
    taskId: "task-1",
    repoPath: tempRepo(),
    reporter: null,
    shard: 1,
    submit,
    reportedFiles: [],
    submittedFindingKeys: new Set<string>(),
    semanticByMergeKey,
    uncoveredReasonByMergeKey,
    confidenceMin: 0.5,
    severityMin: "P3",
  });

  const doc = submit.build({ runId: "run-1", generatedAt: new Date() });
  expect(doc.files.map((file) => file.filePath)).toEqual(["src/a.ts", "src/b.ts"]);
  // 单遍：submit 文件组不带 shard 来源（ADR-0152）。
  expect(doc.files[0]).toMatchObject({ ok: false, reason: "mcp-disabled" });
  expect(doc.files[0]).not.toHaveProperty("shard");
  expect(doc.files[0]?.reviewTips).toHaveLength(1);
  expect(doc.files[0]?.reviewTips[0]).toMatchObject({
    id: "F001",
    severity: "Major",
    level: "Major",
    confidence: "High",
    lineNum: 2,
  });
  expect(doc.files[0]?.reviewTips[0]?.mergeKey).toBeDefined();
  expect(doc.files[1]).toMatchObject({ reviewTips: [], ok: false, reason: "mcp-disabled" });
  expect(doc.summary).toEqual({ files: 2, tips: 1, filesFailed: 2 });
});

test("分片：submit 文件组带片来源（shard = 1-based 片号）", async () => {
  const submit = collector();
  await reportShardFindings({
    label: { index: 2, total: 3 },
    findings: [],
    files: ["src/a.ts"],
    taskId: "task-1",
    repoPath: tempRepo(),
    reporter: null,
    shard: 2,
    submit,
    reportedFiles: [],
    submittedFindingKeys: new Set<string>(),
    semanticByMergeKey: new Map<string, SemanticTipEntry>(),
    uncoveredReasonByMergeKey: new Map<string, string>(),
    confidenceMin: 0.5,
    severityMin: "P3",
  });

  const doc = submit.build({ runId: "run-1", generatedAt: new Date() });
  expect(doc.files[0]).toMatchObject({ filePath: "src/a.ts", shard: 2, ok: false });
});

test("置信度 / 严重级过滤：被丢弃的意见进 excluded，文件仍按空 tips 登记", async () => {
  const submit = collector();
  const semanticByMergeKey = new Map<string, SemanticTipEntry>();
  const uncoveredReasonByMergeKey = new Map<string, string>();

  await reportShardFindings({
    label: { index: 1, total: 1 },
    findings: [finding({ confidence: 0.1, id: "F-low" }), finding({ severity: "P3", id: "F-p3" })],
    files: ["src/a.ts"],
    taskId: "task-1",
    repoPath: tempRepo(),
    reporter: null,
    shard: 1,
    submit,
    reportedFiles: [],
    submittedFindingKeys: new Set<string>(),
    semanticByMergeKey,
    uncoveredReasonByMergeKey,
    confidenceMin: 0.5,
    severityMin: "P2",
  });

  const doc = submit.build({ runId: "run-1", generatedAt: new Date() });
  expect(doc.excluded).toEqual([
    { findingId: "F-low", filePath: "src/a.ts", lineNum: 2, reason: "below-confidence" },
    { findingId: "F-p3", filePath: "src/a.ts", lineNum: 2, reason: "below-severity" },
  ]);
  expect(doc.files).toHaveLength(1);
  expect(doc.files[0]).toMatchObject({ filePath: "src/a.ts", reviewTips: [] });
});
