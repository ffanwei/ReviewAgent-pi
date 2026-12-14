import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import type { LlmUsage } from "../contracts/llm.js";
import type { Finding } from "../contracts/finding.js";
import { ZERO_USAGE } from "../provider/usage-map.js";
import type { UsageLedgerSummary } from "../observability/usage-ledger.js";
import type { ToolBudgetLimits } from "../shared/config-limits.js";
import { groupRunDir, groupSlug } from "./output.js";
import type {
  RepoSpikeGroupOutcome,
  SyntheticGroup,
} from "./types.js";

export type RepoJobGroupStatus = "pending" | "running" | "done" | "failed" | "skipped";

/** 组的一次尝试留痕（Phase 4 的 resume / 统计入口；ADR-0152） */
export interface RepoJobAttemptRun {
  /** 1-based 尝试序号（目录 `attempt-<NN>` 的 NN） */
  readonly attempt: number;
  readonly runId?: string;
  readonly status: "done" | "failed" | "skipped";
  readonly error?: string;
  readonly skipReason?: string;
}

export interface RepoJobGroup {
  readonly index: number;
  readonly key: string;
  readonly files: readonly string[];
  readonly diffChars: number;
  status: RepoJobGroupStatus;
  attempts: number;
  /** 当前（最后一次）尝试序号：resume 读 `attempt-<NN>` 用 */
  currentAttempt?: number;
  /** 历次尝试（失败尝试也保留） */
  attemptRuns?: readonly RepoJobAttemptRun[];
  startedAt?: string | undefined;
  finishedAt?: string | undefined;
  runId?: string | undefined;
  findingsCount?: number | undefined;
  usage?: LlmUsage | undefined;
  /** 组账本摘要（resume 时恢复；含一次性调用与失败 attempt） */
  usageLedger?: UsageLedgerSummary | undefined;
  error?: string | undefined;
  /** 结构化失败原因（ADR-0149）：当前只有硬时限 `timeout`；普通错误仍看 error */
  failureReason?: "timeout" | undefined;
  skipReason?: string | undefined;
}

export interface RepoJobManifest {
  /** 产物布局版本（ADR-0152）：新任务恒写 2；旧 job.json 无此键 */
  readonly layoutVersion?: 2;
  readonly schemaVersion: 1;
  readonly mode: "repo-review-job";
  readonly jobId: string;
  readonly createdAt: string;
  updatedAt: string;
  status: "running" | "completed" | "partial" | "failed";
  readonly repoPath: string;
  readonly outDir: string;
  readonly snapshotHash: string;
  readonly configHash: string;
  readonly planHash: string;
  readonly modelId?: string;
  readonly maxTotalTokens: number;
  spentTokens: number;
  readonly groups: RepoJobGroup[];
}

export interface ExpectedJobHashes {
  readonly snapshotHash: string;
  readonly configHash: string;
  readonly planHash: string;
}

export function jobPath(outDir: string): string {
  return path.join(outDir, "job.json");
}

/** 内容级快照指纹：覆盖所有实际送入模型的文件内容（按路径 + 内容）。 */
export function fingerprintGroups(groups: readonly SyntheticGroup[]): string {
  const hash = createHash("sha256");
  for (const group of groups) {
    for (const file of group.snapshot) {
      hash.update(file.path);
      hash.update("\u0000");
      hash.update(file.content);
      hash.update("\u0000");
    }
  }
  return `sha256:${hash.digest("hex")}`;
}

/** 计划指纹：分组键、文件集、字符量；不覆盖文件内容（由 snapshotHash 覆盖）。 */
export function fingerprintPlan(groups: readonly SyntheticGroup[]): string {
  return hashJson(
    groups.map((group) => ({
      index: group.group.index,
      key: group.group.key,
      files: group.files,
      diffChars: group.chars,
    })),
  );
}

