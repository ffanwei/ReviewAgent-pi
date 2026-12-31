// 补漏候选的独立证伪门（F-01b v3）。
//
// 现有候选门只做 schema / evidence 非空 / scope / 去重；补漏候选此前被直接
// 合成 `pass:true` 裁决。本模块补一次独立模型判断：只根据补漏时给出的 hunk
// 正文，判断候选是否真的被改动行里的证据支持；不通过就不进入 findings。
//
// 纪律：
// - 验证器只读 hunk + 候选，不读仓库、不调用工具；
// - 验证请求失败 / 回包不可解析时 fail-open（候选保留并计入 unverified），
//   避免验证器故障直接吞掉 recall；
// - 回包可解析但某候选没有裁决时，按 reject 处理并留痕。

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import type { LlmUsage } from "../contracts/llm.js";
import type { StructuredResponseFormat } from "../contracts/structured.js";
import type { VerificationVerdict } from "../shared/parse.js";
import { countItemKeys } from "../shared/parse.js";
import { extractJsonObject } from "../provider/one-shot-llm.js";
import { invokeStructured, type StructuredParse } from "../provider/structured-reply.js";
import { addUsage, piUsageToLlmUsage, ZERO_USAGE } from "../provider/usage-map.js";
import { assistantText, reviewModelOf, reviewStreamFn } from "../provider/pi-client.js";
import { buildAgentTools } from "../tools/tool-adapter.js";
import type { ReviewToolkit } from "../tools/toolkit.js";
import type { CoverageRepairLlm, CoverageRepairUnit } from "./coverage-repair.js";

export interface PendingRepairCandidate {
  readonly unit: CoverageRepairUnit;
  readonly candidate: Record<string, unknown>;
}

export interface RepairVerificationResult {
  readonly verdicts: ReadonlyMap<string, VerificationVerdict>;
  readonly requests: number;
  readonly failedRequests: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly unverified: number;
  /** 有工具路径下实际执行的工具调用数；无工具路径为 0 */
  readonly toolCalls: number;
  readonly usage: LlmUsage;
}

const VERIFY_MAX_TOKENS = 4_096;

const VERIFIER_SYSTEM_PROMPT = [
  "你是独立的代码检视证伪者。输入是补漏请求的 diff hunk 正文和若干候选意见。",
  "你可以调用工具（get_file / search_code / get_symbol / find_references）查看相关文件、定义、调用方，以验证候选是否成立。",
  "你只判断候选是否被给出的 hunk 证据支持；不评价风格，不因为候选的 confidence / severity 高就接受。",
  "只有同时满足以下条件才 pass：",
  "1) candidate.file 与本次文件一致，candidate.line 落在给出的 hunk 新侧行区间；",
  "2) candidate.evidence 至少一条能在 hunk 原文中核对到；",
  "3) 候选描述的缺陷与 hunk 代码一致，且能通过查上下文证实。",
  "以下情况一律 reject：",
  "- 证据与 hunk 不匹配、行号不在改动行、描述与代码矛盾；",
  "- 依赖猜测、查上下文后仍无法证实、或只是“可能”、“建议检查”；",
  "- 候选把正常行为/风格偏好当成缺陷；",
  "- 查上下文后证据仍不足以证明缺陷成立。",
  "不确定时先查上下文，查完仍不确定才 reject（本门优先保护 precision）。",
  "只输出一个 JSON 对象，不附带其他文本：",
  '{"verdicts":[{"id":"CR001","pass":true,"reason":"hunk 第 42 行新增分支未处理 null，证据成立"},{"id":"CR002","pass":false,"reason":"证据引用的行不在本 hunk"}]}',
  "每个候选必须且只能有一条 verdict；不要遗漏候选，不要编造 id。",
].join("\n");

/**
 * 验证器回执的强约束 schema。供应商支持时优先用它；不支持时 one-shot 层会
 * 自动降级到 `json_object`，再把解析失败交给 Structured 层有界重发。
 */
const VERIFIER_RESPONSE_FORMAT: StructuredResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "coverage_repair_verdicts",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["verdicts"],
      properties: {
        verdicts: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "pass", "reason"],
            properties: {
              id: { type: "string" },
              pass: { type: "boolean" },
              reason: { type: "string" },
            },
          },
        },
      },
    },
  },
};

