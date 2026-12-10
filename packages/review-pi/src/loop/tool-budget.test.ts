import { describe, expect, test } from "vitest";

import {
  computeToolBudgetTotal,
  ToolBudget,
  type ToolBudgetCall,
  type ToolBudgetOptions,
} from "./tool-budget.js";

function options(overrides: Partial<ToolBudgetOptions> = {}): ToolBudgetOptions {
  return {
    files: ["a.ts", "b.ts", "c.ts", "d.ts"],
    profile: { base: 0, perFile: 8, minCalls: 0, maxCalls: 32 },
    perFileFloor: 2,
    perFileCapRequested: 6,
    phase6ReserveRatio: 0.2,
    externalFileCap: 2,
    maxHopDepth: 1,
    attemptMultiplier: 2,
    mode: "enforce",
    disabledTools: [],
    ...overrides,
  };
}

function run(budget: ToolBudget, calls: readonly ToolBudgetCall[]): void {
  for (const call of calls) {
    const decision = budget.admit(call);
    expect(decision.allowed).toBe(true);
    budget.record(call);
  }
}

function shardFile(file: string, phase = 5): ToolBudgetCall {
  return { name: "review.get_file", kind: "shardFile", file, phase };
}

describe("computeToolBudgetTotal", () => {
  test.each([
    ["fullShard 5 files", { base: 24, perFile: 8, minCalls: 32, maxCalls: 64 }, 5, 64],
    ["repo 5 files", { base: 8, perFile: 8, minCalls: 16, maxCalls: 40 }, 5, 40],
    ["lite 1 file", { base: 10, perFile: 8, minCalls: 20, maxCalls: 48 }, 1, 20],
    ["lite 6 files", { base: 10, perFile: 8, minCalls: 20, maxCalls: 48 }, 6, 48],
    ["lite 10 files (ADR-0146)", { base: 10, perFile: 8, minCalls: 20, maxCalls: 80 }, 10, 80],
    ["fullShard 4 files below min", { base: 24, perFile: 8, minCalls: 32, maxCalls: 64 }, 4, 56],
  ])("%s", (_name, profile, files, expected) => {
    expect(computeToolBudgetTotal(profile, files)).toBe(expected);
  });
});

