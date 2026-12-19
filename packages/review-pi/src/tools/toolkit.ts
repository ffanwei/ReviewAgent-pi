import type { ContextLedger } from "../contracts/ledger.js";
import type { KnowledgeCorpus } from "../contracts/knowledge.js";
import type { ToolSchema } from "../contracts/llm.js";
import type { MicroLimits } from "../shared/config.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import type { RepoContext } from "../analysis/repo-context.js";
import { loadRepoContext } from "../analysis/repo-context.js";
import { createContextLedger, createInertContextLedger } from "./ledger.js";
import { DEFAULT_TOOL_RESULT_BUDGET_CHARS } from "./result-budget.js";
import { getDiffTool } from "./get-diff.js";
import { getFileTool } from "./get-file.js";
import { getSymbolTool } from "./get-symbol.js";
import {
  findReferencesTool,
  getCallChainTool,
  searchHistoryTool,
  searchRuleTool,
} from "./search-tools.js";
import { searchCodeTool } from "./search-code.js";
import { REVIEW_TOOL_ORDER, reviewToolSchemas } from "./registry.js";
import type { ReviewToolHandler, ToolRunContext } from "./toolkit-types.js";

/**
 * review.* 工具箱装配（#6 P3a：工具驱动形态的工具面）。
 *
 * - schema 面（Zone A）：注册表固定 8 项；toolkit 按 `knowledge` 语料投影
 *   可见工具（默认 6 项：空语料时隐藏 search_rule / search_history）；
 * - 执行面（Zone C）：懒加载 RepoContext memoize——模型不调用工具的 run 不产生
 *   仓库读取成本；首次调用失败成为有界的工具错误（进审计 toolCallLog），不静默；
 * - Context Ledger：ledgerMode="enabled"（唯一形态）注入功能态（重复读取返回
 *   "Already loaded: ctx#NNN" 引用），"inert" 注入惰性态（行为零变化，测试夹具用）；
 * - C3 Knowledge 语料（search_rule / search_history 数据源）静态注入，缺省空语料；
 *   空语料对应的工具不进入可见 schema 面。
 *
 * 本层是纯逻辑层（与 pi-agent-core 解耦）：Agent 桥接（AgentTool 包装、
 * 工具预算、审计记录）在 loop 层落位。
 */

/** 全部 review.* 执行器（顺序与 REVIEW_TOOL_ORDER 对齐；装配处查重防漂移） */
export function reviewToolHandlers(): ReadonlyMap<string, ReviewToolHandler> {
  const handlers: ReadonlyArray<[string, ReviewToolHandler]> = [
    ["review.get_diff", getDiffTool],
    ["review.get_symbol", getSymbolTool],
    ["review.get_file", getFileTool],
    ["review.find_references", findReferencesTool],
    ["review.get_call_chain", getCallChainTool],
    ["review.search_code", searchCodeTool],
    ["review.search_rule", searchRuleTool],
    ["review.search_history", searchHistoryTool],
  ];
  const byName = new Map(handlers);
  if (byName.size !== handlers.length) {
    throw new Error("internal error: duplicate review tool handler registration");
  }
  for (const name of REVIEW_TOOL_ORDER) {
    if (!byName.has(name)) {
      throw new Error(`internal error: missing executor for registered tool "${name}"`);
    }
  }
  return byName;
}

export interface ReviewToolkitOptions {
  readonly repoPath: string;
  readonly diff: string;
  /** 单次工具结果字符预算，默认 DEFAULT_TOOL_RESULT_BUDGET_CHARS（A 档死钉，不来自配置） */
  readonly resultBudgetChars?: number;
  /**
   * 检视运行时（ADR-0025）：微限（回显/遍历深度）与 ripgrep/包名读取超时。
   * 缺省 = `DEFAULT_REVIEW_RUNTIME`（今天的缺省行为，测试/直调形态）。
   */
  readonly runtime?: ReviewRuntime;
  /** 预加载的 RepoContext（调用方共享同一快照；缺省懒加载） */
  readonly repo?: RepoContext;
  /** C3 Knowledge 检索语料（search_rule / search_history 数据源；缺省空语料） */
  readonly knowledge?: KnowledgeCorpus;
  /** Context Ledger 模式：唯一形态传 "enabled"；"inert" 只留给测试夹具（缺省 "inert"） */
  readonly ledgerMode?: "enabled" | "inert";
  /**
   * 外部注入的 Ledger（ADR-0014：skill 会话用主账本 Phase-5 快照分叉）。
   * 一经提供即优先于 `ledgerMode`——调用方负责决定种子内容。
   */
  readonly ledger?: ContextLedger;
  /**
   * 工具面（V4a）：`full`（缺省）暴露全部可见工具；`read-only` 只暴露
   * `review.get_diff` / `review.get_file`。与 diffOnly 不同，保留只读读取能力。
   */
  readonly toolProfile?: "full" | "read-only";
  /**
   * 只看 diff 消融（`limits.retrieval.diffOnly`）：true 时不暴露任何工具
   * （schema 面为空，请求里没有 tools），模型只能依据 prompt 里的 diff 判断。
   * 不是「工具被预算拦掉」——避免模型把轮次花在被 gate 拒绝的调用上。
   */
  readonly diffOnly?: boolean;
  /**
   * 规则 Skill 包根（仅 skill 会话）。注入后 `review.get_file` 在仓库读取
   * 失败时回退到包根，`skill://` 前缀强制读包；缺省 = 主会话（零变化）。
   */
  readonly skillPackRoot?: string;
}

