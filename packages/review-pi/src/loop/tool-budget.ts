// 每文件工具预算（大 diff / lite / 工具预算方案 §8）：纯函数 + 可观测状态。
//
// 设计要点：
// - total 由 profile 公式派生，片/组级总量不因保底而上升；
// - 每文件前 floor 次读取不占 sharedPool；
// - Phase 6 只消耗 phase6Pool，不占 Phase 5 的保底与共享池；
// - 拒绝只增加 attempts，不增加 executed；
// - shadow 只记 denied、不拦截；enforce 才真正拒绝。

import type {
  ReviewToolName,
  ToolBudgetMode,
  ToolBudgetProfileLimits,
} from "../shared/config-limits.js";

export type ToolBudgetCallKind = "shardFile" | "externalFile" | "shared" | "callChain";

export type ToolBudgetDenyReason =
  | "total"
  | "sharedPool"
  | "fileCap"
  | "externalFileCap"
  | "phase6"
  | "hopDepth"
  | "disabled"
  | "attempts";

export interface ToolBudgetCall {
  readonly name: ReviewToolName | string;
  readonly kind: ToolBudgetCallKind;
  /** 文件级读取（shardFile / externalFile）必填 */
  readonly file?: string;
  /** 1-based 阶段号；Phase 6 = 6 */
  readonly phase: number;
  /** 调用链深度；只对 callChain 有意义 */
  readonly hopDepth?: 1 | 2;
}

export interface ToolBudgetDecision {
  readonly allowed: boolean;
  readonly reason?: ToolBudgetDenyReason;
  /** shadow 模式下本应拒绝的原因（allowed 仍为 true） */
  readonly shadowDenied?: ToolBudgetDenyReason;
}

export interface ToolBudgetAudit {
  readonly mode: ToolBudgetMode;
  readonly total: number;
  readonly executed: number;
  readonly attempts: number;
  readonly floorPerFile: number;
  readonly perFileCap: number;
  readonly reserve: number;
  readonly sharedPool: number;
  readonly sharedUsed: number;
  readonly phase6Pool: number;
  readonly phase6Used: number;
  readonly byFile: Readonly<Record<string, number>>;
  readonly externalByFile: Readonly<Record<string, number>>;
  readonly byHop: Readonly<Record<string, number>>;
  readonly unreadFiles: readonly string[];
  readonly denied: Readonly<Record<ToolBudgetDenyReason, number>>;
}

export interface ToolBudgetOptions {
  readonly files: readonly string[];
  readonly profile: ToolBudgetProfileLimits;
  readonly perFileFloor: number;
  readonly perFileCapRequested: number;
  readonly phase6ReserveRatio: number;
  readonly externalFileCap: number;
  readonly maxHopDepth: 1 | 2;
  readonly attemptMultiplier: number;
  readonly mode: ToolBudgetMode;
  readonly disabledTools: readonly ReviewToolName[];
}

/** total = clamp(base + perFile × files, minCalls, maxCalls) */
export function computeToolBudgetTotal(
  profile: ToolBudgetProfileLimits,
  fileCount: number,
): number {
  const raw = profile.base + profile.perFile * fileCount;
  return Math.max(profile.minCalls, Math.min(profile.maxCalls, raw));
}

/**
 * 一次工具调用的预算状态。构造后通过 `admit` 判定、`record` 记执行；
 * `snapshot` 产出审计投影（调用方只在收尾读一次）。
 */
export class ToolBudget {
  readonly total: number;
  readonly fileCount: number;
  readonly floorPerFile: number;
  readonly perFileCap: number;
  readonly reserve: number;
  readonly sharedPool: number;
  readonly phase6Pool: number;
  readonly externalFileCap: number;
  readonly maxHopDepth: 1 | 2;
  readonly attemptCap: number;
  readonly mode: ToolBudgetMode;

  private readonly files: readonly string[];
  private readonly disabledTools: ReadonlySet<string>;
  private executedCount = 0;
  private sharedUsedCount = 0;
  private phase6UsedCount = 0;
  private attemptsCount = 0;
  private readonly byFileCount = new Map<string, number>();
  private readonly externalByFileCount = new Map<string, number>();
  private readonly byHopCount: Record<number, number> = {};
  private readonly deniedCount: Record<ToolBudgetDenyReason, number> = {
    total: 0,
    sharedPool: 0,
    fileCap: 0,
    externalFileCap: 0,
    phase6: 0,
    hopDepth: 0,
    disabled: 0,
    attempts: 0,
  };

  constructor(options: ToolBudgetOptions) {
    this.files = [...options.files];
    this.fileCount = this.files.length;
    this.total = computeToolBudgetTotal(options.profile, this.fileCount);
    this.floorPerFile = Math.min(
      options.perFileFloor,
      this.fileCount > 0 ? Math.floor((this.total * 0.25) / this.fileCount) : 0,
    );
    this.reserve = this.floorPerFile * this.fileCount;
    this.phase6Pool = Math.ceil(this.total * options.phase6ReserveRatio);
    this.sharedPool = Math.max(0, this.total - this.reserve - this.phase6Pool);
    this.perFileCap =
      this.fileCount > 0
        ? Math.min(
            options.perFileCapRequested,
            this.floorPerFile + Math.max(1, Math.ceil(this.sharedPool / this.fileCount)),
          )
        : options.perFileCapRequested;
    this.externalFileCap = options.externalFileCap;
    this.maxHopDepth = options.maxHopDepth;
    this.attemptCap = this.total * options.attemptMultiplier;
    this.mode = options.mode;
    this.disabledTools = new Set(options.disabledTools);
  }

