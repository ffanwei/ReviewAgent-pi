import type { FullRepoLifecycle } from "../mcp/full-repo-lifecycle.js";
import { normalizeReportFilePath } from "../mcp/task-tools.js";
import type { Finding } from "../contracts/finding.js";
import type { RepoReviewedBatch } from "../repo-spike/types.js";
import { isSeverityBelow } from "../shared/severity-filter.js";
import { isConfidenceBelow } from "../shared/tips-filter.js";
import { readCodeLines } from "./code-lines.js";
import { describeReportFailure } from "./report-failure.js";
import { reportFilesWithoutTips } from "./report-files.js";
import { buildShardReport } from "./report-payload.js";
import type { SubmitCollector } from "./submit-document.js";
import { formatTipBlocksPair } from "./tip-format.js";

/**
 * 一个全仓检视批次（组）的上报编排（ADR-0117）。
 *
 * 口径与 PR 的 `mrReviewResult` 一致：
 * - 有意见的文件：`Finding.tips` → 8 字段 tip（`buildShardReport` 纯组装），
 *   源码行按 `--repo` + 真实行号读取，读不到就跳过该条（绝不编）；
 * - 组内其余送检文件：补一条 `reviewTips: []`（平台据此知道「已看过、无问题」）；
 * - 任何失败只留 stderr 一行，绝不影响检视结果与退出码。
 *
 * 只上报本组实际送检的文件（`batch.files`）；组内被跳过的文件（超大 / 不可读）
 * 不在这里冒充「已检视」。
 */
export async function reportFullRepoBatch(input: {
  readonly taskId: string;
  readonly repoPath: string;
  readonly batch: RepoReviewedBatch;
  /** `null` = MCP 关闭：仍走过滤 / 组装 / submit 采集，只是不投递 */
  readonly lifecycle: FullRepoLifecycle | null;
  /** 组来源（submit 的 `group` / `attempt`） */
  readonly group: { readonly slug: string; readonly attempt?: number };
  /** 置信度阈值（ADR-0052；与 MR 共用同一过滤链） */
  readonly confidenceMin: number;
  /** 严重级阈值（与 MR 共用同一过滤链） */
  readonly severityMin: Finding["severity"];
  /** 任务级 submit 采集器（ADR-0152） */
  readonly submit?: SubmitCollector;
  readonly log: (line: string) => void;
}): Promise<void> {
  const { batch, lifecycle, log } = input;
  const batchLabel = `（批次 ${String(batch.index)} ${batch.key}）`;
  const source = {
    group: input.group.slug,
    ...(input.group.attempt !== undefined ? { attempt: input.group.attempt } : {}),
  };
  try {
    // 与 MR 同一条过滤链（ADR-0152 / D9）：置信度先判、严重级后判。
    const keptFindings = batch.findings.filter((finding) => {
      if (isConfidenceBelow(finding.confidence, input.confidenceMin)) {
        input.submit?.recordExcluded({
          findingId: finding.id,
          filePath: finding.file,
          lineNum: finding.line,
          reason: "below-confidence",
        });
        return false;
      }
      if (isSeverityBelow(finding.severity, input.severityMin)) {
        input.submit?.recordExcluded({
          findingId: finding.id,
          filePath: finding.file,
          lineNum: finding.line,
          reason: "below-severity",
        });
        return false;
      }
      return true;
    });
    const codeByFinding = await readCodeLines(input.repoPath, keptFindings);
    // 源码行不可读 = 该条不会进入 MCP 报文；submit 差集要能解释。
    for (const finding of keptFindings) {
      const code = codeByFinding[finding.id];
      if (code === undefined || code === "") {
        input.submit?.recordExcluded({
          findingId: finding.id,
          filePath: finding.file,
          lineNum: finding.line,
          reason: "code-unreadable",
        });
      }
    }
    const outcome = buildShardReport({
      findings: keptFindings,
      codeByFinding,
      ...(batch.skillByMergeKey !== undefined
        ? { skillByMergeKey: batch.skillByMergeKey }
        : {}),
    });

    const attempted = new Set<string>();
    let sent = 0;
    let tips = 0;

    if (outcome.kind === "ok") {
      if (lifecycle !== null) {
        for (const problem of outcome.skippedFiles) {
          log(`review-pi: MCP fullRepoReportReviewResult${batchLabel} 跳过文件组（${problem}）\n`);
        }
        for (const problem of outcome.skippedTips) {
          log(`review-pi: MCP fullRepoReportReviewResult${batchLabel} 跳过单条意见（${problem}）\n`);
        }
        for (const problem of outcome.degradedTips) {
          log(`review-pi: MCP fullRepoReportReviewResult${batchLabel} 意见字段降级（${problem}）\n`);
        }
      }
      for (const file of outcome.files) {
        const normalized = normalizeReportFilePath(file.filePath);
        if (normalized !== null) {
          attempted.add(normalized);
        }
        // 与 PR 输出面同一套四段式 Markdown（只改展示，不改语义）。
        const reviewTips = file.reviewTips.map((tip) => ({
          ...tip,
          ...formatTipBlocksPair(tip.review, tip.suggestion),
        }));
        if (lifecycle === null) {
          input.submit?.recordFile({
            filePath: file.filePath,
            ...source,
            reviewTips: file.fileTips,
            ok: false,
            reason: "mcp-disabled",
          });
          continue;
        }
        const result = await lifecycle.reportFile({
          filePath: file.filePath,
          reviewTips,
        });
        input.submit?.recordFile({
          filePath: file.filePath,
          ...source,
          reviewTips: file.fileTips,
          ok: result.ok,
          reason: result.ok ? null : result.reason,
        });
        if (!result.ok) {
          log(
            `review-pi: MCP fullRepoReportReviewResult ${file.filePath} 失败（${result.reason}）\n`,
          );
        } else {
          sent += 1;
          tips += reviewTips.length;
        }
      }
    }

    // 覆盖率优先：本组其余送检文件补空包（已尝试过的文件不重复）。
    const emptySent = await reportFilesWithoutTips({
      label: batchLabel,
      toolLabel: "fullRepoReportReviewResult",
      taskId: input.taskId,
      files: batch.files,
      reportedFiles: [],
      exclude: attempted,
      attempted,
      ...(lifecycle !== null
        ? {
            reportFileResult: (args) =>
              lifecycle.reportFile({ filePath: args.filePath, reviewTips: args.reviewTips }),
          }
        : {}),
      onFile: (event) => {
        input.submit?.recordFile({
          filePath: event.filePath,
          ...source,
          reviewTips: [],
          ok: event.ok,
          reason: event.reason,
        });
      },
      log,
    });

    if (sent + emptySent > 0 || tips > 0) {
      log(
        `review-pi: MCP fullRepoReportReviewResult${batchLabel} 已上报 ${String(
          sent + emptySent,
        )} 文件 / ${String(tips)} 条意见${emptySent > 0 ? `（补空 ${String(emptySent)}）` : ""}\n`,
      );
    }
  } catch (error) {
    log(
      `review-pi: MCP fullRepoReportReviewResult${batchLabel} 上报异常（${describeReportFailure(
        error,
      )}），继续检视\n`,
    );
  }
}