/** 执行独立验证；按补漏单元批量，一个单元一次请求 */
export async function verifyRepairCandidates(input: {
  readonly candidates: readonly PendingRepairCandidate[];
  readonly llm: CoverageRepairLlm;
  readonly maxTokens?: number;
  /** 验证器工具（提供后可调用工具查上下文） */
  readonly toolkit?: ReviewToolkit;
  /** 仓库根（验证器工具需要） */
  readonly repoPath?: string;
}): Promise<RepairVerificationResult> {
  const groups = new Map<CoverageRepairUnit, PendingRepairCandidate[]>();
  for (const pending of input.candidates) {
    const group = groups.get(pending.unit) ?? [];
    group.push(pending);
    groups.set(pending.unit, group);
  }

  const verdicts = new Map<string, VerificationVerdict>();
  let requests = 0;
  let failedRequests = 0;
  let accepted = 0;
  let rejected = 0;
  let unverified = 0;
  let toolCalls = 0;
  let usage: LlmUsage = ZERO_USAGE;

  for (const [unit, group] of groups) {
    if (input.toolkit === undefined) {
      // 无工具：保持原 one-shot 路径（兼容旧行为）
      const outcome = await invokeStructured({
        llm: input.llm,
        purpose: "finding-verification",
        system: VERIFIER_SYSTEM_PROMPT,
        user: buildVerifierUserMessage(unit, group),
        responseFormat: VERIFIER_RESPONSE_FORMAT,
        maxTokens: input.maxTokens ?? VERIFY_MAX_TOKENS,
        retryOnTruncation: false,
        call: {
          parse: parseVerifierStructured,
          maxRepairAttempts: 1,
        },
      });
      requests += outcome.attempts;
      if (outcome.usage !== undefined) {
        usage = addUsage(usage, outcome.usage);
      }
      if (!outcome.ok) {
        failedRequests += 1;
        if (outcome.failure.kind === "transport") {
          unverified += group.length;
          markFailOpen(verdicts, group, "verifier request failed");
        } else {
          rejected += group.length;
          markRejected(verdicts, group, "verifier reply unparseable");
        }
        continue;
      }
      const parsed = outcome.value;
      for (const pending of group) {
        const id = readId(pending.candidate);
        const verdict = id === undefined ? undefined : parsed.get(id.toLowerCase());
        if (verdict === undefined) {
          rejected += 1;
          if (id !== undefined) {
            verdicts.set(id, { pass: false, reason: "验证器未给出该候选的裁决" });
          }
          continue;
        }
        if (verdict.pass) {
          accepted += 1;
        } else {
          rejected += 1;
        }
        if (id !== undefined) {
          verdicts.set(id, verdict);
        }
      }
      continue;
    }

    // 有工具：使用 Agent 调用，验证器可调用工具查上下文
    // 工具预算：每个补漏单元最多 8 次工具调用，耗尽后通过 steer 提示收口（不硬停，
    // 保证模型还有一次文本回合输出 verdict JSON）。
    let toolCallsUsed = 0;
    let toolBudgetWarned = false;
    let verifierAgent: Agent | undefined;
    const maxToolCalls = 8;
    const verifierTools = buildAgentTools(input.toolkit, {
      beforeExecute: () => {
        toolCallsUsed += 1;
        toolCalls += 1;
        if (toolCallsUsed > maxToolCalls) {
          if (!toolBudgetWarned) {
            toolBudgetWarned = true;
            verifierAgent?.steer({
              role: "user",
              content:
                `Tool call budget exhausted (${maxToolCalls} calls). Stop exploring and output verdicts now from current evidence. ` +
                "If evidence is insufficient, mark the candidate rejected with reason \"tool budget exhausted\".",
              timestamp: Date.now(),
            });
          }
          return {
            kind: "skip" as const,
            text: `Tool call budget exhausted (${maxToolCalls} calls). Stop exploring and output verdicts now from current evidence.`,
          };
        }
        return { kind: "run" as const };
      },
    });
    const verifier = new Agent({
      initialState: {
        systemPrompt: VERIFIER_SYSTEM_PROMPT,
        model: reviewModelOf(input.llm.modelId, input.llm.baseUrl),
        messages: [],
        tools: verifierTools,
      },
      streamFn: reviewStreamFn({
        apiKey: input.llm.apiKey,
        ...(input.llm.fetch !== undefined ? { fetch: input.llm.fetch } : {}),
        maxOutputTokens: input.maxTokens ?? VERIFY_MAX_TOKENS,
        ...(input.llm.timeoutMs !== undefined ? { timeoutMs: input.llm.timeoutMs } : {}),
        thinking: "off",
        ...(input.llm.wireExtras !== undefined ? { thinkingExtras: input.llm.wireExtras } : {}),
      }),
      toolExecution: "sequential",
      shouldStopAfterTurn: (context): boolean => {
        return !context.message.content.some((block) => block.type === "toolCall");
      },
    });
    verifierAgent = verifier;

    const promptMessage: AgentMessage = {
      role: "user",
      content: buildVerifierUserMessage(unit, group),
      timestamp: Date.now(),
    };
    let replyText = "";
    try {
      await verifier.prompt(promptMessage);
      const assistantMessages = verifier.state.messages.filter(
        (message): message is AssistantMessage => message.role === "assistant",
      );
      for (const msg of assistantMessages) {
        if (msg.usage !== undefined) {
          usage = addUsage(usage, piUsageToLlmUsage(msg.usage));
        }
      }
      const assistant = [...assistantMessages].reverse()[0];
      if (assistant !== undefined && assistant.stopReason === "error") {
        throw new Error(
          `验证器失败：${assistant.errorMessage ?? "provider 返回 error 停因"}`,
        );
      }
      replyText = assistant !== undefined ? assistantText(assistant) : "";
      requests += Math.max(1, assistantMessages.length);
    } catch (error) {
      failedRequests += 1;
      unverified += group.length;
      markFailOpen(verdicts, group, `verifier request failed: ${String(error)}`);
      continue;
    }

    const parsed = parseVerifierStructured(replyText);
    if (!parsed.ok) {
      failedRequests += 1;
      rejected += group.length;
      markRejected(verdicts, group, "verifier reply unparseable");
      continue;
    }
    for (const pending of group) {
      const id = readId(pending.candidate);
      const verdict = id === undefined ? undefined : parsed.value.get(id.toLowerCase());
      if (verdict === undefined) {
        rejected += 1;
        if (id !== undefined) {
          verdicts.set(id, { pass: false, reason: "验证器未给出该候选的裁决" });
        }
        continue;
      }
      if (verdict.pass) {
        accepted += 1;
      } else {
        rejected += 1;
      }
      if (id !== undefined) {
        verdicts.set(id, verdict);
      }
    }
  }

  return { verdicts, requests, failedRequests, accepted, rejected, unverified, toolCalls, usage };
}

