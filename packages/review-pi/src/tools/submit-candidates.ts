import type { AgentTool } from "@earendil-works/pi-agent-core";
import { normalizeCategoryValue } from "../gate/candidate-normalize.js";
import { toWireToolName } from "./registry.js";

/**
 * `review.submit_candidates`（ADR-0153 决策 4）：Skill-only 的 Skill 会话专属
 * 提交工具。主会话与默认路径（非 `--skill-only`）的 Skill 会话**不暴露**它。
 *
 * 职责（只是输出契约，不评判检视规则）：
 * - 接收 `{"candidates":[…],"files":[…]}`；`candidates` 必填可空，`files` 必填；
 * - 信封非法（缺键 / 非数组 / 条目缺字段）→ 返回 "Error: …" 文本让模型在
 *   同会话重提，本次**不记录**；
 * - 覆盖证明（Q10/ADR 决策 4）：片内每个文件都要有一条 `{file,status,reason?}`
 *   （`skipped` 必带非空 `reason`）。缺文件时提交**照常记录**，但结果文本列出
 *   缺失清单，引导模型再提交一次补全；会话结束仍缺失 → 审计 `coverageMissing`，
 *   不判失败；
 * - 多次提交合并：候选按内容键（file + line + 归一 category）去重，后提交覆盖
 *   同键；`files` 取最后一次提交（last wins）；
 * - `files` 里不属于本片的文件被忽略（拼写错误最终会表现为对应片内文件的
 *   coverageMissing，不会被静默吞掉）。
 */

/** 工具名（点分审计口径） */
export const SUBMIT_CANDIDATES_TOOL_NAME = "review.submit_candidates";

/** 一条覆盖证明条目（片内仓库相对路径） */
export interface SkillCoverageFile {
  readonly file: string;
  readonly status: "checked" | "skipped";
  readonly reason?: string;
}

/** 会话结束时的提交状态（调用方读去构造候选与审计） */
export interface SubmitCandidatesState {
  /** 有效提交次数（信封合法的调用；硬错误不算） */
  readonly submissionCount: number;
  /** 合并后的候选（后提交覆盖同内容键；位置保持首次出现序） */
  readonly candidates: readonly unknown[];
  /** 最后一次有效提交的片内覆盖清单（未知文件已剔除） */
  readonly files: readonly SkillCoverageFile[];
  /** 信封非法被拒绝的次数（诊断用，不进审计） */
  readonly rejectedCount: number;
}

