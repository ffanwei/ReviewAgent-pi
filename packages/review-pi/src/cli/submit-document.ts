import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Finding } from "../contracts/finding.js";
import { findingMergeKey } from "../run/findings-merge.js";
import { writeReviewsTipsZh } from "./reviews-tips-zh.js";
import type {
  ReviewTipLike,
  ReviewTipsDocumentLike,
} from "./presentation-projection.js";

/**
 * 任务级意见文件（ADR-0152）：
 *
 * - `reviews_submit.json`：过滤后、逐文件上报集（= 平台本应收到的集合）。
 *   从实际逐文件上报循环采集，MCP 关闭时仍写（`transport: none`，
 *   `ok=false` / `reason="mcp-disabled"`）。
 * - `reviews_eval.json`：测评视图，`reviews_submit.json` 的**纯投影**（只保留
 *   有 tips 的文件，每条 tip 只取 12 键 + 可选 skill 归属）。
 * - `reviews_tips_zh.json`：旧名，一个 minor 内与 eval 同内容双写。
 *
 * 纪律：submit 的 `reviewTips` 与 eval 的 tip 逐字段同形（同一个
 * `tip-projection.ts` 产出），不允许两条投影各写一遍。
 */

export const REVIEWS_SUBMIT_FILENAME = "reviews_submit.json";
export const REVIEWS_EVAL_FILENAME = "reviews_eval.json";

/** tip 的来源单元（MR 片 / Repo 组） */
export interface SubmitSource {
  /** MR 分片号（单遍省略） */
  readonly shard?: number;
  /** Repo 组目录 slug（`gNNN-<slug>`） */
  readonly group?: string;
  /** Repo 重试序号（`attempt-<NN>`；未知时省略） */
  readonly attempt?: number;
}

/** 逐文件上报条目：`filePath` + `reviewTips` 是旧 tips 文件组的超集 */
export interface SubmitFileEntry extends SubmitSource {
  readonly filePath: string;
  readonly reviewTips: readonly ReviewTipLike[];
  /** 实际投递结果（MCP 关闭恒 false） */
  readonly ok: boolean;
  readonly reason: string | null;
}

/** 未进入上报集的一条意见（差集可解释性；可选） */
export interface SubmitExcludedEntry {
  readonly findingId: string;
  readonly filePath?: string;
  readonly lineNum?: number;
  /** `below-confidence` / `below-severity` / `out-of-shard` / `out-of-group` */
  readonly reason: string;
}

export interface SubmitFilters {
  readonly confidenceMin: number;
  readonly severityMin: string;
  readonly genericReview: boolean;
}

export type SubmitTransport =
  | { readonly kind: "mcp"; readonly enabled: true }
  | { readonly kind: "none" };

export interface SubmitDocument {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly mode: "mr" | "repo";
  readonly taskId: string;
  readonly runId: string;
  readonly reviewsAllPath: string;
  readonly transport: SubmitTransport;
  readonly filters: SubmitFilters;
  readonly files: readonly SubmitFileEntry[];
  readonly summary: {
    readonly files: number;
    readonly tips: number;
    readonly filesFailed: number;
  };
  readonly excluded: readonly SubmitExcludedEntry[];
}

export interface SubmitBuildInput {
  readonly runId: string;
  readonly generatedAt: Date;
  /** 缺省 `reviews_all.json`（与 submit 同目录） */
  readonly reviewsAllPath?: string;
}

export interface SubmitCollectorOptions {
  readonly mode: "mr" | "repo";
  readonly taskId: string;
  /** MCP 是否在本任务可用（关闭时仍采集，只是 `ok=false`） */
  readonly transport: SubmitTransport;
  readonly filters: SubmitFilters;
}

/**
 * 逐文件上报集的**唯一采集器**：MR `reportShardFindings` 与 Repo
 * `reportFullRepoBatch` 共用。只记账、不做 I/O。
 */
export class SubmitCollector {
  private readonly files: SubmitFileEntry[] = [];
  private readonly excluded: SubmitExcludedEntry[] = [];

  constructor(private readonly options: SubmitCollectorOptions) {}

  recordFile(entry: SubmitFileEntry): void {
    this.files.push(entry);
  }

  recordExcluded(entry: SubmitExcludedEntry): void {
    this.excluded.push(entry);
  }

