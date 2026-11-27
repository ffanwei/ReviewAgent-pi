import { describe, expect, test } from "vitest";

import type { NotReachedRecheckLimits } from "../shared/config-limits.js";
import { buildCoverageLedger } from "./coverage-ledger.js";
import {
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
      },
      {
        enabled: true,
        rounds: 1,
        targetedHunks: 1,
        candidates: 0,
        addedCandidates: 0,
        targets: [{ file: "src/A.ts", hunkIndex: 1 }],
      },
    ]);
    expect(merged).toMatchObject({
      enabled: true,
      rounds: 2,
      targetedHunks: 3,
      candidates: 1,
      addedCandidates: 1,
    });
    expect(merged.targets).toHaveLength(2);
  });
});