/** 构造提交工具 + 状态读取器；`shardFiles` = 本片仓库相对路径集合 */
export function createSubmitCandidatesCollector(
  shardFiles: readonly string[],
): {
  readonly tool: AgentTool;
  readonly state: () => SubmitCandidatesState;
} {
  const shardFileSet = new Set(shardFiles.map(normalizeRepoPath));
  const candidatesByKey = new Map<string, unknown>();
  const unkeyed: unknown[] = [];
  let files: readonly SkillCoverageFile[] = [];
  let submissionCount = 0;
  let rejectedCount = 0;

  const tool: AgentTool = {
    name: toWireToolName(SUBMIT_CANDIDATES_TOOL_NAME),
    label: SUBMIT_CANDIDATES_TOOL_NAME,
    description: [
      "提交本次 Skill 检视的最终结果：候选意见清单 + 逐文件覆盖证明。检视完成后调用一次。",
      "candidates：符合 Finding 模式的对象数组（允许空数组=没有发现问题）。",
      "files：本片每个变更文件恰好一条 {file, status, reason}；status 取 checked（已检视）或 skipped（按 SKILL.md 口径跳过，必须给 reason）。",
      "多次调用时按内容键合并候选（后提交覆盖同键），files 以最后一次为准；补全覆盖时可以只提交 files、candidates 给空数组。",
      "提交完成后只需回一句简短确认文本，不要再重复候选内容。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        candidates: {
          type: "array",
          items: { type: "object" },
          description: "候选意见数组；每条是完整的 Finding 对象；没有候选时给 []。",
        },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              file: { type: "string", description: "片内仓库相对 POSIX 路径。" },
              status: { type: "string", description: '"checked" 或 "skipped"。' },
              reason: { type: "string", description: "skipped 必填：中文跳过原因；checked 可空。" },
            },
            required: ["file", "status"],
          },
          description: "逐文件覆盖证明；本片每个文件恰好一条。",
        },
      },
      required: ["candidates", "files"],
      additionalProperties: false,
    } as Record<string, unknown>,
    execute: async (_toolCallId, params) => {
      const result = acceptSubmission(params);
      return { content: [{ type: "text", text: result }], details: {} };
    },
  };

  return {
    tool,
    state: () => ({
      submissionCount,
      candidates: [...candidatesByKey.values(), ...unkeyed],
      files,
      rejectedCount,
    }),
  };

  /** 信封校验 + 记录；返回回给模型的文本 */
  function acceptSubmission(params: unknown): string {
    const record = isRecord(params) ? params : {};
    if (!Array.isArray(record.candidates)) {
      rejectedCount += 1;
      return "Error: 提交缺少 candidates 数组（没有候选时也要给空数组 []）。请重新调用本工具提交完整 JSON。";
    }
    if (!Array.isArray(record.files)) {
      rejectedCount += 1;
      return "Error: 提交缺少 files 数组（逐文件覆盖证明）。请重新调用本工具提交完整 JSON。";
    }
    const invalidCandidate = record.candidates.findIndex(
      (candidate) => !isRecord(candidate),
    );
    if (invalidCandidate >= 0) {
      rejectedCount += 1;
      return `Error: candidates[${String(invalidCandidate)}] 不是对象——每条候选必须是完整的 Finding 对象。请重新调用本工具提交。`;
    }
    const parsedFiles: SkillCoverageFile[] = [];
    const seen = new Set<string>();
    for (const [index, entry] of record.files.entries()) {
      if (!isRecord(entry)) {
        rejectedCount += 1;
        return `Error: files[${String(index)}] 不是对象。请重新调用本工具提交。`;
      }
      const file = typeof entry.file === "string" ? entry.file.trim() : "";
      const status = entry.status;
      if (file === "" || (status !== "checked" && status !== "skipped")) {
        rejectedCount += 1;
        return `Error: files[${String(index)}] 缺少 file 或 status（必须为 "checked" / "skipped"）。请重新调用本工具提交。`;
      }
      const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
      if (status === "skipped" && reason === "") {
        rejectedCount += 1;
        return `Error: files[${String(index)}]（${file}）标记 skipped 但没有 reason——skipped 必须给出中文原因。请重新调用本工具提交。`;
      }
      const canonical = normalizeRepoPath(file);
      if (seen.has(canonical)) {
        rejectedCount += 1;
        return `Error: files 里 ${file} 出现了不止一条——每个文件恰好一条。请重新调用本工具提交。`;
      }
      seen.add(canonical);
      // 片外文件忽略：不校验、不记录（拼写错误最终表现为对应文件的覆盖缺失）
      if (shardFileSet.has(canonical)) {
        parsedFiles.push({
          file: canonical,
          status,
          ...(reason !== "" ? { reason } : {}),
        });
      }
    }

    // 信封合法：记录候选（内容键合并，后提交覆盖同键）与覆盖（last wins）
    submissionCount += 1;
    for (const candidate of record.candidates) {
      const key = submissionKey(candidate);
      // Map.set：新键按首现序追加；同键后提交覆盖原值、保持首现位置
      if (key === undefined) {
        unkeyed.push(candidate);
      } else {
        candidatesByKey.set(key, candidate);
      }
    }
    files = parsedFiles;

    const covered = new Set(files.map((entry) => entry.file));
    const missing = [...shardFileSet].filter((file) => !covered.has(file));
    if (missing.length > 0) {
      return (
        `已接收 ${String(record.candidates.length)} 条候选。` +
        `注意：覆盖清单还缺少 ${String(missing.length)} 个片内文件：${missing.slice(0, 12).join("、")}` +
        `${missing.length > 12 ? " 等" : ""}。` +
        "请再调用一次本工具补全覆盖（candidates 可给空数组，files 以最后一次为准）；" +
        "确实无法覆盖的文件请标 skipped 并给 reason。不补全会记入运行审计。"
      );
    }
    return `已接收 ${String(record.candidates.length)} 条候选，覆盖 ${String(files.length)}/${String(shardFileSet.size)} 个片内文件。检视提交完成，请回一句简短确认。`;
  }
}

/** 提交合并的内容键（file + line + 归一 category；缺字段的候选不参与合并） */
function submissionKey(candidate: unknown): string | undefined {
  if (!isRecord(candidate)) {
    return undefined;
  }
  const { file, line, category } = candidate as {
    file?: unknown;
    line?: unknown;
    category?: unknown;
  };
  if (typeof file !== "string" || typeof line !== "number" || typeof category !== "string") {
    return undefined;
  }
  return `${normalizeRepoPath(file)}\n${String(line)}\n${normalizeCategoryValue(category)}`;
}

/** 仓库相对路径归一（反斜杠 → 正斜杠；去开头 ./） */
function normalizeRepoPath(file: string): string {
  return file.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