  build(input: SubmitBuildInput): SubmitDocument {
    const tips = this.files.reduce((total, file) => total + file.reviewTips.length, 0);
    return {
      schemaVersion: 1,
      generatedAt: input.generatedAt.toISOString(),
      mode: this.options.mode,
      taskId: this.options.taskId,
      runId: input.runId,
      reviewsAllPath: input.reviewsAllPath ?? "reviews_all.json",
      transport: this.options.transport,
      filters: this.options.filters,
      files: this.files,
      summary: {
        files: this.files.length,
        tips,
        filesFailed: this.files.filter((file) => !file.ok).length,
      },
      excluded: this.excluded,
    };
  }
}

/**
 * submit → eval 投影（ADR-0152 口径 A：测评 = 实际提交集）：
 * 只保留有 tips 的文件；每条 tip 只取 12 键 + 可选 skill 归属，
 * submit-only 字段（`shard` / `group` / `attempt` / `ok` / `reason` /
 * `mergeKey`）不进入测评视图。
 */
export function projectEvalDocument(
  submit: SubmitDocument,
): ReviewTipsDocumentLike {
  return submit.files
    .filter((file) => file.reviewTips.length > 0)
    .map((file) => ({
      filePath: file.filePath,
      reviewTips: file.reviewTips.map(projectEvalTip),
    }));
}

/**
 * 把 submit tips 的片 / 组内 id 重映射成任务级合并后的 id。
 *
 * 上报循环发生在合并之前（MR 片、Repo 组），tip 上的 `id` 是片 / 组内编号；
 * 任务级 `reviews_all.json` 用的是合并重编号后的 `F001…`。用 tip 自带的
 * `mergeKey`（内容键）与合并 findings join，让 submit / eval 能与
 * `reviews_all` 对齐。`mergeKey` 不进入 eval 投影。
 */
export function remapSubmitFindingIds(
  submit: SubmitDocument,
  mergedFindings: readonly Finding[],
): SubmitDocument {
  const idByMergeKey = new Map<string, string>();
  for (const finding of mergedFindings) {
    const key = findingMergeKey(finding);
    if (!idByMergeKey.has(key)) {
      idByMergeKey.set(key, finding.id);
    }
  }
  return {
    ...submit,
    files: submit.files.map((file) => ({
      ...file,
      reviewTips: file.reviewTips.map((tip) => {
        if (tip.mergeKey === undefined) {
          return tip;
        }
        const mergedId = idByMergeKey.get(tip.mergeKey);
        return mergedId !== undefined && mergedId !== tip.id
          ? { ...tip, id: mergedId }
          : tip;
      }),
    })),
  };
}

function projectEvalTip(tip: ReviewTipLike): ReviewTipLike {
  return {
    ...(tip.id !== undefined ? { id: tip.id } : {}),
    code: tip.code,
    review: tip.review,
    suggestion: tip.suggestion,
    category: tip.category,
    subcategory: tip.subcategory,
    severity: tip.severity,
    ...(tip.level !== undefined ? { level: tip.level } : {}),
    ruleId: tip.ruleId,
    lineNum: tip.lineNum,
    source: tip.source,
    confidence: tip.confidence,
    ...(tip.skillName !== undefined ? { skillName: tip.skillName } : {}),
    ...(tip.ruleSkillName !== undefined ? { ruleSkillName: tip.ruleSkillName } : {}),
  };
}

/**
 * 落盘任务级三份意见文件：`reviews_submit.json` + `reviews_eval.json` +
 * `reviews_tips_zh.json`（旧名，同 eval 内容）。**失败抛错**——产物即契约。
 */
export async function writeOpinionFiles(
  dir: string,
  submit: SubmitDocument,
  evalDocument: ReviewTipsDocumentLike,
): Promise<{
  readonly submitPath: string;
  readonly evalPath: string;
  readonly tipsAliasPath: string;
}> {
  const resolved = path.resolve(dir);
  await mkdir(resolved, { recursive: true });
  const submitPath = path.join(resolved, REVIEWS_SUBMIT_FILENAME);
  const evalPath = path.join(resolved, REVIEWS_EVAL_FILENAME);
  try {
    await writeFile(submitPath, `${JSON.stringify(submit, null, 2)}\n`, "utf8");
    await writeFile(evalPath, `${JSON.stringify(evalDocument, null, 2)}\n`, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to persist opinion files in ${resolved}: ${message}`, {
      cause: error,
    });
  }
  const tipsAliasPath = await writeReviewsTipsZh(resolved, evalDocument);
  return { submitPath, evalPath, tipsAliasPath };
}