describe("ToolBudget 派生量", () => {
  test("4 文件 / total 32：floor、reserve、phase6、shared、cap 由公式派生", () => {
    const budget = new ToolBudget(options());
    expect(budget.total).toBe(32);
    expect(budget.floorPerFile).toBe(2);
    expect(budget.reserve).toBe(8);
    expect(budget.phase6Pool).toBe(7);
    expect(budget.sharedPool).toBe(17);
    expect(budget.perFileCap).toBe(6);
    expect(budget.attemptCap).toBe(64);
  });

  test("lite 10 文件 / maxCalls 80：floor 2 / cap 6 与 5 文件档一致（ADR-0146）", () => {
    const budget = new ToolBudget(
      options({
        files: Array.from({ length: 10 }, (_, index) => `f${String(index)}.ts`),
        profile: { base: 10, perFile: 8, minCalls: 20, maxCalls: 80 },
      }),
    );
    expect(budget.total).toBe(80);
    expect(budget.floorPerFile).toBe(2);
    expect(budget.reserve).toBe(20);
    expect(budget.phase6Pool).toBe(16);
    expect(budget.sharedPool).toBe(44);
    expect(budget.perFileCap).toBe(6);
  });

  test("每文件 floor 内读取不占 sharedPool，floor 之后才占", () => {
    const budget = new ToolBudget(options());
    run(budget, [shardFile("a.ts"), shardFile("a.ts")]);
    expect(budget.snapshot().sharedUsed).toBe(0);

    run(budget, [shardFile("a.ts")]);
    expect(budget.snapshot().sharedUsed).toBe(1);
  });

  test("超过 perFileCap 的文件读取被拒绝；拒绝不增加 executed", () => {
    const budget = new ToolBudget(options());
    run(budget, Array.from({ length: 6 }, () => shardFile("a.ts")));
    const decision = budget.admit(shardFile("a.ts"));
    expect(decision).toEqual({ allowed: false, reason: "fileCap" });
    expect(budget.snapshot()).toMatchObject({ executed: 6, attempts: 7 });
    expect(budget.snapshot().denied.fileCap).toBe(1);
  });

  test("外部文件受 externalFileCap 与 sharedPool 约束", () => {
    const budget = new ToolBudget(
      options({
        files: ["a.ts"],
        profile: { base: 6, perFile: 0, minCalls: 6, maxCalls: 6 },
        phase6ReserveRatio: 0,
        perFileFloor: 1,
      }),
    );
    const external = (file: string): ToolBudgetCall => ({
      name: "review.find_references",
      kind: "externalFile",
      file,
      phase: 5,
    });
    run(budget, [external("x.ts"), external("x.ts")]);
    expect(budget.admit(external("x.ts"))).toEqual({
      allowed: false,
      reason: "externalFileCap",
    });

    run(budget, [external("y.ts"), external("y.ts"), external("z.ts")]);
    expect(budget.snapshot().sharedUsed).toBe(5);
    expect(budget.admit(external("w.ts"))).toEqual({
      allowed: false,
      reason: "sharedPool",
    });
  });

  test("Phase 6 独立池：Phase 5 用完 sharedPool 后仍可读取，用尽 phase6Pool 才拒绝", () => {
    const budget = new ToolBudget(
      options({
        files: ["a.ts"],
        profile: { base: 20, perFile: 0, minCalls: 20, maxCalls: 20 },
      }),
    );
    const shared: ToolBudgetCall = { name: "review.search_code", kind: "shared", phase: 5 };
    run(budget, Array.from({ length: 14 }, () => shared));
    expect(budget.snapshot()).toMatchObject({ executed: 14, sharedUsed: 14 });

    const phase6: ToolBudgetCall = { name: "review.get_diff", kind: "shared", phase: 6 };
    run(budget, Array.from({ length: 4 }, () => phase6));
    expect(budget.snapshot()).toMatchObject({ executed: 18, phase6Used: 4 });

    expect(budget.admit(phase6)).toEqual({ allowed: false, reason: "phase6" });
  });

  test("调用链 hopDepth 超过 maxHopDepth 被拒绝", () => {
    const budget = new ToolBudget(options());
    const tooDeep: ToolBudgetCall = {
      name: "review.get_call_chain",
      kind: "callChain",
      phase: 5,
      hopDepth: 2,
    };
    expect(budget.admit(tooDeep)).toEqual({ allowed: false, reason: "hopDepth" });

    const allowed: ToolBudgetCall = { ...tooDeep, hopDepth: 1 };
    expect(budget.admit(allowed).allowed).toBe(true);
  });

  test("禁用工具被拒绝", () => {
    const budget = new ToolBudget(
      options({ disabledTools: ["review.search_rule", "review.search_history"] }),
    );
    expect(
      budget.admit({ name: "review.search_rule", kind: "shared", phase: 5 }),
    ).toEqual({ allowed: false, reason: "disabled" });
  });

  test("shadow 只记 denied，不拦截；record 按实际执行计数", () => {
    const budget = new ToolBudget(
      options({ mode: "shadow", disabledTools: ["review.search_rule"] }),
    );
    const call: ToolBudgetCall = { name: "review.search_rule", kind: "shared", phase: 5 };
    expect(budget.admit(call)).toEqual({ allowed: true, shadowDenied: "disabled" });
    budget.record(call);
    expect(budget.snapshot()).toMatchObject({
      executed: 1,
      sharedUsed: 1,
      denied: { disabled: 1 },
    });
  });

  test("attempts 上限：超过 attemptCap 后拒绝", () => {
    const budget = new ToolBudget(
      options({
        files: ["a.ts"],
        profile: { base: 4, perFile: 0, minCalls: 4, maxCalls: 4 },
        mode: "shadow",
      }),
    );
    const call: ToolBudgetCall = { name: "review.get_file", kind: "shardFile", file: "a.ts", phase: 5 };
    for (let index = 0; index < 8; index += 1) {
      expect(budget.admit(call).allowed).toBe(true);
    }
    expect(budget.admit(call)).toEqual({ allowed: true, shadowDenied: "attempts" });
    expect(budget.snapshot().denied.attempts).toBe(1);
  });

  test("executed 达到 total 后拒绝 total", () => {
    const budget = new ToolBudget(
      options({
        files: ["a.ts"],
        profile: { base: 1, perFile: 0, minCalls: 1, maxCalls: 1 },
        phase6ReserveRatio: 0,
      }),
    );
    run(budget, [{ name: "review.search_code", kind: "shared", phase: 5 }]);
    expect(budget.admit({ name: "review.get_diff", kind: "shared", phase: 6 })).toEqual({
      allowed: false,
      reason: "total",
    });
  });

  test("snapshot 列出未读文件与请求分布", () => {
    const budget = new ToolBudget(options());
    run(budget, [shardFile("a.ts"), shardFile("b.ts")]);
    const snapshot = budget.snapshot();
    expect(snapshot.unreadFiles).toEqual(["c.ts", "d.ts"]);
    expect(snapshot.byFile).toEqual({ "a.ts": 1, "b.ts": 1 });
    expect(snapshot.byHop).toEqual({ "1": 2 });
  });

  test("mode=off 不判定、不记 denied", () => {
    const budget = new ToolBudget(
      options({ mode: "off", disabledTools: ["review.search_rule"] }),
    );
    expect(
      budget.admit({ name: "review.search_rule", kind: "shared", phase: 5 }),
    ).toEqual({ allowed: true });
    expect(budget.snapshot().denied.disabled).toBe(0);
  });
});