export function fingerprintConfig(input: {
  readonly modelId?: string;
  readonly baseUrl?: string;
  readonly maxRounds: number;
  readonly includeTests: boolean;
  readonly groupBy: string;
  /** 工具预算（唯一入口）；内容整体进 hash，配置改动时 resume 会要求放行 */
  readonly toolBudget?: ToolBudgetLimits;
  readonly ruleSkillsHash: string;
  readonly strictRuleSkill: boolean;
}): string {
  return hashJson({
    modelId: input.modelId ?? null,
    baseUrl: input.baseUrl ?? null,
    maxRounds: input.maxRounds,
    includeTests: input.includeTests,
    groupBy: input.groupBy,
    toolBudget: input.toolBudget ?? null,
    ruleSkillsHash: input.ruleSkillsHash,
    strictRuleSkill: input.strictRuleSkill,
  });
}

/** 规则/流程 Skill 内容指纹：zip 读字节；目录递归读相对路径 + 内容。 */
export async function fingerprintRuleSkills(
  zips: readonly string[] | undefined,
  dirs: readonly string[] | undefined,
  flowDirs?: readonly string[],
): Promise<string> {
  const hash = createHash("sha256");
  for (const dir of flowDirs ?? []) {
    hash.update(`flow-dir:${dir}\u0000`);
    await hashDirectory(hash, dir, dir);
    hash.update("\u0000");
  }
  for (const zip of zips ?? []) {
    hash.update(`zip:${zip}\u0000`);
    try {
      hash.update(await readFile(zip));
    } catch {
      hash.update("read-failed");
    }
    hash.update("\u0000");
  }
  for (const dir of dirs ?? []) {
    hash.update(`dir:${dir}\u0000`);
    await hashDirectory(hash, dir, dir);
    hash.update("\u0000");
  }
  return `sha256:${hash.digest("hex")}`;
}

async function hashDirectory(
  hash: ReturnType<typeof createHash>,
  root: string,
  current: string,
): Promise<void> {
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const full = path.join(current, entry.name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (entry.isDirectory()) {
      hash.update(`d:${rel}\u0000`);
      await hashDirectory(hash, root, full);
    } else if (entry.isFile()) {
      hash.update(`f:${rel}\u0000`);
      try {
        hash.update(await readFile(full));
      } catch {
        hash.update("read-failed");
      }
      hash.update("\u0000");
    }
  }
}

export function createJob(input: {
  readonly outDir: string;
  readonly repoPath: string;
  readonly now: Date;
  readonly modelId?: string;
  readonly maxTotalTokens: number;
  readonly hashes: ExpectedJobHashes;
  readonly groups: readonly SyntheticGroup[];
}): RepoJobManifest {
  const jobId = `repo-review-${input.now.toISOString().replaceAll(/[:.]/g, "-")}`;
  return {
    layoutVersion: 2,
    schemaVersion: 1,
    mode: "repo-review-job",
    jobId,
    createdAt: input.now.toISOString(),
    updatedAt: input.now.toISOString(),
    status: "running",
    repoPath: input.repoPath,
    outDir: input.outDir,
    snapshotHash: input.hashes.snapshotHash,
    configHash: input.hashes.configHash,
    planHash: input.hashes.planHash,
    ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
    maxTotalTokens: input.maxTotalTokens,
    spentTokens: 0,
    groups: input.groups.map((group) => ({
      index: group.group.index,
      key: group.group.key,
      files: group.files,
      diffChars: group.chars,
      status: "pending",
      attempts: 0,
    })),
  };
}

export async function loadJob(outDir: string): Promise<RepoJobManifest | undefined> {
  try {
    const raw = await readFile(jobPath(outDir), "utf8");
    return JSON.parse(raw) as RepoJobManifest;
  } catch {
    return undefined;
  }
}

export interface ValidateJobOptions {
  /**
   * `--allow-config-change`（ADR-0135）：configHash 不一致时放行——已完成组
   * 保留旧结果，剩余组按本次配置跑；快照与分组计划仍必须一致。
   */
  readonly allowConfigChange?: boolean;
}

export interface JobValidationResult {
  /** true = 记录里的 configHash 与本次配置不同，且已按 allowConfigChange 放行 */
  readonly configChanged: boolean;
}

