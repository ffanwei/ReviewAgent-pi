import { describe, expect, test } from "vitest";

import type { NotReachedRecheckLimits } from "../shared/config-limits.js";
import { buildCoverageLedger } from "./coverage-ledger.js";
import {
  acceptNoIssueClaims,
  mergeNotReachedRecheckAudits,
  selectNotReachedRecheckTargets,
} from "./not-reached-recheck.js";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,1 +1,1 @@",
  "-a",
  "+b",
  "@@ -10,1 +10,2 @@",
  "-c",
  "+d",
  "+e",
  "@@ -20,1 +21,4 @@",
  "-f",
  "+g",
  "+h",
  "+i",
  "+j",
].join("\n");

const LIMITS: NotReachedRecheckLimits = {
  enabled: true,
  topFraction: 0.5,
  maxHunks: 20,
  allowNoIssue: false,
};

describe("selectNotReachedRecheckTargets", () => {
  test("按 hunk 跨度降序选 topFraction，maxHunks 是绝对上限", () => {
    const ledger = buildCoverageLedger(DIFF);
    const targets = selectNotReachedRecheckTargets({
      ledger,
      candidates: [],
      findings: [],
      limits: LIMITS,
    });
    expect(targets.map((target) => target.hunkIndex)).toEqual([3, 2]);

    const capped = selectNotReachedRecheckTargets({
      ledger,
      candidates: [],
      findings: [],
      limits: { ...LIMITS, topFraction: 1, maxHunks: 1 },
    });
    expect(capped.map((target) => target.hunkIndex)).toEqual([3]);
  });

  test("当前候选与已接受 findings 命中过的 hunk 不进入复核", () => {
    const ledger = buildCoverageLedger(DIFF);
    const targets = selectNotReachedRecheckTargets({
      ledger,
      candidates: [{ id: "F001", file: "src/a.ts", line: 1 }],
      findings: [
        {
          id: "F002",
          severity: "P1",
          category: "可靠性",
          file: "src/a.ts",
          line: 10,
          title: "t",
          description: "d",
          evidence: ["+d"],
          rule: "R",
          confidence: 0.8,
        },
      ],
      limits: { ...LIMITS, topFraction: 1 },
    });
    expect(targets.map((target) => target.hunkIndex)).toEqual([3]);
  });
});

describe("mergeNotReachedRecheckAudits", () => {
  test("计数求和，targets 去重", () => {
    const merged = mergeNotReachedRecheckAudits([
      {
        enabled: true,
        rounds: 1,
        targetedHunks: 2,
        candidates: 1,
        addedCandidates: 1,
        targets: [
          { file: "src/a.ts", hunkIndex: 1 },
          { file: "src/a.ts", hunkIndex: 2 },
        ],
        noIssueClaims: 1,
        noIssueRejected: 0,
        noIssueTargets: [{ file: "src/a.ts", hunkIndex: 1 }],
      },
      {
        enabled: true,
        rounds: 1,
        targetedHunks: 1,
        candidates: 0,
        addedCandidates: 0,
        targets: [{ file: "src/A.ts", hunkIndex: 1 }],
        noIssueClaims: 1,
        noIssueRejected: 2,
        noIssueTargets: [{ file: "src/A.ts", hunkIndex: 1 }],
      },
    ]);
    expect(merged).toMatchObject({
      enabled: true,
      rounds: 2,
      targetedHunks: 3,
      candidates: 1,
      addedCandidates: 1,
      noIssueClaims: 2,
      noIssueRejected: 2,
    });
    expect(merged.targets).toHaveLength(2);
    expect(merged.noIssueTargets).toHaveLength(1);
  });
});

describe("acceptNoIssueClaims（M-08）", () => {
  const targets = [
    { file: "src/a.ts", hunkIndex: 1 },
    { file: "src/a.ts", hunkIndex: 2 },
  ];

  test("M-07 语义：allowNoIssue=false 时所有 no-issue 都被拒绝", () => {
    const result = acceptNoIssueClaims({
      claims: [
        {
          file: "src/a.ts",
          hunk: 1,
          status: "no-issue",
          reason: "纯格式化",
          evidence: ["仅缩进变化"],
        },
      ],
      targets,
      allowNoIssue: false,
    });
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected).toBe(1);
    expect(result.targets).toHaveLength(0);
  });

  test("只接受有 evidence 且命中目标 hunk 的 no-issue", () => {
    const result = acceptNoIssueClaims({
      claims: [
        {
          file: "src/a.ts",
          hunk: 1,
          status: "no-issue",
          reason: "纯格式化",
          evidence: ["仅缩进变化"],
        },
        { file: "src/a.ts", hunk: 2, status: "no-issue", reason: "无证据" },
        {
          file: "src/a.ts",
          hunk: 3,
          status: "no-issue",
          reason: "非目标",
          evidence: ["x"],
        },
        {
          file: "src/a.ts",
          hunk: 1,
          status: "no-issue",
          reason: "重复",
          evidence: ["y"],
        },
      ],
      targets,
      allowNoIssue: true,
    });
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]).toMatchObject({ hunk: 1, reason: "纯格式化" });
    expect(result.rejected).toBe(3);
    expect(result.targets).toEqual([{ file: "src/a.ts", hunkIndex: 1 }]);
  });

  test("文件路径大小写与反斜杠归一后仍命中目标", () => {
    const result = acceptNoIssueClaims({
      claims: [
        {
          file: "SRC\\A.TS",
          hunk: 2,
          status: "no-issue",
          reason: "等价重构",
          evidence: ["第 10-11 行行为不变"],
        },
      ],
      targets,
      allowNoIssue: true,
    });
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toBe(0);
  });
});
