import type { CoverageLedger } from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import type { SkillAttribution } from "../contracts/run.js";
import type { RepoSnapshotFile } from "../loop/messages.js";
import type { UsageLedgerSummary } from "../observability/usage-ledger.js";

/**
 * repo-spike：全仓检视的**一次性探针**。
 *
 * 目标不是产品化 scan，而是用最小改动验证：
 * - 仓库文件枚举 / 分组能否确定性工作；
 * - 把每个文件合成为「新文件」unified diff 后，现有 MR 流水线能否跑通；
 * - 按目录/文件数分组、每组一次 `runReviewOutcome` 是否可控；
 * - 规则 Skill 能否透传。
 *
 * 明确不承诺：行锚点语义、覆盖账本、scan 专用提示词、评测口径。
 */
export type RepoSpikeGroupBy = "directory" | "files" | "language" | "none";

export interface RepoSpikeOptions {
  readonly repoPath: string;
  readonly outDir: string;
  readonly groupBy: RepoSpikeGroupBy;
  readonly maxFilesPerGroup: number;
  readonly maxGroupChars: number;
  readonly maxGroups: number;
  readonly maxFiles: number;
  readonly maxFileChars: number;
  readonly maxRounds: number;
  readonly groupConcurrency: number;
  /** 是否把测试文件纳入检视（缺省 false，与全仓扫描契约一致） */
  readonly includeTests: boolean;
  /**
   * git 仓库是否只枚举已跟踪文件（缺省 true）。false = 同时纳入未被 ignore 的
   * untracked 文件；非 git 仓库不生效。
   */
  readonly trackedOnly?: boolean;
  readonly dryRun: boolean;
  /** 从 `<out>/job.json` 续跑：校验快照 / 配置 / 计划 hash 后跳过已完成组 */
  readonly resume?: boolean;
  /**
   * 续跑时放行配置变化（模型 / 规则 Skill / 运行参数，ADR-0135）：已完成组
   * 保留旧结果，剩余组按本次配置跑；快照与分组计划仍必须一致。
   */
  readonly allowConfigChange?: boolean;
  /** 总 token 预算（含缓存）；0 / 缺省 = 不限；达到后停止派发新组 */
  readonly maxTotalTokens?: number;
  /** 单组最多尝试次数（仅临时错误重试；缺省 3） */
  readonly groupAttempts?: number;
  /**
   * 单组墙钟预算（毫秒；缺省 600,000 = 10 分钟）：从该组第一次尝试开始计时，
   * 超预算后不再做组级重试，直接记 failed，避免一个坏组拖垮整轮。
   * 0 = 不设上限。
   */
  readonly groupTimeBudgetMs?: number;
  /** 单组硬时限（毫秒；0 = 不限）：按组累计（含重试），到点记 failed 并继续其他组（ADR-0148） */
  readonly groupMaxMs?: number;
  /** 只检视该仓库相对路径前缀（POSIX，空 = 全仓） */
  readonly pathPrefix?: string;
  /** 只检视这些仓库相对路径（POSIX，精确匹配；用于补跑指定组/文件） */
  readonly files?: readonly string[];
  /** 路径白名单正则（`--include`）：命中任一才保留；空 = 不过滤 */
  readonly includeRegexes?: readonly RegExp[];
  /** 路径黑名单正则（`--exclude`）：命中即剔除，优先于白名单 */
  readonly excludeRegexes?: readonly RegExp[];
  readonly ruleSkillZips?: readonly string[];
  readonly ruleSkillDirs?: readonly string[];
  /** 流程 Skill 目录（`--skill`，ADR-0144）；排在规则 Skill 之前执行 */
  readonly skillDirs?: readonly string[];
  readonly strictRuleSkill?: boolean;
  readonly onProgress?: (line: string) => void;
}

export interface RepoFile {
  /** 仓库相对 POSIX 路径 */
  readonly path: string;
  readonly size: number;
}

export interface SkippedFile {
  readonly path: string;
  readonly reason: string;
}

export interface EnumeratedRepo {
  readonly files: readonly RepoFile[];
  readonly skipped: readonly SkippedFile[];
  /** 发现的总数（含被过滤的） */
  readonly discovered: number;
}

export interface RepoGroup {
  /** 1-based 组号 */
  readonly index: number;
  readonly key: string;
  readonly files: readonly RepoFile[];
  /** 估算字符数（文件大小 + diff 头开销） */
  readonly estimatedChars: number;
  /** 单文件估算超过 maxGroupChars、按大文件例外单独成组 */
  readonly soloLarge?: boolean;
}

export interface GroupPlan {
  readonly groups: readonly RepoGroup[];
  readonly skipped: readonly SkippedFile[];
}

export interface SyntheticGroup {
  readonly group: RepoGroup;
  readonly diff: string;
  readonly files: readonly string[];
  /** 模型可见的文件快照（repo 模式初始消息用；无 diff 头） */
  readonly snapshot: readonly RepoSnapshotFile[];
  readonly chars: number;
  readonly skipped: readonly SkippedFile[];
}

export type RepoSpikeGroupStatus = "reviewed" | "skipped" | "failed";

/**
 * 一批（组）检视完成后的上报材料（ADR-0117）：组内实际送检文件 + 已合并
 * findings。CLI 用它组装 `fullRepoReportReviewResult`；repo-spike 不认识 MCP。
 */