export function validateJob(
  job: RepoJobManifest,
  expected: ExpectedJobHashes,
  options: ValidateJobOptions = {},
): JobValidationResult {
  const mismatches: string[] = [];
  if (job.snapshotHash !== expected.snapshotHash) {
    mismatches.push("snapshot");
  }
  if (job.planHash !== expected.planHash) {
    mismatches.push("plan/grouping");
  }
  const configChanged = job.configHash !== expected.configHash;
  if (configChanged && options.allowConfigChange !== true) {
    mismatches.push("config/model/rule skills");
  }
  if (mismatches.length > 0) {
    throw new Error(
      `repo-review: cannot resume: ${mismatches.join(", ")} changed since the job was recorded; start a new --out directory or remove ${jobPath(job.outDir)}`,
    );
  }
  return { configChanged };
}

/** 原子写 job.json：临时文件 + rename；Windows 上 rename 覆盖失败时先删再 rename。 */
export async function writeJob(job: RepoJobManifest): Promise<void> {
  const target = jobPath(job.outDir);
  const dir = path.dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.job.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, `${JSON.stringify(job, null, 2)}\n`, "utf8");
  try {
    await rename(tmp, target);
  } catch {
    await rm(target, { force: true });
    await rename(tmp, target);
  }
}

/** 从已完成的 run.json 重建组结果（resume 用）；缺失或损坏返回 undefined。 */
export async function readDoneGroup(
  outDir: string,
  group: RepoJobGroup,
): Promise<RepoSpikeGroupOutcome | undefined> {
  const slug = groupSlug(group.index, group.key);
  const attempt = group.currentAttempt ?? group.attempts ?? 1;
  // 新布局优先；旧任务目录（`runs/<slug>/runs/`）只读兼容一个 minor。
  const candidates = [
    groupRunDir(outDir, slug, attempt),
    path.join(outDir, "runs", slug, "runs"),
  ];
  for (const runDir of candidates) {
    const outcome = await readDoneGroupAt(runDir, group);
    if (outcome !== undefined) {
      return outcome;
    }
  }
  return undefined;
}

async function readDoneGroupAt(
  runDir: string,
  group: RepoJobGroup,
): Promise<RepoSpikeGroupOutcome | undefined> {
  const recordPath = path.join(runDir, "run.json");
  try {
    const record = JSON.parse(await readFile(recordPath, "utf8")) as {
      baseline?: {
        findings?: Finding[];
        usage?: LlmUsage;
        rounds?: number;
        toolCalls?: number;
        auditPath?: string;
        transcriptPath?: string;
      };
    };
    const findings = record.baseline?.findings;
    if (!Array.isArray(findings)) {
      return undefined;
    }
    return {
      index: group.index,
      key: group.key,
      files: group.files,
      diffChars: group.diffChars,
      status: "reviewed",
      findingsCount: findings.length,
      findings,
      attempt: group.currentAttempt ?? group.attempts ?? 1,
      usage: record.baseline?.usage ?? ZERO_USAGE,
      ...(record.baseline?.rounds !== undefined ? { rounds: record.baseline.rounds } : {}),
      ...(record.baseline?.toolCalls !== undefined
        ? { toolCalls: record.baseline.toolCalls }
        : {}),
      ...(group.usageLedger !== undefined ? { usageLedger: group.usageLedger } : {}),
      ...(record.baseline?.auditPath !== undefined ? { auditPath: record.baseline.auditPath } : {}),
      ...(record.baseline?.transcriptPath !== undefined
        ? { transcriptPath: record.baseline.transcriptPath }
        : {}),
      recordPath,
    };
  } catch {
    return undefined;
  }
}

export function usageTotal(usage: LlmUsage | undefined): number {
  if (usage === undefined) {
    return 0;
  }
  return usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0);
}

/** 429 / 5xx / 超时 / 网络类错误可重试；4xx / 配置 / 鉴权不重试。 */
export function isTransientError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/401|403|400|404|invalid|unauthorized|forbidden|api key|config|context length|too many tokens|maximum context/i.test(message)) {
    return false;
  }
  // 空错误信息（provider 只给了 stopReason=error）按临时失败处理：宁可重试一次，
  // 也不要把一次未知的网络/网关抖动直接记成组失败。
  if (message.trim() === "") {
    return true;
  }
  return /429|5\d\d|timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE|ENOTFOUND|connection|fetch failed|socket|network|overloaded|rate limit|premature close|empty response|检视回合失败/i.test(
    message,
  );
}

function hashJson(value: unknown): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

/** 文件是否存在且非空（测试与 resume 自检用）。 */
export async function isNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}
