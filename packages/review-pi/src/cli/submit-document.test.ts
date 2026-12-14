import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";

import {
  REVIEWS_EVAL_FILENAME,
  REVIEWS_SUBMIT_FILENAME,
  SubmitCollector,
  writeOpinionFiles,
} from "./submit-document.js";
import type { ReviewTipLike } from "./presentation-projection.js";
import { REVIEWS_TIPS_ZH_FILENAME } from "./reviews-tips-zh.js";

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tip(overrides: Partial<ReviewTipLike> = {}): ReviewTipLike {
  return {
    id: "F001",
    code: "export const a = 1;",
    review: "review",
    suggestion: "suggestion",
    category: "可靠性",
    subcategory: "空指针安全",
    severity: "Major",
    level: "Major",
    ruleId: "",
    lineNum: 3,
    source: "common-reviewer",
    confidence: "High",
    mergeKey: "src/a.ts\u00003\u0000空指针",
    ...overrides,
  };
}

function collector(): SubmitCollector {
  return new SubmitCollector({
    mode: "mr",
    taskId: "task-1",
    transport: { kind: "mcp", enabled: true },
    filters: { confidenceMin: 0.5, severityMin: "P3", genericReview: true },
  });
}

test("submit 文档：来源字段 / 空 tips 文件 / 汇总 / excluded 全部保留", () => {
  const submit = collector();
  submit.recordFile({
    filePath: "src/a.ts",
    shard: 1,
    reviewTips: [tip()],
    ok: true,
    reason: null,
  });
  submit.recordFile({
    filePath: "src/b.ts",
    shard: 2,
    reviewTips: [],
    ok: false,
    reason: "mcp-disabled",
  });
  submit.recordExcluded({
    findingId: "F009",
    filePath: "src/a.ts",
    lineNum: 9,
    reason: "below-confidence",
  });

  const doc = submit.build({ runId: "run-1", generatedAt: new Date("2026-12-14T00:00:00Z") });

  expect(doc).toMatchObject({
    schemaVersion: 1,
    generatedAt: "2026-12-14T00:00:00.000Z",
    mode: "mr",
    taskId: "task-1",
    runId: "run-1",
    reviewsAllPath: "reviews_all.json",
    transport: { kind: "mcp", enabled: true },
    filters: { confidenceMin: 0.5, severityMin: "P3", genericReview: true },
    summary: { files: 2, tips: 1, filesFailed: 1 },
  });
  expect(doc.files[0]).toMatchObject({ filePath: "src/a.ts", shard: 1, ok: true, reason: null });
  expect(doc.files[1]).toMatchObject({ filePath: "src/b.ts", shard: 2, ok: false });
  expect(doc.excluded).toEqual([
    { findingId: "F009", filePath: "src/a.ts", lineNum: 9, reason: "below-confidence" },
  ]);
});

test("writeOpinionFiles：eval 独立于 submit（无 code 的条目仍可落 eval）", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "opinion-files-"));
  dirs.push(dir);
  const submit = collector();
  submit.recordFile({
    filePath: "src/a.ts",
    shard: 1,
    reviewTips: [],
    ok: true,
    reason: null,
  });
  submit.recordExcluded({
    findingId: "F001",
    filePath: "src/a.ts",
    lineNum: 3,
    reason: "code-unreadable",
  });
  const doc = submit.build({ runId: "run-1", generatedAt: new Date("2026-12-14T00:00:00Z") });
  // eval 是本地过滤视图：源码行读不到也保留（code 空串）。
  const evalDoc = [{ filePath: "src/a.ts", reviewTips: [tip({ code: "" })] }];
  // 上一轮留下的旧名副本（Phase 6 应在写意见文件时清掉）。
  writeFileSync(path.join(dir, REVIEWS_TIPS_ZH_FILENAME), "[]\n", "utf8");

  const written = await writeOpinionFiles(dir, doc, evalDoc);

  expect(JSON.parse(readFileSync(written.submitPath, "utf8"))).toEqual(doc);
  expect(doc.files[0]?.reviewTips).toEqual([]);
  expect(doc.excluded).toEqual([
    { findingId: "F001", filePath: "src/a.ts", lineNum: 3, reason: "code-unreadable" },
  ]);
  const evalText = readFileSync(path.join(dir, REVIEWS_EVAL_FILENAME), "utf8");
  expect(JSON.parse(evalText)).toEqual(evalDoc);
  expect(existsSync(path.join(dir, REVIEWS_TIPS_ZH_FILENAME))).toBe(false);
  expect(written.submitPath.endsWith(REVIEWS_SUBMIT_FILENAME)).toBe(true);
  expect(written.evalPath.endsWith(REVIEWS_EVAL_FILENAME)).toBe(true);
});
