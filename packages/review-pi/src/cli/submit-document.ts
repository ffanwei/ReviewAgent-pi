import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Finding } from "../contracts/finding.js";
import { findingMergeKey } from "../run/findings-merge.js";
import { removeStaleReviewsTipsZh } from "./reviews-tips-zh.js";
import type {
  ReviewTipLike,
  ReviewTipsDocumentLike,
} from "./presentation-projection.js";

/**
 * 任务级意见文件（ADR-0152）：
 *
 * - `reviews_submit.json`：实际逐文件上报集（= 平台真正收到的集合）。
 *   从实际逐文件上报循环采集，MCP 关闭时仍写（`transport: none`，
 *   `ok=false` / `reason="mcp-disabled"`）；`excluded[]` 解释未进入该集合的
 *   意见（置信度 / 严重级 / 片外 / 源码行不可读）。
 * - `reviews_eval.json`：测评视图 = **本地过滤口径**（genericReview +
 *   置信度 + 严重级），`code` 不可读仍保留（`code: ""`）；由调用方的
 *   `assembleUnifiedTips` 产出，**不是** submit 的投影。
 *
 * Phase 6（ADR-0152）：旧名 `reviews_tips_zh.json` 停写；写新文件时顺手清掉
 * 同目录的上一次旧名副本，避免读者误以为是本次产物。
 *
 * 纪律：submit 与 eval 的 tip 都用 `tip-projection.ts` 的 12 键投影，
 * 不允许各自再写一遍字段映射。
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
 * 把 submit tips 的片 / 组内 id 重映射成任务级合并后的 id。
 *
 * 上报循环发生在合并之前（MR 片、Repo 组），tip 上的 `id` 是片 / 组内编号；
 * 任务级 `reviews_all.json` 用的是合并重编号后的 `F001…`。用 tip 自带的
 * `mergeKey`（内容键）与合并 findings join，让 submit 能与 `reviews_all`
 * 对齐。`mergeKey` 只留 submit，不进 eval。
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

/**
 * 落盘任务级两份意见文件：`reviews_submit.json`（实际投递）+
 * `reviews_eval.json`（本地过滤口径）。旧名 `reviews_tips_zh.json` 停写，
 * 并清掉同目录的历史副本。**失败抛错**——产物即契约。
 */
export async function writeOpinionFiles(
  dir: string,
  submit: SubmitDocument,
  evalDocument: ReviewTipsDocumentLike,
): Promise<{
  readonly submitPath: string;
  readonly evalPath: string;
}> {
  const resolved = path.resolve(dir);
  await mkdir(resolved, { recursive: true });
  const submitPath = path.join(resolved, REVIEWS_SUBMIT_FILENAME);
  const evalPath = path.join(resolved, REVIEWS_EVAL_FILENAME);
  try {
    await writeFile(submitPath, `${JSON.stringify(submit, null, 2)}\n`, "utf8");
    await writeFile(evalPath, `${JSON.stringify(evalDocument, null, 2)}\n`, "utf8");
    // Phase 6：旧名副本退场；发现上一轮的 alias 就清掉（清理失败不阻断产物）。
    await removeStaleReviewsTipsZh(resolved).catch(() => undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to persist opinion files in ${resolved}: ${message}`, {
      cause: error,
    });
  }
  return { submitPath, evalPath };
}

/** 只写测评视图（`<dir>/reviews_eval.json`）；失败抛错——产物即契约。 */
export async function writeReviewsEval(
  dir: string,
  evalDocument: ReviewTipsDocumentLike,
): Promise<string> {
  const resolved = path.resolve(dir);
  const evalPath = path.join(resolved, REVIEWS_EVAL_FILENAME);
  try {
    await mkdir(resolved, { recursive: true });
    await writeFile(evalPath, `${JSON.stringify(evalDocument, null, 2)}\n`, "utf8");
    return evalPath;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to persist evaluation view ${evalPath}: ${message}`, {
      cause: error,
    });
  }
}