  /** 调用方按本遍片内文件集判定 get_file 是片内还是片外。 */
  isShardFile(file: string): boolean {
    return this.files.includes(file);
  }

  /** 判定一次调用；attempts 在此递增（拒绝也计 attempts）。 */
  admit(call: ToolBudgetCall): ToolBudgetDecision {
    if (this.mode === "off") {
      this.attemptsCount += 1;
      return { allowed: true };
    }
    this.attemptsCount += 1;
    const reason = this.denyReason(call);
    if (reason === undefined) {
      return { allowed: true };
    }
    this.deniedCount[reason] += 1;
    if (this.mode === "shadow") {
      return { allowed: true, shadowDenied: reason };
    }
    return { allowed: false, reason };
  }

  /** 执行成功后回写计数；只对已放行的调用调用。 */
  record(call: ToolBudgetCall): void {
    this.executedCount += 1;
    const inPhase6 = call.phase === 6;
    if (inPhase6) {
      this.phase6UsedCount += 1;
    }
    if (call.kind === "shardFile" || call.kind === "externalFile") {
      const file = call.file ?? "";
      const current =
        call.kind === "shardFile"
          ? (this.byFileCount.get(file) ?? 0)
          : (this.externalByFileCount.get(file) ?? 0);
      if (call.kind === "shardFile") {
        this.byFileCount.set(file, current + 1);
        if (!inPhase6 && current >= this.floorPerFile) {
          this.sharedUsedCount += 1;
        }
      } else {
        this.externalByFileCount.set(file, current + 1);
        if (!inPhase6) {
          this.sharedUsedCount += 1;
        }
      }
    } else if (!inPhase6) {
      this.sharedUsedCount += 1;
    }
    const hop = call.hopDepth ?? 1;
    this.byHopCount[hop] = (this.byHopCount[hop] ?? 0) + 1;
  }

  /** 审计投影（收尾只读一次；Map → 普通对象）。 */
  snapshot(): ToolBudgetAudit {
    return {
      mode: this.mode,
      total: this.total,
      executed: this.executedCount,
      attempts: this.attemptsCount,
      floorPerFile: this.floorPerFile,
      perFileCap: this.perFileCap,
      reserve: this.reserve,
      sharedPool: this.sharedPool,
      sharedUsed: this.sharedUsedCount,
      phase6Pool: this.phase6Pool,
      phase6Used: this.phase6UsedCount,
      byFile: Object.fromEntries(this.byFileCount),
      externalByFile: Object.fromEntries(this.externalByFileCount),
      byHop: { ...this.byHopCount },
      unreadFiles: this.files.filter((file) => (this.byFileCount.get(file) ?? 0) === 0),
      denied: { ...this.deniedCount },
    };
  }

  private denyReason(call: ToolBudgetCall): ToolBudgetDenyReason | undefined {
    if (this.executedCount >= this.total) {
      return "total";
    }
    if (this.attemptsCount > this.attemptCap) {
      return "attempts";
    }
    if (this.disabledTools.has(call.name)) {
      return "disabled";
    }
    if (
      call.kind === "callChain" &&
      call.hopDepth !== undefined &&
      call.hopDepth > this.maxHopDepth
    ) {
      return "hopDepth";
    }
    if (call.phase === 6) {
      if (this.phase6UsedCount >= this.phase6Pool) {
        return "phase6";
      }
      const reason = this.fileCapReason(call);
      return reason;
    }
    if (call.kind === "shardFile") {
      const file = call.file ?? "";
      const used = this.byFileCount.get(file) ?? 0;
      if (used >= this.perFileCap) {
        return "fileCap";
      }
      if (used < this.floorPerFile) {
        return undefined;
      }
      return this.sharedUsedCount >= this.sharedPool ? "sharedPool" : undefined;
    }
    if (call.kind === "externalFile") {
      const file = call.file ?? "";
      if ((this.externalByFileCount.get(file) ?? 0) >= this.externalFileCap) {
        return "externalFileCap";
      }
      return this.sharedUsedCount >= this.sharedPool ? "sharedPool" : undefined;
    }
    return this.sharedUsedCount >= this.sharedPool ? "sharedPool" : undefined;
  }

  private fileCapReason(call: ToolBudgetCall): ToolBudgetDenyReason | undefined {
    if (call.kind === "shardFile") {
      const file = call.file ?? "";
      return (this.byFileCount.get(file) ?? 0) >= this.perFileCap ? "fileCap" : undefined;
    }
    if (call.kind === "externalFile") {
      const file = call.file ?? "";
      return (this.externalByFileCount.get(file) ?? 0) >= this.externalFileCap
        ? "externalFileCap"
        : undefined;
    }
    return undefined;
  }
}
