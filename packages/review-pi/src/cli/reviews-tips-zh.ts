import { rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { ReviewTipsDocumentLike } from "./presentation-projection.js";

/**
 * 分组式检视意见的中文落盘辅助（ADR-0017 / ADR-0152）。
 *
 * Phase 6（ADR-0152）：`reviews_tips_zh.json` 停写，任务级测评视图改名为
 * `reviews_eval.json`（由 `submit-document.ts` 写）。本模块保留：
 * - 旧名常量的**清理**入口（上一轮遗留副本退场）；
 * - 执行目录副本 `review-result.json` 的写 / 清编排。
 *
 * 生命周期（与其它产物同口径）：
 * - 写 `review-result.json` **永不抛错**：cwd 属用户目录，可能只读、可能本身
 *   是 git 仓库根；失败只进 stderr 警告，检视本身照常成功（exit 0）。
 * - 本次不产时把陈旧副本（含旧版本写过的原名副本）一并清除。
 */

/** 分组意见导出的文件名（与 `reviews_en.json` 同目录：`<out>/runs/`） */
export const REVIEWS_TIPS_ZH_FILENAME = "reviews_tips_zh.json";

/** 执行目录副本的下游约定名（内容与上面那份逐字节相同） */
export const REVIEW_RESULT_FILENAME = "review-result.json";

/** 执行目录副本的文件名（ADR-0027：只写这一个；原名副本只留在 run 目录里） */
export const EXEC_DIR_TIPS_FILENAMES = [REVIEW_RESULT_FILENAME] as const;

/**
 * 清理时要一并带走的文件名：含旧版本在 cwd 写过的 `reviews_tips_zh.json`
 * （本次不产 tips 时它同样必须消失，否则读者分不清是不是本次的）。
 */
const EXEC_DIR_STALE_FILENAMES = [REVIEWS_TIPS_ZH_FILENAME, REVIEW_RESULT_FILENAME] as const;

/** 执行目录副本的写/清结果（失败不抛，收敛成可打印的问题清单） */
export interface ExecDirTipsOutcome {
  /** 已写出/已删除的绝对路径 */
  readonly touched: readonly string[];
  /** 失败项（`<path>: <reason>`；调用方决定是否打到 stderr） */
  readonly problems: readonly string[];
}

/**
 * 删除同目录旧名 `reviews_tips_zh.json`（Phase 6：新运行不再产出，只做退场
 * 清理；本次 run 的产物目录内不得残留上一轮副本）。返回被删路径；
 * 不存在则 `undefined`；其余删除失败抛错。
 */
export async function removeStaleReviewsTipsZh(dir: string): Promise<string | undefined> {
  const resolved = path.resolve(dir);
  const filePath = path.join(resolved, REVIEWS_TIPS_ZH_FILENAME);
  try {
    await rm(filePath);
    return filePath;
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to remove stale grouped review export ${filePath}: ${message}`, {
      cause: error,
    });
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

/**
 * 把分组意见另存到**执行目录**（进程 cwd，ADR-0017 决策 14 / ADR-0027）：
 * 只写下游约定名 `review-result.json`，内容与 run 产物目录里的
 * `<task>/runs/reviews_eval.json` 逐字节相同（2 空格缩进 + 尾换行）。
 * 同时对 cwd 里旧版本写过的 `reviews_tips_zh.json` 做 best-effort 清除。
 *
 * 只留一个名字：cwd 不是产物目录，两个同内容文件只会让人猜哪个是权威——
 * 权威永远是任务级 `<task>/runs/reviews_eval.json`。
 *
 * **永不抛错**：cwd 属用户目录，可能只读、可能落在系统目录；失败项收敛进
 * `problems` 由调用方打 stderr，检视本身照常成功（exit 0）。不 `mkdir`——
 * cwd 必然存在，凭空造目录反而越权。
 */
export async function writeExecDirTipsCopies(
  document: ReviewTipsDocumentLike,
  execDir: string,
): Promise<ExecDirTipsOutcome> {
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const touched: string[] = [];
  const problems: string[] = [];
  for (const name of EXEC_DIR_TIPS_FILENAMES) {
    const filePath = path.resolve(execDir, name);
    try {
      await writeFile(filePath, text, "utf8");
      touched.push(filePath);
    } catch (error) {
      problems.push(`${filePath}: ${errorMessageOf(error)}`);
    }
  }
  // Phase 6：cwd 里上一轮写过的旧名副本一并退场（best effort，失败进 problems）。
  for (const name of EXEC_DIR_STALE_FILENAMES) {
    if ((EXEC_DIR_TIPS_FILENAMES as readonly string[]).includes(name)) {
      continue;
    }
    const filePath = path.resolve(execDir, name);
    try {
      await rm(filePath);
      touched.push(filePath);
    } catch (error) {
      if (!isNotFound(error)) {
        problems.push(`${filePath}: ${errorMessageOf(error)}`);
      }
    }
  }
  return { touched, problems };
}

/**
 * 删除执行目录里的陈旧副本（本次不产 tips 时使「有就是本次的」成立）。
 * 与写入同档：**永不抛错**，删除失败进 `problems`；不存在不算问题、不入
 * `touched`（零噪声）。除本次写入名外，也带走旧版本写过的原名副本。
 */
export async function removeExecDirTipsCopies(execDir: string): Promise<ExecDirTipsOutcome> {
  const touched: string[] = [];
  const problems: string[] = [];
  for (const name of EXEC_DIR_STALE_FILENAMES) {
    const filePath = path.resolve(execDir, name);
    try {
      await rm(filePath);
      touched.push(filePath);
    } catch (error) {
      if (!isNotFound(error)) {
        problems.push(`${filePath}: ${errorMessageOf(error)}`);
      }
    }
  }
  return { touched, problems };
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
