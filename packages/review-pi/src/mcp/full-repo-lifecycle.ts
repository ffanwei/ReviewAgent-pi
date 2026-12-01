import type { TaskCallResult } from "../contracts/mcp-task.js";
import type {
  FullRepoCurrentTipsArgs,
  InvalidatedTip,
  MrReviewResultArgs,
  TaskIdArgs,
} from "./task-tools.js";
import type { SettledTaskResult } from "./task-lifecycle.js";

/**
 * 全仓检视业务 tool 的生命周期 facade（ADR-0117）。
 *
 * 顺序（服务端契约）：
 *
 * ```text
 * fullRepoStartTask
 *   → fullRepoReportReviewResult（每批完成后按文件，多次）
 *   → fullRepoFilerCurrentTips（每批新增失效条目，可多次；收尾补发未上报项）
 *   → fullRepoEndTask
 * ```
 *
 * 与 PR 的 `createTaskLifecycle` 分开：repo 没有 `saveReviewSummary`，收尾换成
 * 历史意见失效清单。失败语义与 PR 一致：只回 `{ok:false}`、绝不抛错；`finish()`
 * 幂等，只在 `start` 成功发出过时才发 `endTask`。
 *
 * 沉降沿用 ADR-0053 的临时措施：第一次 currentTips 前、
 * currentTips → endTask 前各一次；按批次连续上报时不重复等待。
 */

/** facade 只依赖 reporter 的全仓四个业务方法（结构子集） */
export interface FullRepoTasksTransport {
  startTask(args: TaskIdArgs): Promise<TaskCallResult>;
  endTask(args: TaskIdArgs): Promise<TaskCallResult>;
  reportFileResult(args: MrReviewResultArgs): Promise<TaskCallResult>;
  reportCurrentTips(args: FullRepoCurrentTipsArgs): Promise<TaskCallResult>;
}

export interface FullRepoLifecycle {
  /** `fullRepoStartTask` 是否成功发出；`finish()` 只在 true 时补 `endTask` */
  readonly started: boolean;
  start(): Promise<TaskCallResult>;
  reportFile(args: Omit<MrReviewResultArgs, "taskId">): Promise<TaskCallResult>;
  /**
   * 发历史意见失效清单（R-21）。允许按批次多次调用，每次携带该次要上报的
   * 清单（服务端按 tipsId 累积）；第一次调用承担「最后一批上报 → currentTips」
   * 的沉降，后续调用直接发。未显式调用过时 `finish()` 用 `setInvalidatedTips`
   * 的清单补发一次（缺省空数组——v1 行为）。
   */
  reportCurrentTips(args?: { readonly invalidatedTips: readonly InvalidatedTip[] }): Promise<TaskCallResult>;
  /** 预登记失效清单（`finish()` 补发时使用）；必须在 currentTips 之前调用 */
  setInvalidatedTips(invalidatedTips: readonly InvalidatedTip[]): void;
  /** 确保 currentTips 已发 → 第二段沉降 → `endTask`；幂等 */
  finish(): Promise<SettledTaskResult>;
}

export interface CreateFullRepoLifecycleOptions {
  readonly tasks: FullRepoTasksTransport;
  readonly taskId: string;
  readonly settleMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** stderr 行（含换行）；沉降行在等待前打出 */
  readonly log: (line: string) => void;
}

/** v1 兼容：未预登记失效清单时发空数组（字段形状仍按服务端 schema） */
const NO_INVALIDATED_TIPS: readonly InvalidatedTip[] = [];

export function createFullRepoLifecycle(
  options: CreateFullRepoLifecycleOptions,
): FullRepoLifecycle {
  const { tasks, taskId, settleMs, now, sleep, log } = options;
  let started = false;
  /** 是否已经发过至少一次 currentTips（后续批次调用不再付第一次沉降） */
  let currentTipsSent = false;
  let finished: SettledTaskResult | undefined;
  let invalidatedTips: readonly InvalidatedTip[] = NO_INVALIDATED_TIPS;

  const settle = async (boundary: string): Promise<number> => {
    if (settleMs <= 0) {
      return 0;
    }
    log(`review-pi: MCP 固定等待 ${String(settleMs)}ms（${boundary}）\n`);
    const startedAt = now();
    await sleep(settleMs);
    return Math.max(0, now() - startedAt);
  };

  const sendCurrentTips = async (): Promise<TaskCallResult> => {
    const result = await tasks.reportCurrentTips({ taskId, invalidatedTips });
    // 与既有口径一致：只要调用发生过，就视为该边界已跨过（失败也不例外）
    currentTipsSent = true;
    return result;
  };

  return {
    get started() {
      return started;
    },
    async start() {
      const outcome = await tasks.startTask({ taskId });
      if (outcome.ok) {
        started = true;
      }
      return outcome;
    },
    reportFile(args) {
      return tasks.reportFileResult({ taskId, ...args });
    },
    setInvalidatedTips(tips) {
      invalidatedTips = tips;
    },
    async reportCurrentTips(args) {
      if (args !== undefined) {
        invalidatedTips = args.invalidatedTips;
      }
      // 只有第一次调用承担「最后一批上报 → currentTips」的沉降；后续批次
      // 直接发，避免每批都等 5s。
      if (!currentTipsSent) {
        await settle("fullRepoReportReviewResult → fullRepoFilerCurrentTips");
      }
      return sendCurrentTips();
    },
    async finish() {
      if (finished !== undefined) {
        return finished;
      }
      if (!started) {
        finished = { ok: true, waitedMs: 0 };
        return finished;
      }
      let waitedMs = 0;
      if (!currentTipsSent) {
        waitedMs += await settle(
          "fullRepoReportReviewResult → fullRepoFilerCurrentTips",
        );
        await sendCurrentTips();
      }
      waitedMs += await settle("fullRepoFilerCurrentTips → fullRepoEndTask");
      const outcome = await tasks.endTask({ taskId });
      finished = outcome.ok
        ? { ok: true, waitedMs }
        : { ok: false, reason: outcome.reason, waitedMs };
      return finished;
    },
  };
}