export interface ReviewToolkit {
  /** 挂载到审计投影与 Agent 桥接的 schema（点分名，字节稳定，Zone A 的一部分） */
  readonly schemas: readonly ToolSchema[];
  /** 本 toolkit 的 Ledger（审计留痕用；功能态/惰性态由 ledgerMode 决定） */
  readonly ledger: ContextLedger;
  /** 本 toolkit 生效的微限（loop/skill-pass 的进度与入参摘要同源） */
  readonly micro: MicroLimits;
  /**
   * 执行单次工具调用（点分名 + 已解析参数）→ 结果文本（resultSummary）。
   * 未知名 / 执行抛错由调用方（Agent 桥接层）捕获包装为 "Error: <message>"。
   */
  executeTool(name: string, args: Record<string, unknown>): Promise<string>;
}

export function buildReviewToolkit(options: ReviewToolkitOptions): ReviewToolkit {
  const runtime = options.runtime ?? DEFAULT_REVIEW_RUNTIME;
  const micro = runtime.limits.micro;
  const schemas =
    options.diffOnly === true
      ? []
      : visibleToolSchemas(options.knowledge, options.toolProfile ?? "full");
  const visibleNames = new Set(schemas.map((schema) => schema.name));
  const handlers = reviewToolHandlers();
  const repoPromise = memoizedRepo(options, runtime);
  const ledger =
    options.ledger ??
    (options.ledgerMode === "enabled" ? createContextLedger() : createInertContextLedger());
  const context: ToolRunContext = {
    diff: options.diff,
    repo: () => repoPromise(),
    resultBudgetChars: options.resultBudgetChars ?? DEFAULT_TOOL_RESULT_BUDGET_CHARS,
    micro,
    ripgrepTimeoutMs: runtime.limits.timeouts.ripgrepMs,
    rules: options.knowledge?.rules ?? [],
    history: options.knowledge?.history ?? [],
    ledger,
    ...(options.skillPackRoot !== undefined ? { skillPackRoot: options.skillPackRoot } : {}),
  };
  return {
    schemas,
    ledger,
    micro,
    executeTool: async (name, args): Promise<string> => {
      if (!visibleNames.has(name)) {
        throw new Error(
          `unknown tool "${boundedToolName(name, micro.toolNameChars)}" (available: ${schemas.map((entry) => entry.name).join(", ")})`,
        );
      }
      const handler = handlers.get(name);
      if (handler === undefined) {
        throw new Error(
          `internal error: no executor registered for visible tool "${boundedToolName(name, micro.toolNameChars)}"`,
        );
      }
      return handler(args, context);
    },
  };
}

/**
 * 可见工具面：C3 语料为空时不暴露对应检索工具。
 *
 * 生产 run 默认不注入 knowledge 语料；此时 `search_rule` / `search_history`
 * 只会得到 "corpus is empty"，既浪费请求又污染模型对可用能力的判断。
 * 保留注册表与执行器本身（静态注册表仍是 8 项），只在 toolkit 投影处隐藏；
 * 需要该能力的 run 注入非空语料即可恢复。
 */
function visibleToolSchemas(
  knowledge?: KnowledgeCorpus,
  toolProfile: "full" | "read-only" = "full",
): readonly ToolSchema[] {
  const hidden = new Set<string>();
  if (toolProfile === "read-only") {
    for (const name of REVIEW_TOOL_ORDER) {
      if (name !== "review.get_diff" && name !== "review.get_file") {
        hidden.add(name);
      }
    }
  }
  if ((knowledge?.rules?.length ?? 0) === 0) {
    hidden.add("review.search_rule");
  }
  if ((knowledge?.history?.length ?? 0) === 0) {
    hidden.add("review.search_history");
  }
  return reviewToolSchemas().filter((schema) => !hidden.has(schema.name));
}

/** 工具名回显上限（未知名可能来自模型幻觉，回显必须有界；上限来自 `limits.micro.toolNameChars`） */
function boundedToolName(name: string, maxChars: number): string {
  return name.length <= maxChars ? name : `${name.slice(0, maxChars)}...`;
}

/** RepoContext 懒加载（memoize：同一 toolkit 内只加载一次，失败可重读同一错误） */
function memoizedRepo(options: ReviewToolkitOptions, runtime: ReviewRuntime): () => Promise<RepoContext> {
  let cached: Promise<RepoContext> | undefined;
  return (): Promise<RepoContext> => {
    if (options.repo !== undefined) {
      return Promise.resolve(options.repo);
    }
    cached ??= loadRepoContext(options.repoPath, {
      ripgrepTimeoutMs: runtime.limits.timeouts.ripgrepMs,
      languages: runtime.codeintel.languages,
      excludeGlobs: runtime.codeintel.excludeGlobs,
    });
    return cached;
  };
}