export interface RepoReviewedBatch {
  readonly index: number;
  readonly key: string;
  /** 该组实际送检的文件（仓库相对 POSIX 路径；不含组内跳过） */
  readonly files: readonly string[];
  readonly findings: readonly Finding[];
  /** 本组检视的 runId（submit 的任务级 runId 取第一组；ADR-0152） */
  readonly runId?: string;
  /** 本组胜出尝试序号（submit 的 `attempt`；ADR-0152） */
  readonly attempt?: number;
  /**
   * genericReview 抑制命中项的内容键（presentation 层已去掉）：任务级 eval
   * 与 PR 同口径时据此排除（ADR-0152）。
   */
  readonly suppressedMergeKeys?: readonly string[];
  /** Skill 来源表（ADR-0133 / ADR-0144）：内容键 → 归属 */
  readonly skillByMergeKey?: ReadonlyMap<string, SkillAttribution>;
}

export interface RepoSpikeGroupOutcome {
  readonly index: number;
  readonly key: string;
  readonly files: readonly string[];
  readonly diffChars: number;
  readonly status: RepoSpikeGroupStatus;
  readonly findingsCount: number;
  /** 内部合并用；写结果文件时会剥掉，避免 groups[] 重复存整份 findings */
  readonly findings?: readonly Finding[];
  /**
   * 呈现层 findings（genericReview 抑制命中项已去掉）：MCP 上报用；
   * `reviews_all` 仍是全量 `findings`。内部用，写结果文件时同样剥掉。
   */
  readonly presentationFindings?: readonly Finding[];
  /** Skill 来源表（ADR-0133 / ADR-0144）：内容键 → 归属；内部用，写结果文件时剥掉 */
  readonly skillByMergeKey?: ReadonlyMap<string, SkillAttribution>;
  readonly runId?: string;
  /** 1-based 尝试序号（目录 `attempt-<NN>` 的 NN；未执行组缺省 0） */
  readonly attempt?: number;
  readonly usage?: LlmUsage;
  /** 组账本摘要（含 Agent / 一次性 / 覆盖补漏 / 失败 attempt） */
  readonly usageLedger?: UsageLedgerSummary;
  readonly coverage?: CoverageLedger;
  readonly recordPath?: string;
  readonly auditPath?: string;
  readonly transcriptPath?: string;
  /** 组主会话轮数（任务级 groups[] / 聚合审计用） */
  readonly rounds?: number;
  /** 组工具调用数（任务级 groups[] / 聚合审计用） */
  readonly toolCalls?: number;
  readonly error?: string;
  /** 结构化失败原因（ADR-0149）：当前只有硬时限 `timeout`；普通错误仍看 error */
  readonly failureReason?: "timeout";
  readonly skipReason?: string;
}

export interface RepoSpikeResult {
  readonly schemaVersion: 1;
  readonly mode: "repo";
  readonly generatedAt: string;
  readonly repoPath: string;
  readonly outDir: string;
  readonly groupBy: RepoSpikeGroupBy;
  readonly files: {
    readonly discovered: number;
    readonly selected: number;
    readonly skipped: number;
  };
  readonly groups: readonly RepoSpikeGroupOutcome[];
  readonly findings: readonly Finding[];
  readonly usage: LlmUsage;
  /** 全仓账本摘要：按 source / model 聚合（含失败组与一次性调用） */
  readonly usageLedger?: UsageLedgerSummary;
  /** 文件级三态覆盖账本（repo 模式专用；不写 MR 的 hunk 账本） */
  readonly coverage: RepoCoverage;
  readonly skippedFiles: readonly SkippedFile[];
  readonly errors: readonly string[];
}

/** 文件级覆盖状态：已检视且有 finding / 已检视无 finding / 未触达 */
export type RepoCoverageState = "candidate" | "no-issue" | "not-reached";

/** 未触达的稳定原因（枚举阶段 / 分组 / 执行 / 预算） */
export type RepoCoverageReason =
  | "failed-group"
  | "group-too-large"
  | "too-large"
  | "binary"
  | "unsupported-extension"
  | "excluded-path"
  | "not-a-regular-file"
  | "empty"
  | "read-failed"
  | "no-reviewable-files"
  | "budget-exhausted"
  | "over-max-files"
  | "unknown";

export interface RepoCoverageFile {
  /** 仓库相对 POSIX 路径 */
  readonly path: string;
  readonly state: RepoCoverageState;
  /** 仅 `not-reached` 在场 */
  readonly reason?: RepoCoverageReason;
  /** 仅 `candidate` 在场；组内 finding id，保持组内顺序 */
  readonly findingIds?: readonly string[];
}

export interface RepoCoverageSummary {
  readonly selected: number;
  readonly candidate: number;
  readonly noIssue: number;
  readonly notReached: number;
}

export interface RepoCoverage {
  readonly summary: RepoCoverageSummary;
  /** 按枚举顺序（路径字典序）排列；每个 selected 文件恰好一条 */
  readonly files: readonly RepoCoverageFile[];
}

export interface RepoSpikePlan {
  readonly schemaVersion: 1;
  readonly mode: "repo-review-plan";
  readonly generatedAt: string;
  readonly repoPath: string;
  readonly outDir: string;
  readonly groupBy: RepoSpikeGroupBy;
  readonly files: {
    readonly discovered: number;
    readonly selected: number;
    readonly skipped: number;
  };
  readonly groups: readonly {
    readonly index: number;
    readonly key: string;
    readonly files: readonly string[];
    readonly diffChars: number;
    /** 单文件超过 maxGroupChars、按大文件例外单独成组 */
    readonly soloLarge?: boolean;
  }[];
  readonly skippedFiles: readonly SkippedFile[];
}
