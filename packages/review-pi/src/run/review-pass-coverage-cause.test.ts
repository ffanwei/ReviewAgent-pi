import { describe, expect, test } from "vitest";

import type { RunAudit } from "../contracts/run.js";
import type { ToolBudgetAudit } from "../loop/tool-budget.js";
import { TRUNCATION_MODEL_LENGTH, TRUNCATION_TOOL_BUDGET } from "../loop/constants.js";
import { coverageCauseFor } from "./review-pass.js";

function auditOf(overrides: {
  readonly reasons?: readonly string[];
  readonly denied?: Partial<ToolBudgetAudit["denied"]>;
}): RunAudit {
  const denied = {
    total: 0,
    sharedPool: 0,
    fileCap: 0,
    externalFileCap: 0,
    phase6: 0,
    hopDepth: 0,
    disabled: 0,
    attempts: 0,
    ...(overrides.denied ?? {}),
  };
  const toolBudget = {
    mode: "enforce",
    total: 64,
    executed: 10,
    attempts: 10,
    floorPerFile: 2,
    perFileCap: 10,
    reserve: 6,
    sharedPool: 40,
    sharedUsed: 1,
    phase6Pool: 12,
    phase6Used: 0,
    byFile: {},
    externalByFile: {},
    byHop: {},
    unreadFiles: [],
    denied,
  } satisfies ToolBudgetAudit;
  return {
    truncationReasons: overrides.reasons ?? [],
    toolBudget,
  } as unknown as RunAudit;
}

describe("coverageCauseFor", () => {
  test("输出截断优先于工具预算", () => {
    const audit = auditOf({
      reasons: [TRUNCATION_MODEL_LENGTH, TRUNCATION_TOOL_BUDGET],
      denied: { total: 1 },
    });
    expect(coverageCauseFor({ audit, complete: true })).toBe("output-truncated");
  });

  test("只有 total/sharedPool/phase6/attempts 算 budget", () => {
    for (const denied of [
      { total: 1 },
      { sharedPool: 1 },
      { phase6: 1 },
      { attempts: 1 },
    ]) {
      expect(
        coverageCauseFor({
          audit: auditOf({ reasons: [TRUNCATION_TOOL_BUDGET], denied }),
          complete: true,
        }),
      ).toBe("budget");
    }
  });

  test("只有 per-file / external-file / hop / disabled 拒绝落 tool-cap", () => {
    for (const denied of [
      { fileCap: 1 },
      { externalFileCap: 2 },
      { hopDepth: 1 },
      { disabled: 1 },
    ]) {
      expect(
        coverageCauseFor({
          audit: auditOf({ reasons: [TRUNCATION_TOOL_BUDGET], denied }),
          complete: true,
        }),
      ).toBe("tool-cap");
    }
  });

  test("硬预算拒绝与 tool-cap 并存时以 budget 为准", () => {
    const audit = auditOf({
      reasons: [TRUNCATION_TOOL_BUDGET],
      denied: { sharedPool: 1, externalFileCap: 2 },
    });
    expect(coverageCauseFor({ audit, complete: true })).toBe("budget");
  });

  test("缺少 toolBudget 明细时回退 budget；无截断按 complete 区分", () => {
    const noBudget = {
      truncationReasons: [TRUNCATION_TOOL_BUDGET],
    } as unknown as RunAudit;
    expect(coverageCauseFor({ audit: noBudget, complete: true })).toBe("budget");
    expect(
      coverageCauseFor({ audit: auditOf({}), complete: true }),
    ).toBe("no-signal");
    expect(
      coverageCauseFor({ audit: auditOf({}), complete: false }),
    ).toBe("round-cap");
  });
});