function markFailOpen(
  verdicts: Map<string, VerificationVerdict>,
  group: readonly PendingRepairCandidate[],
  reason: string,
): void {
  for (const pending of group) {
    const id = readId(pending.candidate);
    if (id !== undefined) {
      verdicts.set(id, { pass: true, reason });
    }
  }
}

/** 回包不可解析（重试后）的 fail-closed：整组候选按 reject 记，不冒充通过 */
function markRejected(
  verdicts: Map<string, VerificationVerdict>,
  group: readonly PendingRepairCandidate[],
  reason: string,
): void {
  for (const pending of group) {
    const id = readId(pending.candidate);
    if (id !== undefined) {
      verdicts.set(id, { pass: false, reason });
    }
  }
}

function buildVerifierUserMessage(
  unit: CoverageRepairUnit,
  group: readonly PendingRepairCandidate[],
): string {
  const candidates = group.map((pending) => pending.candidate);
  return [
    `文件：${unit.file}`,
    `只审下面列出的 hunk；候选必须落在这些 hunk 的新侧行区间。`,
    "",
    ...unit.hunks.map((hunk) =>
      [`### Hunk ${String(hunk.index)}（新侧 ${rangeLabel(hunk.new)}）`, hunk.text].join("\n"),
    ),
    "",
    `候选：${JSON.stringify(candidates)}`,
    "请输出 verdicts；每个候选一条，pass 只在证据成立时为 true。",
  ].join("\n");
}

/** 解析验证回执；无 JSON / 无 verdicts 数组时返回 null（由 Structured 层重发后 fail-closed） */
export function parseVerifierReply(text: string): ReadonlyMap<string, VerificationVerdict> | null {
  const parsed = extractJsonObject(text, { preferKey: "verdicts" });
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const verdicts = (parsed as { verdicts?: unknown }).verdicts;
  if (!Array.isArray(verdicts)) {
    return null;
  }
  // 重复键折叠会让一部分候选“没有裁决”而被误 reject；整批判不可解析并重发。
  if (countItemKeys(text, "verdicts", "id") > verdicts.length) {
    return null;
  }
  const byId = new Map<string, VerificationVerdict>();
  for (const item of verdicts) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = record.id;
    const pass = record.pass;
    const reason = record.reason;
    if (typeof id !== "string" || id.trim() === "" || typeof pass !== "boolean") {
      continue;
    }
    byId.set(id.trim().toLowerCase(), {
      pass,
      reason: typeof reason === "string" ? reason.trim() : "",
    });
  }
  return byId;
}

/** Structured Output 契约：null = 不可解析，交给统一层做一次有界重发 */
function parseVerifierStructured(
  text: string,
): StructuredParse<ReadonlyMap<string, VerificationVerdict>> {
  const parsed = parseVerifierReply(text);
  return parsed === null
    ? { ok: false, failure: { kind: "schema", note: "验证器回执不可解析" } }
    : { ok: true, value: parsed };
}

function readId(candidate: Record<string, unknown>): string | undefined {
  const id = candidate.id;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined;
}

function rangeLabel(range: { start: number; count: number }): string {
  return range.count > 0 ? `${String(range.start)}-${String(range.start + range.count - 1)}` : "0";
}
