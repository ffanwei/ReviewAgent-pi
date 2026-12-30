import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { parse as parseJsonc } from "jsonc-parser";

import { checkRuntimeArtifacts } from "../../bin/lib/cli-runtime.js";
import { sseBody, type FakeReply } from "../provider/fake-fetch.js";
import { THINKING_PROBE_PROMPTS } from "../provider/gateway-probe.js";
import { REVIEW_MODEL_ID } from "../provider/pi-client.js";
import { REVIEW_PI_VERSION } from "../shared/version.js";
import { KERNEL_PACKAGES } from "./version-command.js";
import { goldenFixture } from "../testing/golden.js";
import { repoFixturePath } from "../testing/repos.js";
import { listChangedFilePaths } from "../run/mr-input.js";

// #7 P3b 进程级烟测：spawn 真 bin（bin/review-pi.js → spawn dist/cli/main.js），
// loopback stub 服务器在真 HTTP 传输层上回放 fake 适配器同款 wire——SSE 渲染
// 单源 sseBody（stub 与 fake 适配器逐字节同格式）。这是真适配器路径的唯一
// 离线覆盖：真 OpenAI SDK 序列化 + globalThis.fetch + 真套接字 + 真进程边界。
//
// 哨兵纪律（票面验收）：key 只允许出现在 Authorization 头（stub 侧断言已
// 收到 Bearer <sentinel>）；绝不出现在 stdout/stderr/审计/运行记录（进程
// 输出面与 --tasks-dir 落盘面全量扫描）。.env.local 装载摘要只报键名（单测面
// 已锁），本档再证一层：显式环境变量胜过 .env.local（诱饵值不进传输层）。
//
// 退出码契约：成功（含诚实截断）0 / 其余 1；拒跑 1 + 人话提示。

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = path.resolve(packageDir, "..", "..");
const BIN_PATH = path.join(packageDir, "bin", "review-pi.js");

/** 哨兵 key：只该进 Authorization 头；出现在任何输出/落盘面即失败 */
const SENTINEL_KEY = "sk-process-smoke-sentinel-7f31";
/** .env.local 诱饵（显式环境变量必须胜出——诱饵值连传输层都不该到） */
const DECOY_KEY = "sk-decoy-from-env-local";
/**
 * 进程测试统一的任务 id（ADR-0033）：产物落 `<tasks-dir>/t-1/`。
 * 刻意与 caseId 不同源——caseId 仍由 MR 文件名派生（VUL4J-1 / MR-1234）。
 */
const CLI_TASK_ID = "t-1";

/**
 * ADR-0137：POSIX 上 `/opt` 存在且可写时，缺省 tasks 根 = `/opt/review-pi/tasks`。
 * 这种机器上「缺省落 home」用例不适用（进程级无法注入探测），直接跳过；
 * home 兜底分支由 `shared/tasks-dir.test.ts` 用注入覆盖。
 */
const preferredTasksRootUsable = (() => {
  if (process.platform === "win32") {
    return false;
  }
  try {
    accessSync("/opt", constants.W_OK);
    return statSync("/opt").isDirectory();
  } catch {
    return false;
  }
})();

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 自愈构建：与 bin 同一真源判鲜（cli-runtime 腿表），陈旧即按腿重建 ----
// CI 有显式 dist 前置构建（见 .github/workflows/ci.yml），本钩子通常 no-op；
// 本地首次跑或源码新于产物时自愈，保证进程烟测永远对着新鲜产物。
beforeAll(async () => {
  const check = checkRuntimeArtifacts();
  if (check.ok) {
    return;
  }
  const staleCommands = new Set(check.refusals.map((refusal) => refusal.buildCommand));
  // 内核四包是 npm 依赖（安装布局，不参与判鲜）：自愈只需要重建本包产物。
  // 依赖真的缺席时 pnpm install 由人显式执行（拒跑文案会给指引）。
  const buildOrder = [
    "pnpm --filter @baize/review-pi build",
  ];
  for (const command of buildOrder) {
    if (!staleCommands.has(command)) {
      continue;
    }
    const run = spawnSync(command, {
      cwd: repoRoot,
      shell: true,
      encoding: "utf8",
      timeout: 480_000,
    });
    if (run.status !== 0) {
      throw new Error(
        `self-heal build failed (${command}, exit ${run.status}):\n${run.stdout ?? ""}${run.stderr ?? ""}`,
      );
    }
  }
}, 600_000);

// ---- loopback stub：真 HTTP 传输层上的 canned 网关 ----

interface StubRequestRecord {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
  readonly body?: unknown;
}

interface LoopbackStub {
  /** 网关 base URL（自带 /v1——OpenAI SDK 只追加 /chat/completions） */
  readonly baseUrl: string;
  readonly requests: () => readonly StubRequestRecord[];
  readonly close: () => Promise<void>;
}

/**
 * 回环网关 stub：health GET /v1/models、模型探针 POST /v1/chat/completions
 * （stream:false → JSON completion 回显）、检视回合 POST /v1/chat/completions
 * （stream:true → 依序回放脚本回复的 SSE，sseBody 与 fake 适配器同渲染器）。
 * 脚本耗尽即 500（脚本错配是测试自身的 bug，要炸出来不能静默复用旧回复）。
 */
function startLoopbackStub(
  replies: readonly FakeReply[],
  options: {
    readonly truncateFirstStream?: boolean;
    /** 这些 model id 一律 404（模拟网关没注册该模型：探针与真实请求同样被拒） */
    readonly missingModels?: readonly string[];
    /** 模型探针（max_tokens:1 的非流式请求）对这些 model 返回 429 */
    readonly probeRateLimitedModels?: readonly string[];
    /** smoke thinking 探针：基线是否带推理；thinking.type=disabled 是否真的关掉 */
    readonly smokeThinking?: {
      readonly reasoning: boolean;
      readonly disableOnThinkingField?: boolean;
    };
    /** smoke effort 探针：这些 reasoning_effort 值之外的请求返回 400 */
    readonly smokeSupportedEfforts?: readonly string[];
  } = {},
): Promise<LoopbackStub> {
  const queue = [...replies];
  const requests: StubRequestRecord[] = [];
  let truncated = false;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown;
      try {
        body = JSON.parse(raw) as unknown;
      } catch {
        body = undefined;
      }
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        authorization: request.headers.authorization ?? "",
        ...(body !== undefined ? { body } : {}),
      });
      if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: REVIEW_MODEL_ID }] }));
        return;
      }
      if (request.method === "POST" && request.url === "/v1/chat/completions") {
        const model = (body as { model?: unknown } | undefined)?.model;
        const modelId = typeof model === "string" ? model : undefined;
        // 模型不存在：探针与真实请求一视同仁（404 不重试，ADR-0080 进程面用）
        if (modelId !== undefined && options.missingModels?.includes(modelId) === true) {
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "Model Not Exist", code: "model_not_found" } }));
          return;
        }
        const wantsStream = (body as { stream?: unknown } | undefined)?.stream === true;
        const prompt = (body as { messages?: { content?: unknown }[] } | undefined)?.messages?.[0]?.content;
        if (!wantsStream) {
          const maxTokens = (body as { max_tokens?: unknown } | undefined)?.max_tokens;
          // smoke 的 thinking 探针：固定问题；按选项决定基线是否带推理、
          // thinking.type=disabled 是否真的让它消失。
          if (typeof prompt === "string" && THINKING_PROBE_PROMPTS.includes(prompt)) {
            const requestedEffort = (body as { reasoning_effort?: unknown } | undefined)?.reasoning_effort;
            if (
              options.smokeSupportedEfforts !== undefined &&
              typeof requestedEffort === "string" &&
              !options.smokeSupportedEfforts.includes(requestedEffort)
            ) {
              response.writeHead(400, { "content-type": "application/json" });
              response.end(
                JSON.stringify({
                  error: {
                    message:
                      `Unexpected reasoning effort ${requestedEffort}. ` +
                      "Supported types are xhigh (default), medium, and low.",
                  },
                }),
              );
              return;
            }
            const disabled =
              options.smokeThinking?.disableOnThinkingField === true &&
              JSON.stringify((body as { thinking?: unknown } | undefined)?.thinking) ===
                JSON.stringify({ type: "disabled" });
            const reasoning = options.smokeThinking?.reasoning === true && !disabled;
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                model: modelId ?? REVIEW_MODEL_ID,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: "assistant",
                      content: "323",
                      ...(reasoning ? { reasoning_content: "17 × 19 = 323" } : {}),
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 8, completion_tokens: 4 },
              }),
            );
            return;
          }
          // 非流式两类：smoke 模型探针（max_tokens:1 的 ping）回显；其余是一次性
          // 模型调用（ADR-0045 报文 / 总结生成）——依序消费脚本回复，回 JSON。
          if (maxTokens === 1) {
            if (modelId !== undefined && options.probeRateLimitedModels?.includes(modelId) === true) {
              response.writeHead(429, { "content-type": "application/json" });
              response.end(JSON.stringify({ error: { message: "rate limited (stub)" } }));
              return;
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                model: modelId ?? REVIEW_MODEL_ID,
                choices: [
                  { index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" },
                ],
                usage: { prompt_tokens: 1, completion_tokens: 1 },
              }),
            );
            return;
          }
          const reply = queue.shift();
          if (reply === undefined) {
            response.writeHead(500, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: { message: "stub: scripted replies exhausted" } }));
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              choices: [
                { index: 0, message: { role: "assistant", content: reply.text }, finish_reason: "stop" },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1 },
            }),
          );
          return;
        }
        // smoke 的流式探针：固定 ping，回一帧 SSE 后结束（不消费脚本回复）。
        if (prompt === "ping") {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(
            `data: ${JSON.stringify({
              id: "chatcmpl-smoke",
              object: "chat.completion.chunk",
              model: modelId ?? REVIEW_MODEL_ID,
              choices: [{ index: 0, delta: { content: "pong" }, finish_reason: null }],
            })}\n\ndata: [DONE]\n\n`,
          );
          return;
        }
        // ADR-0077 进程面用例：第一次流请求发一帧就掐断 socket（**不消费**脚本回复），
        // 让重放路径真的跑一次；后续请求照常回放脚本。
        if (options.truncateFirstStream === true && !truncated) {
          truncated = true;
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-truncated",
              object: "chat.completion.chunk",
              model: REVIEW_MODEL_ID,
              choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }],
            })}\n\n`,
          );
          setTimeout(() => response.destroy(), 30);
          return;
        }
        const reply = queue.shift();
        if (reply === undefined) {
          response.writeHead(500, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "stub: scripted replies exhausted" } }));
          return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(sseBody(reply));
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: `stub: unexpected ${request.method} ${request.url}` } }));
    });
  });
  return new Promise<LoopbackStub>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        requests: () => requests.map((record) => ({ ...record })),
        close: () =>
          new Promise<void>((closed) => {
            server.closeAllConnections?.();
            server.close(() => closed());
          }),
      });
    });
  });
}

// ---- 进程面辅助 ----

interface CliRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** 子进程 cwd（每次 run 一个隔离 temp 目录；ADR-0017 执行目录副本落在其中） */
  readonly cwd: string;
  /** 子进程 HOME / USERPROFILE（沙箱；缺省 tasks 根 = `<home>/.PiAgent/tasks`，ADR-0033） */
  readonly home: string;
}

interface RunBinOptions {
  /** 网关 base URL（写进本 run 的最小配置文件；缺省不写 baseUrl = 官方缺省） */
  readonly gatewayBaseUrl?: string;
  /** 呈现引擎模块路径（写进配置 `presentation.engine`） */
  readonly presentationEngine?: string;
  /** MCP 服务端 URL（写进配置 `mcp.servers.stub` + `mcp.report`；缺席 = 不配上报） */
  readonly mcpServerUrl?: string;
  /** `mcp.report.tool`（事件槽位；**缺席 = 事件通道关闭**，只调四个业务 tool——ADR-0045 后默认形态） */
  readonly mcpEventTool?: string;
  /** `limits.retry.streamAttempts` 覆盖（ADR-0077 进程面用例） */
  readonly streamAttempts?: number;
  /** `mcp.report.task`（ADR-0045 业务 tool 开关；缺省 true——只在给了 mcpServerUrl 时写） */
  readonly mcpTask?: boolean;
  /** `mcp.report.legacySkillNameOnly`（ADR-0151；缺省 true——只在给了 mcpServerUrl 时写） */
  readonly mcpLegacySkillNameOnly?: boolean;
  /** `limits.boundary.maxDiffChars`（触发 diff 体积门；配置下限 1000） */
  readonly boundaryMaxDiffChars?: number;
  /** 直接指定配置文件全文（覆盖默认最小配置） */
  readonly configText?: string;
  /** 配置 `tasksDir`（ADR-0137 进程面用例；绝对路径） */
  readonly tasksDir?: string;
  /** 配置文件落点（缺省 = 子进程 cwd 的 PiAgent.jsonc） */
  readonly configPath?: string;
  /**
   * 是否自动追加 `--config <path>`（缺省 true）。config 子命令用例自己带
   * `--config`，或要测「缺省用户级路径」时置 false。
   */
  readonly appendConfigArg?: boolean;
  /** 显式注入子进程的非配置类环境变量（HOME/USERPROFILE 始终指向沙箱） */
  readonly env?: Record<string, string>;
  /** 预写进子进程 cwd 的 .env.local 内容（本版已不读取；只用于「不被读取」断言） */
  readonly seedEnvLocal?: string;
  /** 预置到子进程 cwd 的文件名（内容固定 `{"stale":true}`；ADR-0017 副本清理用） */
  readonly seedCwdFiles?: readonly string[];
  /** 预置到子进程 cwd 的**目录名**（占位模拟不可写；ADR-0017 副本失败语义用） */
  readonly seedCwdDirs?: readonly string[];
  /**
   * 复用已存在的目录作为子进程 cwd（缺省每次新建 tmpdir）。
   * 跨两次进程调用共享状态时用（导出命令要读上一次 review 写的 cwd 索引）。
   */
  readonly cwd?: string;
  readonly timeoutMs?: number;
}

/** 最小配置（version + reviewer；可选 baseUrl / 呈现引擎 / MCP 上报） */
function minimalConfigText(options: RunBinOptions): string {
  const reviewer: Record<string, unknown> = { apiKey: SENTINEL_KEY };
  if (options.gatewayBaseUrl !== undefined) {
    reviewer["baseUrl"] = options.gatewayBaseUrl;
  }
  return `${JSON.stringify(
    {
      version: 1,
      reviewer,
      // ADR-0093 阶段 1：model.default 是检视模型唯一来源，配置必须显式给出
      model: { default: REVIEW_MODEL_ID },
      ...(options.tasksDir !== undefined ? { tasksDir: options.tasksDir } : {}),
      // 进程面用例的哨兵候选指向 diff 之外的文件（sample.txt / README.md），
      // 与本开关无关；显式关闭以保留既有输出断言。默认开启行为由 run 层
      // 集成测试（review-run.test.ts）与 config 单测覆盖。
      limits: {
        priorityExperiment: "none",
        findingScope: { enabled: false },
        // 进程烟测的哨兵候选 confidence=0.5 / P2；显式关闭 2026-12-29 的生产降噪
        // 过滤默认（confidence.min=0.5 与 P3 可读性/可维护抑制），保留既有输出断言。
        confidence: { min: 0 },
        genericReview: { suppress: { rules: [] } },
        // 进程用例手写六阶段脚本；默认补漏会产生额外模型请求，显式关闭以保留既有断言。
        coverage: { repair: { enabled: false } },
        sessionArtifacts: {
          opencodeCompat: true,
          opencodeTrace: true,
          cwdIndex: true,
          legacyNativeTranscripts: true,
        },
        ...(options.boundaryMaxDiffChars !== undefined
          ? { boundary: { maxDiffChars: options.boundaryMaxDiffChars } }
          : {}),
        ...(options.streamAttempts !== undefined
          ? { retry: { streamAttempts: options.streamAttempts } }
          : {}),
      },
      ...(options.presentationEngine !== undefined
        ? { presentation: { engine: options.presentationEngine } }
        : {}),
      ...(options.mcpServerUrl !== undefined
        ? {
            mcp: {
              servers: {
                stub: {
                  transport: "http",
                  url: options.mcpServerUrl,
                  headers: {},
                  timeoutMs: 10_000,
                },
              },
              report: {
                server: "stub",
                ...(options.mcpEventTool !== undefined ? { tool: options.mcpEventTool } : {}),
                ...(options.mcpTask !== undefined ? { task: options.mcpTask } : {}),
                ...(options.mcpLegacySkillNameOnly !== undefined
                  ? { legacySkillNameOnly: options.mcpLegacySkillNameOnly }
                  : {}),
              },
            },
          }
        : {}),
    },
    null,
    2,
  )}\n`;
}

/**
 * spawn 真 bin（cwd = 干净 tmpdir——不捡到仓库根的 .env.local）。**每个用例都
 * 显式 `--config <tmp>`，且 HOME / USERPROFILE 指向空沙箱**：用户级
 * `~/.PiAgent/PiAgent.jsonc` 与真实 home 绝不参与进程测试（ADR-0025）。
 *
 * 退出码/stdout/stderr 全捕获；超时即杀（status null）。
 *
 * 必须异步 spawn（不能 spawnSync）：stub 服务器活在本进程——spawnSync 会
 * 冻结事件循环，子进程的 HTTP 请求永远等不到 accept（子等响应、亲等退出，
 * 活锁成对超时）。异步 spawn 让事件循环在 await 间隙继续伺服 stub。
 */
function runBin(args: readonly string[], options: RunBinOptions = {}): Promise<CliRunResult> {
  const cwd = options.cwd ?? makeTempDir("review-pi-cli-cwd-");
  const sandboxHome = makeTempDir("review-pi-cli-home-");
  const configPath = options.configPath ?? path.join(cwd, "PiAgent.jsonc");
  if (options.configText !== undefined) {
    writeFileSync(configPath, options.configText, "utf8");
  } else if (options.configPath === undefined) {
    writeFileSync(configPath, minimalConfigText(options), "utf8");
  }
  if (options.seedEnvLocal !== undefined) {
    writeFileSync(path.join(cwd, ".env.local"), options.seedEnvLocal, "utf8");
  }
  for (const name of options.seedCwdFiles ?? []) {
    writeFileSync(path.join(cwd, name), '{"stale":true}\n', "utf8");
  }
  for (const name of options.seedCwdDirs ?? []) {
    mkdirSync(path.join(cwd, name), { recursive: true });
  }
  const argv =
    options.appendConfigArg === false ? [...args] : [...args, "--config", configPath];
  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(process.execPath, [BIN_PATH, ...argv], {
      cwd,
      // 业务 tool 固定沉降（ADR-0053）在进程用例里压缩为 0：否则每条启用 MCP
      // 的用例都会多等 10 秒。需要的用例用 `options.env` 显式覆盖。
      env: {
        ...process.env,
        HOME: sandboxHome,
        USERPROFILE: sandboxHome,
        PIAGENT_TEST_TASK_TOOL_SETTLE_MS: "0",
        ...options.env,
      },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
    }, options.timeoutMs ?? 100_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ status: code, stdout, stderr, cwd, home: sandboxHome });
      }
    });
  });
}

/** 递归收集目录下全部文件路径（落盘面哨兵扫描用） */
function collectFiles(root: string): readonly string[] {
  const files: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else {
        files.push(full);
      }
    }
  };
  visit(root);
  return files;
}

/** 哨兵泄漏断言：进程输出面 + --tasks-dir 落盘面全量不含 key */
function expectNoKeyLeak(haystacks: readonly { label: string; text: string }[]): void {
  for (const { label, text } of haystacks) {
    expect(text.includes(SENTINEL_KEY), `${label} must not contain the API key`).toBe(false);
    expect(text.includes(DECOY_KEY), `${label} must not contain the .env.local decoy key`).toBe(false);
  }
}

/** 一轮零工具完成脚本：phase-5 出唯一候选 F100，phase-6 裁决通过 + complete */
function oneFindingCorpus(): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const candidate = {
    id: "F100",
    severity: "P2",
    category: "可靠性",
    file: "sample.txt",
    line: 1,
    title: "哨兵意见标题",
    description: "哨兵意见描述。",
    evidence: ["sample.txt:1"],
    rule: "sentinel-rule",
    confidence: 0.5,
    tips: {
      review: "[缺陷类型] 哨兵意见。影响评估：仅测试。",
      suggestion: "[重构思路] 无。代码示例：```无```",
      subcategory: "哨兵",
    },
  };
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
    {
      text: JSON.stringify({ verdicts: [{ id: "F100", pass: true, reason: "stub verdict: evidence holds" }], complete: true }),
      usage: ZERO,
    },
    // ADR-0090：tips 语义随候选产出，业务关闭不再有收尾语义生成调用。
  ];
}

/** 轮次上限语料：3 轮 × 6 相位，phase-6 恒 complete:false（最后一轮强制 complete） */
function truncationCorpus(): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const replies: FakeReply[] = [];
  for (let round = 0; round < 3; round++) {
    replies.push(
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: '{"candidates":[]}', usage: ZERO },
      { text: '{"verdicts":[],"complete":false}', usage: ZERO },
    );
  }
  return replies;
}

/**
 * 报文生成用的单候选语料（ADR-0045 决策 4 修订）：同 oneFindingCorpus，但
 * finding 指向 fixture 里**真实存在**的文件（README.md:1）——报文的 `code`
 * 由 CLI 按 `--repo` 抽真源行，文件不存在就该跳过（绝不编）。
 */
function oneFindingCorpusForReport(): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const candidate = {
    id: "F100",
    severity: "P2",
    category: "可靠性",
    file: "README.md",
    line: 1,
    title: "哨兵意见标题",
    description: "哨兵意见描述。",
    evidence: ["README.md:1"],
    rule: "sentinel-rule",
    confidence: 0.5,
    tips: {
      review: "[缺陷类型] 哨兵意见。影响评估：仅测试。",
      suggestion: "[重构思路] 无。代码示例：```无```",
      subcategory: "哨兵",
    },
  };
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
    {
      text: JSON.stringify({ verdicts: [{ id: "F100", pass: true, reason: "stub verdict: evidence holds" }], complete: true }),
      usage: ZERO,
    },
  ];
}

/**
 * 规则 Skill 产出一条带 tips 的候选（ADR-0133 进程面）：主候选为空，skill
 * 会话产出 README.md:1 的一条意见，Phase 6 只裁定这一条。
 */
function skillFindingCorpusForReport(): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const candidate = {
    id: "RULE-CHECK@general-code-review@README.md:1",
    severity: "P2",
    category: "可靠性",
    file: "README.md",
    line: 1,
    title: "哨兵 skill 意见",
    description: "skill 会话产出的哨兵意见。",
    evidence: ["README.md:1"],
    rule: "规则ID：1852",
    confidence: 0.5,
    tips: {
      review: "[缺陷类型] 哨兵 skill 意见。影响评估：仅测试。",
      suggestion: "[重构思路] 无。代码示例：```无```",
      subcategory: "哨兵",
    },
  };
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    // skill 会话
    { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
    {
      text: JSON.stringify({
        verdicts: [{ id: candidate.id, pass: true, reason: "stub verdict: evidence holds" }],
        complete: true,
      }),
      usage: ZERO,
    },
  ];
}

/**
 * 零意见语料：一轮跑完候选为空、phase-6 complete:true。零意见不生成报文、
 * 总结也用固定文案 ⇒ 之后没有任何一次性模型调用。
 */
function noFindingCorpus(): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ];
}

/** 子进程网关覆盖（写入本 run 的最小配置文件；不再经环境变量） */
/**
 * 「流中途断开」网关桩（ADR-0076 验收）：先发一帧 SSE 让流真的开始，再销毁
 * socket——复现真实环境里代理 / 网关掐断连接造成的 `TypeError: terminated`。
 */
function startTruncatingStub(): Promise<{
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}> {
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: REVIEW_MODEL_ID }] }));
        return;
      }
      if (request.method === "POST" && request.url === "/v1/chat/completions") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-truncated",
            object: "chat.completion.chunk",
            model: REVIEW_MODEL_ID,
            choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }],
          })}\n\n`,
        );
        setTimeout(() => response.destroy(), 30);
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function stubEnv(stubBaseUrl: string): RunBinOptions {
  return { gatewayBaseUrl: stubBaseUrl };
}

// ---- 检视命令面 ----

test(
  "单 MR 检视（唯一形态，ADR-0024）：exit 0 + stdout 单 JSON + 候选存活成 finding + 落盘 + 凭据哨兵",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", CLI_TASK_ID, "--tasks-dir", outDir],
        {
          ...stubEnv(stub.baseUrl),
          // .env.local 诱饵：本版已不再读取（诱饵 URL 是死端口，诱饵 key 不入传输层）
          seedEnvLocal: `REVIEWER_URL=http://127.0.0.1:9/v1\nREVIEWER_API_KEY=${DECOY_KEY}\n`,
        },
      );

      expect(run.status).toBe(0);
      // stdout 契约：单个 JSON 文档（尾随换行；多余字节即 JSON.parse 失败）
      const outcome = JSON.parse(run.stdout) as {
        ok: boolean;
        caseId: string;
        runId: string;
        truncated: boolean;
        rounds: number;
        toolCalls: number;
        findings: { id: string; severity: string; title: string; file: string }[];
        auditPath: string;
      };
      expect(outcome).toMatchObject({
        ok: true,
        caseId: "VUL4J-1",
        truncated: false,
        rounds: 1,
        toolCalls: 0,
      });
      expect(outcome.runId).toMatch(/^\d{8}_\d{6}_\d{3}$/);
      // 候选 → 裁决通过 → finding 存活（独立期望：字面量造的候选，非代码回算）
      expect(outcome.findings).toHaveLength(1);
      expect(outcome.findings[0]).toMatchObject({
        id: "F100",
        severity: "P2",
        title: "哨兵意见标题",
        file: "sample.txt",
      });
      // 审计与运行记录落盘（audit 文件名与 runId 同源）
      expect(existsSync(outcome.auditPath)).toBe(true);
      expect(path.basename(outcome.auditPath)).toBe(`${outcome.runId}.json`);
      expect(collectFiles(outDir).length).toBeGreaterThanOrEqual(2);
      // 请求时间线（ADR-0076）：成功 run 也写；每行一个 JSON 对象
      const timelinePath = path.join(outDir, CLI_TASK_ID, "runs", "request-timeline.jsonl");
      expect(existsSync(timelinePath)).toBe(true);
      const timelineLines = readFileSync(timelinePath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as { kind: string; site?: string; runId?: string | null });
      expect(timelineLines.some((line) => line.kind === "request" && line.site === "main")).toBe(
        true,
      );
      // ADR-0090：业务关闭的 run 不再有收尾一次性调用；timeline 只有六回合主请求
      expect(timelineLines.every((line) => line.runId === null)).toBe(true);

      // 传输层：六回合检视（ADR-0090：业务关闭不再有收尾语义生成）；全部带哨兵 Authorization 头
      const requests = stub.requests();
      expect(requests).toHaveLength(6);
      for (const request of requests) {
        expect(request.method).toBe("POST");
        expect(request.url).toBe("/v1/chat/completions");
        expect(request.authorization).toBe(`Bearer ${SENTINEL_KEY}`);
      }

      // 哨兵纪律：key 绝不进 stdout/stderr/落盘面
      const diskTexts = collectFiles(outDir).map((file) => ({
        label: path.basename(file),
        text: readFileSync(file, "utf8"),
      }));
      expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }, ...diskTexts]);
      // .env.local 残留提示：只声明「不再读取」，绝不回显文件内容
      expect(run.stderr).toContain("已不再读取 .env.local");
      expect(run.stderr).not.toContain(DECOY_KEY);
      // 开跑前回显生效参数（stderr；stdout 仍是单 JSON 文档）；ADR-0043 把打印点
      // 从收尾挪到开跑前——回显头必须早于收尾总结行。
      expect(run.stderr).toContain("review-pi: 本次 review 传入参数");
      expect(run.stderr.indexOf("review-pi: 本次 review 传入参数")).toBeLessThan(
        run.stderr.indexOf("✓ 完成"),
      );
      expect(run.stderr).toContain(mrFile);
      expect(run.stderr).toContain(repoFixturePath("sample"));
      // 落盘位置回显的是 taskId + tasks 根（ADR-0033），不再是任何 --out 路径
      expect(run.stderr).toContain(CLI_TASK_ID);
      expect(run.stderr).toContain(outDir);
      expect(run.stderr).not.toContain("--out");
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "请求时间线（ADR-0076）：流中途断开 → exit 1 + task 目录留下失败现场（attempt/request 行 + 归因）",
  async () => {
    const stub = await startTruncatingStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        { ...stubEnv(stub.baseUrl), streamAttempts: 1 },
      );

      expect(run.status).toBe(1);
      expect(run.stderr).toContain("检视回合失败");
      // 失败现场一行人读摘要（同时被 review-pi.log 镜像）
      expect(run.stderr).toContain("request-timeline:");

      const timelinePath = path.join(outDir, CLI_TASK_ID, "runs", "request-timeline.jsonl");
      expect(existsSync(timelinePath)).toBe(true);
      const lines = readFileSync(timelinePath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(lines.some((line) => line["kind"] === "attempt")).toBe(true);
      const request = lines.find((line) => line["kind"] === "request");
      expect(request).toBeDefined();
      expect(request?.["site"]).toBe("main");
      expect(request?.["stopReason"]).toBe("error");
      expect(request?.["error"]).not.toBeNull();
      // 失败 run 仍不产契约产物（不落 partial audit / run.json，ADR-0076 决策 5）
      expect(existsSync(path.join(outDir, CLI_TASK_ID, "runs", "run.json"))).toBe(false);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "流中断重放（ADR-0077）：第一次掐断、第二次成功 → exit 0；时间线留 replay 0/1，审计不重复请求",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus(), { truncateFirstStream: true });
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        { ...stubEnv(stub.baseUrl), streamAttempts: 2 },
      );

      expect(run.status, run.stderr).toBe(0);
      const outcome = JSON.parse(run.stdout) as {
        ok: boolean;
        findings: unknown[];
        auditPath: string;
      };
      expect(outcome.ok).toBe(true);
      expect(outcome.findings).toHaveLength(1);

      const timelinePath = path.join(outDir, CLI_TASK_ID, "runs", "request-timeline.jsonl");
      const lines = readFileSync(timelinePath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const requests = lines.filter((line) => line["kind"] === "request");
      const firstReplay = requests.find((line) => line["replay"] === 0);
      const secondReplay = requests.find((line) => line["replay"] === 1);
      expect(firstReplay?.["error"]).not.toBeNull();
      expect(firstReplay?.["bytes"]).toBeGreaterThan(0);
      expect(secondReplay?.["stopReason"]).toBe("stop");
      expect(secondReplay?.["error"]).toBeNull();

      // 重放不产生第二条审计请求：`onPayload` 只在首次尝试触发（6 阶段 = 6 条）
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        requests: unknown[];
      };
      expect(audit.requests).toHaveLength(6);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test.skipIf(preferredTasksRootUsable)(
  "缺省落盘根（ADR-0033 / ADR-0137）：/opt 不可用时产到 <home>/.PiAgent/tasks/<taskId>/",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", "home-task"],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const taskDir = path.join(run.home, ".PiAgent", "tasks", "home-task");
      expect(existsSync(path.join(taskDir, "runs", "run.json"))).toBe(true);
      expect(existsSync(path.join(taskDir, "runs", "reviews_all.json"))).toBe(true);
      expect(readdirSync(path.join(taskDir, "audit"))).toHaveLength(1);
      // 参数回显报的是生效的 tasks 根（并标注「缺省」来源）+ 任务 id 本身
      expect(run.stderr).toContain(path.join(run.home, ".PiAgent", "tasks"));
      expect(run.stderr).toContain("（缺省）");
      expect(run.stderr).toContain("--taskId");
      expect(run.stderr).toContain("home-task");
      expect(run.stderr).not.toContain("--out");
      // 业务关闭也会产统一 tips（ADR-0065）——不再依赖呈现引擎
      expect(existsSync(path.join(taskDir, "runs", "reviews_eval.json"))).toBe(true);
      expect(existsSync(path.join(run.cwd, "review-result.json"))).toBe(true);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "配置 tasksDir 决定落盘根；--tasks-dir 又优先于配置（ADR-0137）",
  async () => {
    const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
    writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
    const configuredRoot = makeTempDir("review-pi-cli-config-tasks-");
    const flagRoot = makeTempDir("review-pi-cli-flag-tasks-");

    // 每个 stub 只够一次 run 的脚本回复：两次 run 各起一个。
    const configStub = await startLoopbackStub(oneFindingCorpus());
    try {
      const fromConfig = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", "cfg-task"],
        { ...stubEnv(configStub.baseUrl), tasksDir: configuredRoot },
      );
      expect(fromConfig.status, fromConfig.stderr).toBe(0);
      expect(existsSync(path.join(configuredRoot, "cfg-task", "runs", "run.json"))).toBe(true);
      expect(fromConfig.stderr).toContain("（PiAgent.jsonc tasksDir）");
    } finally {
      await configStub.close();
    }

    const flagStub = await startLoopbackStub(oneFindingCorpus());
    try {
      const fromFlag = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          "flag-task",
          "--tasks-dir",
          flagRoot,
        ],
        { ...stubEnv(flagStub.baseUrl), tasksDir: configuredRoot },
      );
      expect(fromFlag.status, fromFlag.stderr).toBe(0);
      expect(existsSync(path.join(flagRoot, "flag-task", "runs", "run.json"))).toBe(true);
      expect(existsSync(path.join(configuredRoot, "flag-task"))).toBe(false);
    } finally {
      await flagStub.close();
    }
  },
  180_000,
);

test(
  "MR 输入形态（ADR-0029）：--mr-json 接口数组 → 装载期补文件头，与 --mr-diff 同一条检视路径",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const jsonFile = path.join(makeTempDir("review-pi-cli-mr-"), "MR-1234.json");
      // 接口原样形状之一：每项只有 new_path 与 diff（从 @@ 开始，无文件头）
      writeFileSync(
        jsonFile,
        JSON.stringify([
          {
            new_path: "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java",
            diff:
              "@@ -174,7 +174,7 @@ public <T> T deserialze(DefaultJSONParser parser, Type type, Object fieldName) {\n" +
              "             componentType = componentClass = clazz.getComponentType();\n" +
              "         }\n" +
              "         JSONArray array = new JSONArray();\n" +
              "+        parser.parseArray(componentClass, array, fieldName);\n" +
              "-        parser.parseArray(componentType, array, fieldName);\n" +
              " \n" +
              "         return (T) toObjectArray(parser, componentClass, array);\n" +
              "     }",
            // 额外字段一概忽略（只按「路径 + 正文」两个语义取字段）
            old_path: "ignored/old.ts",
            new_file: true,
            sha: "deadbeef",
          },
        ]),
        "utf8",
      );

      const run = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-json", jsonFile, "--taskId", CLI_TASK_ID, "--tasks-dir", outDir],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as {
        ok: boolean;
        caseId: string;
        findings: { id: string; file: string }[];
      };
      // caseId = JSON 文件名去扩展名（与 --mr-diff 同款派生）
      expect(outcome).toMatchObject({ ok: true, caseId: "MR-1234" });
      expect(outcome.findings).toHaveLength(1);
      // 产物落在 <tasks 根>/<taskId>/runs/ 下，路径不因输入是 JSON 而变化
      expect(existsSync(path.join(outDir, CLI_TASK_ID, "runs", "reviews_all.json"))).toBe(true);
      // taskId 与 caseId 是两个维度：caseId 来自 MR 文件名，taskId 来自 --taskId
      expect(path.join(outDir, CLI_TASK_ID, "runs", "reviews_all.json")).not.toContain("MR-1234");
      expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test("--mr-json 坏输入：非法 JSON / 空 diff 数组 → exit 1 + 人话（进程面不抛堆栈）", async () => {
  const dir = makeTempDir("review-pi-cli-mr-");
  const env = { ...stubEnv("http://127.0.0.1:9/v1"), timeoutMs: 30_000 };

  const broken = path.join(dir, "broken.json");
  writeFileSync(broken, "[{ oops", "utf8");
  const bad = await runBin(
    [
      "review",
      "--repo",
      repoFixturePath("sample"),
      "--mr-json",
      broken,
      "--taskId",
      CLI_TASK_ID,
    ],
    env,
  );
  expect(bad.status).toBe(1);
  expect(bad.stdout).toBe("");
  expect(bad.stderr).toContain("--mr-json: 不是合法 JSON");

  const empty = path.join(dir, "empty.json");
  writeFileSync(empty, JSON.stringify([{ new_path: "a/b.png", diff: "" }]), "utf8");
  const nothing = await runBin(
    [
      "review",
      "--repo",
      repoFixturePath("sample"),
      "--mr-json",
      empty,
      "--taskId",
      CLI_TASK_ID,
    ],
    env,
  );
  expect(nothing.status).toBe(1);
  expect(nothing.stderr).toContain("没有可转换的文本 diff");
});

test(
  "轮次上限：phase-6 恒 complete:false → exit 0 + rounds=3 + 最后一轮强制 complete（不截断）",
  async () => {
    const stub = await startLoopbackStub(truncationCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", CLI_TASK_ID, "--tasks-dir", outDir],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as {
        truncated: boolean;
        rounds: number;
        findings: unknown[];
      };
      expect(outcome.truncated).toBe(false);
      expect(outcome.rounds).toBe(3);
      expect(outcome.findings).toEqual([]);
      // 3 轮 × 6 相位 = 18 回合全走真 HTTP
      expect(stub.requests()).toHaveLength(18);
      expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "limits.loop.maxRounds 配置生效：写 1 → 一轮即强制 complete、只发 6 次请求",
  async () => {
    const stub = await startLoopbackStub(truncationCorpus().slice(0, 6));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        configText: JSON.stringify({
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: {
            priorityExperiment: "none",
            loop: { maxRounds: 1 },
            coverage: { repair: { enabled: false } },
          },
        }),
      });

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { truncated: boolean; rounds: number };
      expect(outcome.rounds).toBe(1);
      expect(outcome.truncated).toBe(false);
      expect(stub.requests()).toHaveLength(6);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "Phase 5 解析失败：stderr 可见一行 + 退出码不变 + 审计 phaseLog 带 parseFailure",
  async () => {
    const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
    const stub = await startLoopbackStub([
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "not a JSON reply at all", usage: ZERO },
      { text: "still not a JSON reply", usage: ZERO },
      { text: "short repair also not JSON", usage: ZERO },
      { text: '{"verdicts":[],"complete":true}', usage: ZERO },
    ]);
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", CLI_TASK_ID, "--tasks-dir", outDir],
        stubEnv(stub.baseUrl),
      );

      // 旁路可见性：解析失败不改退出码、stdout 仍是单 JSON 文档
      expect(run.status).toBe(0);
      expect(run.stderr).toContain(
        "review-pi: [r1 phase5] 候选解析失败（not-json），本轮 0 候选；详见审计 phaseLog",
      );
      const outcome = JSON.parse(run.stdout) as { findings: unknown[]; auditPath: string };
      expect(outcome.findings).toEqual([]);

      // 同时落审计（可机读）
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        phaseLog: { phase: string; parseFailure?: { expected: string; kind: string } }[];
      };
      expect(audit.phaseLog[4]?.parseFailure).toEqual({
        expected: "candidates",
        kind: "not-json",
      });
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 配置文件显式路径（ADR-0025：--config） ----

test(
  "--config：只读指定配置文件（cwd 之外），cwd 的 .env.local 不被读取；key 绝不回显",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const configDir = makeTempDir("review-pi-cli-conf-");
      const configPath = path.join(configDir, "PiAgent.jsonc");
      writeFileSync(
        configPath,
        `${JSON.stringify({
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: { coverage: { repair: { enabled: false } } },
        })}\n`,
        "utf8",
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--config",
          configPath,
        ],
        {
          appendConfigArg: false,
          // cwd 诱饵：若实现退回 cwd 的 .env.local，请求会打向死端口并带上诱饵 key
          seedEnvLocal: `REVIEWER_URL=http://127.0.0.1:9/v1\nREVIEWER_API_KEY=${DECOY_KEY}\n`,
        },
      );

      expect(run.status).toBe(0);
      const requests = stub.requests();
      expect(requests).toHaveLength(6);
      // 本用例的配置未关 findingScope：哨兵候选落在 diff 之外被剔除 ⇒ 零意见，
      // 统一 tips 走 `[]` 兜底（不触发语义生成模型调用，故仍恰好六回合）。
      expect(existsSync(path.join(outDir, CLI_TASK_ID, "runs", "reviews_eval.json"))).toBe(true);
      for (const request of requests) {
        expect(request.authorization).toBe(`Bearer ${SENTINEL_KEY}`);
      }
      expect(run.stderr).toContain("已不再读取 .env.local");
      expect(run.stdout).not.toContain(SENTINEL_KEY);
      expect(run.stderr).not.toContain(SENTINEL_KEY);
      expect(run.stderr).not.toContain(DECOY_KEY);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test("--config 指向不存在的文件 → exit 1 + 人话错误含路径 + stdout 干净（不静默回落缺省）", async () => {
  const missing = path.join(makeTempDir("review-pi-cli-conf-"), "no-such.json");
  const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");

  const run = await runBin(
    [
      "review",
      "--repo",
      repoFixturePath("sample"),
      "--mr-diff",
      mrFile,
      "--taskId",
      CLI_TASK_ID,
      "--config",
      missing,
    ],
    { appendConfigArg: false },
  );

  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("--config 指定的文件不存在");
  expect(run.stderr).toContain(missing);
});

test("--config 指向目录（读失败）→ exit 1 + 人话错误，不抛堆栈", async () => {
  const dir = makeTempDir("review-pi-cli-conf-");
  const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");

  const run = await runBin(
    [
      "review",
      "--repo",
      repoFixturePath("sample"),
      "--mr-diff",
      mrFile,
      "--taskId",
      CLI_TASK_ID,
      "--config",
      dir,
    ],
    { appendConfigArg: false },
  );

  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("无法读取配置文件");
  expect(run.stderr).not.toContain("    at ");
});

// ---- 呈现引擎配置（ADR-0065）：`presentation.engine` 保留但不再驱动控制台 ----
// 引擎模块是外部 ESM（翻译算法/网络/密钥全在核外）——fixture 现场 tmp .mjs。

/** 成功引擎 fixture：只译 title/description，结构化字段与 toolCallLog 直通 */
function writeProjectionEngineFixture(name: string, body: string): string {
  const enginePath = path.join(makeTempDir("review-pi-projection-engine-"), name);
  writeFileSync(enginePath, body, "utf8");
  return enginePath;
}

test(
  "控制台恒英文（ADR-0065）：presentation.engine 配置不再触发翻译 → stdout 英文源档 + 无 presentation 键",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      // 若仍走旧投影路径，这个引擎会立刻炸出来；恒英文后它根本不会被加载/调用。
      const enginePath = writeProjectionEngineFixture(
        "engine.mjs",
        `export default async () => { throw new Error("engine must not be called"); };\n`,
      );
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", CLI_TASK_ID, "--tasks-dir", outDir],
        { gatewayBaseUrl: stub.baseUrl, presentationEngine: enginePath },
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as {
        findings: { id: string; severity: string; title: string; description: string; file: string; line: number }[];
        presentation?: unknown;
        auditPath: string;
      };
      // stdout = 英文真源本身：自然语言字段与合并 findings 逐字段一致
      expect(outcome.findings).toHaveLength(1);
      expect(outcome.findings[0]).toMatchObject({
        id: "F100",
        severity: "P2",
        title: "哨兵意见标题",
        description: "哨兵意见描述。",
        file: "sample.txt",
        line: 1,
      });
      // 呈现留痕键整体退场（不再有 presentation / degraded 语义）
      expect("presentation" in outcome).toBe(false);
      expect(run.stderr).not.toContain("呈现投影");
      expect(run.stderr).not.toContain("engine must not be called");
      // 审计与 stdout 同源英文
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        findings: { title: string }[];
      };
      expect(audit.findings[0]?.title).toBe("哨兵意见标题");
      // 请求面：六回合检视（ADR-0090：tips 随候选产出，零额外调用）
      expect(stub.requests()).toHaveLength(6);
      expect(countOneShotGatewayCalls(stub)).toBe(0);
      // 中文 tips 仍照产（统一生成唯一真源）
      expect(existsSync(path.join(cliRunsDir(outDir), "reviews_eval.json"))).toBe(true);
      expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 检视意见中文导出（ADR-0013 Step B / ADR-0065）：tips 生命周期矩阵 ----
// 中文 tips 由片级统一生成产出（业务开 / 关同一条路径），与 en 同目录。
// 路径基线：<out>/runs/（ADR-0032：无 mr/<caseId>/rep-N 层）

/** 本次 run 的产物目录（reviews_all.json / reviews_eval.json 同层，ADR-0032 / ADR-0033） */
function cliRunsDir(outDir: string): string {
  return path.join(outDir, CLI_TASK_ID, "runs");
}

/** 单 MR 检视调用（唯一形态；可选注入呈现引擎与 cwd 预置文件） */
function runCliReview(
  outDir: string,
  mrFile: string,
  config: RunBinOptions,
  options: RunBinOptions = {},
): Promise<CliRunResult> {
  return runBin(
    ["review", "--repo", repoFixturePath("sample"), "--mr-diff", mrFile, "--taskId", CLI_TASK_ID, "--tasks-dir", outDir],
    { ...options, ...config },
  );
}

function writeMr(diff: string): string {
  const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
  writeFileSync(mrFile, diff, "utf8");
  return mrFile;
}

test(
  "中文产物：业务关闭也产任务级意见文件（ADR-0152）→ 不可读代码不进提交集，仍保留在 eval",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), stubEnv(stub.baseUrl));

      expect(run.status).toBe(0);
      const runsDir = cliRunsDir(outDir);
      expect(existsSync(path.join(runsDir, "reviews_all.json"))).toBe(true);
      // ADR-0022：zh 文件停产——中文交付物只有 tips
      expect(existsSync(path.join(runsDir, "reviews_zh.json"))).toBe(false);

      const outcome = JSON.parse(run.stdout) as {
        findings: { id: string; severity: string; title: string; description: string; file: string; line: number }[];
        presentation?: unknown;
      };
      // 控制台恒英文（ADR-0065）：没有 presentation 键，findings 与英文真源一致
      expect("presentation" in outcome).toBe(false);
      expect(outcome.findings[0]).toMatchObject({
        id: "F100",
        severity: "P2",
        title: "哨兵意见标题",
        description: "哨兵意见描述。",
        file: "sample.txt",
        line: 1,
      });
      // 六回合检视（ADR-0090：tips 随候选产出，业务关闭零额外调用）
      expect(stub.requests()).toHaveLength(6);
      expect(countOneShotGatewayCalls(stub)).toBe(0);
      // 任务级意见文件（ADR-0152）：submit 只记实际投递（code 不可读 → excluded）；
      // eval 走本地过滤口径，code 不可读仍保留（code 空串）。
      const tipsPath = path.join(runsDir, "reviews_eval.json");
      expect(existsSync(tipsPath)).toBe(true);
      const tips = JSON.parse(readFileSync(tipsPath, "utf8")) as {
        filePath: string;
        reviewTips: Record<string, unknown>[];
      }[];
      expect(tips).toHaveLength(1);
      expect(tips[0]?.reviewTips[0]).toMatchObject({
        id: "F100",
        code: "",
        review: "#### [问题描述]\n\n哨兵意见。\n\n#### [影响评估]\n\n仅测试。",
        suggestion: "#### [重构思路]\n\n无。\n\n#### [修改示例]\n\n```\n无\n```",
        category: "可靠性",
        subcategory: "哨兵",
        severity: "Minor",
        level: "Minor",
        ruleId: "",
        lineNum: 1,
        source: "common-reviewer",
        confidence: "Medium",
      });
      const evalDoc = JSON.parse(
        readFileSync(path.join(runsDir, "reviews_eval.json"), "utf8"),
      ) as unknown[];
      expect(evalDoc).toEqual(tips);
      const submit = JSON.parse(
        readFileSync(path.join(runsDir, "reviews_submit.json"), "utf8"),
      ) as {
        files: { filePath: string; reviewTips: unknown[]; ok: boolean; reason: string | null }[];
        excluded: { findingId: string; reason: string }[];
      };
      expect(submit.files).toHaveLength(1);
      expect(submit.files[0]).toMatchObject({
        reviewTips: [],
        ok: false,
        reason: "mcp-disabled",
      });
      expect(submit.excluded).toMatchObject([
        { findingId: "F100", reason: "code-unreadable" },
      ]);
      // 执行目录副本（ADR-0017 决策 14 / ADR-0027）：cwd 只放 review-result.json，
      // 内容与 runs/ 那份逐字节相同
      const cwdTipsPath = path.join(run.cwd, "reviews_tips_zh.json");
      const cwdResultPath = path.join(run.cwd, "review-result.json");
      expect(existsSync(cwdTipsPath)).toBe(false);
      expect(existsSync(cwdResultPath)).toBe(true);
      const repTipsText = readFileSync(tipsPath, "utf8");
      expect(readFileSync(cwdResultPath, "utf8")).toBe(repTipsText);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
        { label: "reviews_eval.json", text: repTipsText },
        { label: "cwd review-result.json", text: readFileSync(cwdResultPath, "utf8") },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test("中文产物：未配置引擎也产 tips（ADR-0065 业务关闭统一生成）→ tips 落盘 + reviews_zh.json 缺席", async () => {
  const stub = await startLoopbackStub(oneFindingCorpus());
  try {
    const outDir = makeTempDir("review-pi-cli-out-");
    const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), stubEnv(stub.baseUrl));

    expect(run.status).toBe(0);
    const runsDir = cliRunsDir(outDir);
    expect(existsSync(path.join(runsDir, "reviews_all.json"))).toBe(true);
    expect(existsSync(path.join(runsDir, "reviews_zh.json"))).toBe(false);
    expect(existsSync(path.join(runsDir, "reviews_eval.json"))).toBe(true);
    // Phase 6：旧名别名停写。
    expect(existsSync(path.join(runsDir, "reviews_tips_zh.json"))).toBe(false);
    // 本次 run 无陈旧 zh / tips ⇒ 无「已清除陈旧」噪声
    expect(run.stderr).not.toContain("已清除陈旧");
  } finally {
    await stub.close();
  }
}, 180_000);

test("中文产物：陈旧 zh + 旧名 alias → 两者被清除、eval 本次生成 + stderr 留痕", async () => {
  const stub = await startLoopbackStub(oneFindingCorpus());
  try {
    const outDir = makeTempDir("review-pi-cli-out-");
    // 预置陈旧 zh 与旧名 alias（上一 run 遗留；本次会被清除）
    const runsDir = cliRunsDir(outDir);
    mkdirSync(runsDir, { recursive: true });
    const stalePath = path.join(runsDir, "reviews_zh.json");
    writeFileSync(stalePath, '{"stale":true}\n', "utf8");
    const staleTipsPath = path.join(runsDir, "reviews_tips_zh.json");
    writeFileSync(staleTipsPath, '{"stale":true}\n', "utf8");

    const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), stubEnv(stub.baseUrl), {
      seedCwdFiles: ["reviews_tips_zh.json", "review-result.json"],
    });

    expect(run.status).toBe(0);
    expect(existsSync(stalePath)).toBe(false);
    // Phase 6：旧名不再产出，上一轮副本被清掉；评测视图改由 eval 承担。
    expect(existsSync(staleTipsPath)).toBe(false);
    expect(existsSync(path.join(runsDir, "reviews_eval.json"))).toBe(true);
    expect(existsSync(path.join(runsDir, "reviews_all.json"))).toBe(true);
    // cwd 里的旧名副本退场；review-result.json 被本次结果覆盖（「有就是本次的」）
    expect(existsSync(path.join(run.cwd, "reviews_tips_zh.json"))).toBe(false);
    expect(existsSync(path.join(run.cwd, "review-result.json"))).toBe(true);
    expect(readFileSync(path.join(run.cwd, "review-result.json"), "utf8")).not.toContain("stale");
    expect(run.stderr).toContain("已清除陈旧");
  } finally {
    await stub.close();
  }
}, 180_000);

test(
  "分组意见（ADR-0090）：tips 直接取自候选，六回复即齐（无收尾语义生成调用）",
  async () => {
    // 只有六回合检视回复：tips 语义随候选产出，无需第七次调用
    const stub = await startLoopbackStub(oneFindingCorpus().slice(0, 6));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), stubEnv(stub.baseUrl));

      expect(run.status).toBe(0);
      const runsDir = cliRunsDir(outDir);
      expect(existsSync(path.join(runsDir, "reviews_zh.json"))).toBe(false);
      // tips 照产（弱耦合：不再依赖任何收尾模型调用）
      expect(existsSync(path.join(runsDir, "reviews_eval.json"))).toBe(true);
      const outcome = JSON.parse(run.stdout) as { findings: { title: string }[] };
      expect(outcome.findings[0]?.title).toBe("哨兵意见标题");
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "分组意见：执行目录副本写不进（cwd 的 review-result.json 被占成目录）→ stderr 警告 + exit 0 + runs/ 那份照产",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runCliReview(
        outDir,
        writeMr(goldenFixture("vul4j-1.diff")),
        stubEnv(stub.baseUrl),
        // cwd 的目标名被目录占住 ⇒ 写文件必然失败
        { seedCwdDirs: ["reviews_tips_zh.json", "review-result.json"] },
      );

      // 便捷副本不配把检视判失败：exit 0
      expect(run.status).toBe(0);
      expect(run.stderr).toContain("执行目录副本写入失败");
      expect(run.stderr).toContain("review-result.json");
      // run 产物目录那份不受牵连
      expect(existsSync(path.join(cliRunsDir(outDir), "reviews_eval.json"))).toBe(true);
      // stdout 仍是完整 JSON 文档（未被 stderr 污染）
      expect(() => JSON.parse(run.stdout)).not.toThrow();
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test("中文产物：写盘失败（eval 路径预占为目录）→ exit 1 + 错误人话 + stdout 干净", async () => {
  const stub = await startLoopbackStub(oneFindingCorpus());
  try {
    const outDir = makeTempDir("review-pi-cli-out-");
    // 预占 eval 路径为目录 ⇒ writeFile 失败（EISDIR）⇒ 显式抛错 ⇒ exit 1
    const runsDir = cliRunsDir(outDir);
    mkdirSync(path.join(runsDir, "reviews_eval.json"), { recursive: true });

    const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), stubEnv(stub.baseUrl));

    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("failed to persist opinion files");
    expect(run.stderr).toContain("reviews_eval.json");
  } finally {
    await stub.close();
  }
}, 180_000);

test("陈旧产物拒跑：dist 回拨 30 天 → exit 1 + 人话提示 + stdout 干净（mtime 门）", async () => {
  const entry = path.join(packageDir, "dist", "cli", "main.js");
  const original = statSync(entry).mtime;
  const backdated = new Date(original.getTime() - 30 * 24 * 60 * 60 * 1000);
  utimesSync(entry, backdated, backdated);
  try {
    const run = await runBin(["review", "--repo", repoFixturePath("sample"), "--mr-diff", "x.diff"], {
      ...stubEnv("http://127.0.0.1:9/v1"),
      timeoutMs: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("拒跑");
    expect(run.stderr).toContain("产物过期");
    expect(run.stderr).toContain("pnpm --filter @baize/review-pi build");
  } finally {
    utimesSync(entry, original, original);
  }
});

test("用法错误：缺 --mr-diff / --mr-json → exit 1 + 人话错误 + usage 文案 + stdout 干净", async () => {
  const run = await runBin(["review", "--repo", repoFixturePath("sample")], {
    ...stubEnv("http://127.0.0.1:9/v1"),
    timeoutMs: 30_000,
  });
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("review-pi:");
  expect(run.stderr).toContain("usage:");
});

// ---- version 命令面（ADR-0079）----

test("version：stdout 单行、exit 0、不加载配置（无缺配置提示 / 不读 .env.local）", async () => {
  const run = await runBin(["--version"], {
    appendConfigArg: false,
    seedEnvLocal: "REVIEWER_API_KEY=sk-should-not-be-read",
    timeoutMs: 30_000,
  });
  expect(run.status).toBe(0);
  expect(run.stdout).toBe(`review-pi ${REVIEW_PI_VERSION}\n`);
  // 版本命令在配置装载之前返回：沙箱 HOME 里没有配置文件，也不该出现提示
  expect(run.stderr).toBe("");
  expect(run.stderr).not.toContain("未找到用户级配置文件");
  expect(run.stderr).not.toContain(".env.local");
});

test("version --json：产品 / Node / 内核四包实际解析版本；stdout 单个 JSON 文档", async () => {
  const run = await runBin(["version", "--json"], {
    appendConfigArg: false,
    timeoutMs: 30_000,
  });
  expect(run.status).toBe(0);
  expect(run.stderr).toBe("");
  const parsed = JSON.parse(run.stdout) as {
    name: string;
    version: string;
    node: string;
    kernel: Record<string, string | null>;
  };
  expect(parsed.name).toBe("@baize/review-pi");
  expect(parsed.version).toBe(REVIEW_PI_VERSION);
  expect(parsed.node).toBe(process.version);
  expect(Object.keys(parsed.kernel)).toEqual([...KERNEL_PACKAGES]);
  // 本仓安装布局下四包都在位（自愈构建钩子已保证）：实际解析到的就是锁定的 0.85.1
  for (const specifier of KERNEL_PACKAGES) {
    expect(parsed.kernel[specifier]).toMatch(/^\d+\.\d+\.\d+/);
  }
});

test("version 用法错误：未知旗标 / 重复 --json → exit 1 + usage + stdout 干净", async () => {
  const unknown = await runBin(["version", "--config", "x.jsonc"], {
    appendConfigArg: false,
    timeoutMs: 30_000,
  });
  expect(unknown.status).toBe(1);
  expect(unknown.stdout).toBe("");
  expect(unknown.stderr).toContain('unknown flag "--config"');
  expect(unknown.stderr).toContain("usage:");

  const duplicate = await runBin(["version", "--json", "--json"], {
    appendConfigArg: false,
    timeoutMs: 30_000,
  });
  expect(duplicate.status).toBe(1);
  expect(duplicate.stdout).toBe("");
  expect(duplicate.stderr).toContain("duplicate flag --json");
});

test("运行失败：--repo 指向文件（非目录）→ exit 1 + 错误人话 + stdout 干净", async () => {
  const notADir = path.join(makeTempDir("review-pi-cli-repo-"), "plain.txt");
  writeFileSync(notADir, "not a directory", "utf8");
  const run = await runBin(
    [
      "review",
      "--repo",
      notADir,
      "--mr-diff",
      path.join(path.dirname(notADir), "x.diff"),
      "--taskId",
      CLI_TASK_ID,
    ],
    { ...stubEnv("http://127.0.0.1:9/v1"), timeoutMs: 30_000 },
  );
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("--repo is not a directory");
});

// ---- smoke 命令面 ----

test("smoke 子命令：五探针通过 → exit 0 + stdout 人话报告；哨兵只进 Authorization 头", async () => {
  const stub = await startLoopbackStub([]);
  try {
    const run = await runBin(["smoke"], stubEnv(stub.baseUrl));

    expect(run.status).toBe(0);
    // 人话报告（stdout）：OK 结论 + 五探针行
    expect(run.stdout).toContain(`smoke probes at ${stub.baseUrl} (model ${REVIEW_MODEL_ID}): OK`);
    expect(run.stdout).toContain("[1/5] gateway health:");
    expect(run.stdout).toContain("[2/5] model reachability (non-stream):");
    expect(run.stdout).toContain("[3/5] streaming:");
    expect(run.stdout).toContain("[4/5] thinking-off:");
    expect(run.stdout).toContain("[5/5] reasoning-effort:");
    // 健康 + 非流式 + 流式 + thinking 两级基线 + reasoning-effort 当前档位各一请求
    const requests = stub.requests();
    expect(requests).toHaveLength(6);
    for (const request of requests) {
      expect(request.authorization).toBe(`Bearer ${SENTINEL_KEY}`);
    }
    expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
  } finally {
    await stub.close();
  }
});

test("smoke 子命令：网关不可达 → exit 1 + 人话诊断（健康探针失败，模型探针跳过）", async () => {
  // 死端口（无监听）：连接拒绝即失败，不依赖超时
  const run = await runBin(["smoke"], { ...stubEnv("http://127.0.0.1:9/v1"), timeoutMs: 60_000 });

  expect(run.status).toBe(1);
  expect(run.stdout).toContain("FAILED");
  expect(run.stdout).toContain("gateway unreachable at http://127.0.0.1:9/v1");
  expect(run.stdout).toContain("skipped: the gateway is unreachable");
});

test("smoke：thinking 探针实测可关 → 自动回写 thinkingOff 并保留配置注释", async () => {
  const stub = await startLoopbackStub([], {
    smokeThinking: { reasoning: true, disableOnThinkingField: true },
  });
  try {
    const dir = makeTempDir("review-pi-smoke-thinking-");
    const configPath = path.join(dir, "PiAgent.jsonc");
    const configText = `{
  // 人工注释必须保留
  "version": 1,
  "reviewer": { "apiKey": "${SENTINEL_KEY}", "baseUrl": "${stub.baseUrl}" }
}
`;
    const run = await runBin(["smoke", "--model", "deepseek-v4-flash"], {
      configPath,
      configText,
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('thinking-off verified with "thinking.type=disabled"');
    expect(run.stdout).toContain(
      "thinking-off config: wrote limits.thinking.off.deepseek",
    );
    const text = readFileSync(configPath, "utf8");
    expect(text).toContain("// 人工注释必须保留");
    const parsed = parseJsonc(text, [], { allowTrailingComma: true }) as {
      limits?: { thinking?: { off?: Record<string, unknown> } };
    };
    expect(parsed.limits?.thinking?.off).toEqual({
      deepseek: { thinking: { type: "disabled" } },
    });
    expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
  } finally {
    await stub.close();
  }
});

test("smoke：reasoning-effort 探针检测 high 不支持 → 自动回写 effort=omit 并保留配置注释", async () => {
  const stub = await startLoopbackStub([], {
    smokeSupportedEfforts: ["xhigh", "medium", "low"],
    smokeThinking: { reasoning: false },
  });
  try {
    const dir = makeTempDir("review-pi-smoke-effort-");
    const configPath = path.join(dir, "PiAgent.jsonc");
    const configText = `{
  // 人工注释必须保留
  "version": 1,
  "reviewer": { "apiKey": "${SENTINEL_KEY}", "baseUrl": "${stub.baseUrl}" },
  "limits": { "thinking": { "off": { "qwen": { "chat_template_kwargs": { "enable_thinking": false } } }, "effort": {} } }
}
`;
    const run = await runBin(["smoke", "--model", "qwen3.8-27b"], {
      configPath,
      configText,
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("verified \"omit\" for \"qwen3.8-27b\"");
    expect(run.stdout).toContain(
      "reasoning-effort config: wrote limits.thinking.effort.qwen = omit",
    );
    const text = readFileSync(configPath, "utf8");
    expect(text).toContain("// 人工注释必须保留");
    const parsed = parseJsonc(text, [], { allowTrailingComma: true }) as {
      limits?: { thinking?: { effort?: Record<string, unknown> } };
    };
    expect(parsed.limits?.thinking?.effort).toEqual({ qwen: "omit" });
    expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
  } finally {
    await stub.close();
  }
});

// ---- 规则 Skill 目录形态（ADR-0018：--rule-skill） ----

/** 规则 Skill 目录形态零候选脚本：4 相位 OK + Phase-5 空候选 + N 个 skill 会话空候选 + Phase-6 空裁决 */
function ruleSkillDirCorpus(skillSessions = 1): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: JSON.stringify({ candidates: [] }), usage: ZERO },
    ...Array.from({ length: skillSessions }, () => ({
      text: JSON.stringify({ candidates: [] }),
      usage: ZERO,
    })),
    { text: JSON.stringify({ verdicts: [], complete: true }), usage: ZERO },
  ];
}

test.each(["--rule-skill", "--skill"] as const)(
  "%s：已解压目录装载，审计标 kind = dir，副本落 run 缓存而非原地",
  async (flag) => {
    const stub = await startLoopbackStub(ruleSkillDirCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const skillDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          flag,
          skillDir,
          "--strict-rule-skill",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        ruleSkill: { source: string; kind?: string; digest: string; name: string }[];
        flowSkill?: { source: string; kind?: string; digest: string; name: string }[];
        skillPassLog?: { skill: string; kind?: string }[];
      };
      const loaded = flag === "--skill" ? audit.flowSkill : audit.ruleSkill;
      expect(loaded).toHaveLength(1);
      expect(loaded?.[0]).toMatchObject({ kind: "dir", name: "general-code-review" });
      expect(loaded?.[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(loaded?.[0]?.source).toBe(skillDir.split(path.sep).join("/"));
      // 装载成功 = 会话真的跑了（round × skill 一条），不是"传了但没生效"
      expect(audit.skillPassLog).toHaveLength(1);
      expect(audit.skillPassLog?.[0]?.kind).toBe(flag === "--skill" ? "flow" : undefined);

      // ADR-0020：skill 会话的首条 user 消息带宿主平台提示（转录里可核）
      const transcriptFile = collectFiles(outDir).find((file) =>
        /-skill-general-code-review-r1\.json$/.test(file),
      );
      expect(transcriptFile).toBeDefined();
      const transcript = readFileSync(transcriptFile as string, "utf8");
      expect(transcript).toContain("Host platform: ");
      expect(transcript).toContain("without a shell");

      const cacheDir = path.join(
        outDir,
        CLI_TASK_ID,
        ".cache",
        "rule-skills",
        `dir-${loaded?.[0]?.digest as string}`,
      );
      expect(existsSync(path.join(cacheDir, "SKILL.md"))).toBe(true);
      expect(existsSync(path.join(cacheDir, "rules"))).toBe(true);
      expect(existsSync(path.join(cacheDir, ".rule-skill-ready"))).toBe(true);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 流程 / 规则 Skill 分车道（ADR-0144） ----

test(
  "同名流程与规则 Skill：分属不同命名空间，两条都装载、流程会话先跑",
  async () => {
    const stub = await startLoopbackStub(ruleSkillDirCorpus(2));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const baseDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");
      const overrideDir = path.join(makeTempDir("review-pi-rule-override-"), "general-code-review");
      mkdirSync(overrideDir, { recursive: true });
      writeFileSync(
        path.join(overrideDir, "SKILL.md"),
        "---\nname: general-code-review\ndescription: Override pack.\n---\n\nOverride body.\n",
        "utf8",
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--rule-skill",
          baseDir,
          "--skill",
          overrideDir,
          "--strict-rule-skill",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        ruleSkill: { source: string; kind?: string; digest: string; name: string }[];
        flowSkill?: { source: string; kind?: string; digest: string; name: string }[];
        skillPassLog?: { skill: string; kind?: string }[];
      };
      // 同名不跨车道去重：规则一条、流程一条
      expect(audit.ruleSkill).toHaveLength(1);
      expect(audit.ruleSkill[0]?.source).toBe(baseDir.split(path.sep).join("/"));
      expect(audit.flowSkill).toHaveLength(1);
      expect(audit.flowSkill?.[0]).toMatchObject({ kind: "dir", name: "general-code-review" });
      expect(audit.flowSkill?.[0]?.source).toBe(overrideDir.split(path.sep).join("/"));
      // 两个会话，流程先跑
      expect(audit.skillPassLog).toHaveLength(2);
      expect(audit.skillPassLog?.map((entry) => entry.kind)).toEqual(["flow", undefined]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "--rule-skill 1 个 + --skill 2 个（其中一个同名）：3 个会话，流程在前",
  async () => {
    const stub = await startLoopbackStub(ruleSkillDirCorpus(3));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const baseDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");
      const overrideDir = path.join(makeTempDir("review-pi-rule-override-"), "general-code-review");
      mkdirSync(overrideDir, { recursive: true });
      writeFileSync(
        path.join(overrideDir, "SKILL.md"),
        "---\nname: general-code-review\ndescription: Override pack.\n---\n\nOverride body.\n",
        "utf8",
      );
      const extraDir = path.join(makeTempDir("review-pi-rule-extra-"), "general-code-review-extra");
      mkdirSync(extraDir, { recursive: true });
      writeFileSync(
        path.join(extraDir, "SKILL.md"),
        "---\nname: general-code-review-extra\ndescription: Extra pack.\n---\n\nExtra body.\n",
        "utf8",
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          // 1 个 --rule-skill + 2 个 --skill，其中一个与 --rule-skill 同名
          "--rule-skill",
          baseDir,
          "--skill",
          `${overrideDir},${extraDir}`,
          "--strict-rule-skill",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        ruleSkill: { source: string; kind?: string; digest: string; name: string }[];
        flowSkill?: { source: string; kind?: string; digest: string; name: string }[];
        skillPassLog?: { skill: string; kind?: string }[];
      };
      // 1 条规则 + 2 条流程，互不去重
      expect(audit.ruleSkill).toHaveLength(1);
      expect(audit.ruleSkill[0]?.source).toBe(baseDir.split(path.sep).join("/"));
      expect(audit.flowSkill).toHaveLength(2);
      expect(audit.flowSkill?.map((entry) => entry.name).sort()).toEqual([
        "general-code-review",
        "general-code-review-extra",
      ]);
      expect(audit.skillPassLog).toHaveLength(3);
      expect(audit.skillPassLog?.map((entry) => entry.kind)).toEqual([
        "flow",
        "flow",
        undefined,
      ]);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "--rule-skill 与 --skill 传同一个目录：两条车道各装载一次、各跑一个会话",
  async () => {
    const stub = await startLoopbackStub(ruleSkillDirCorpus(2));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const baseDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--rule-skill",
          baseDir,
          "--skill",
          baseDir,
          "--strict-rule-skill",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        ruleSkill: { source: string; kind?: string; digest: string; name: string }[];
        flowSkill?: { source: string; kind?: string; digest: string; name: string }[];
        skillPassLog?: { skill: string; kind?: string }[];
      };
      // 同一目录在两条车道各装载一次：规则 1 + 流程 1，共 2 个会话
      expect(audit.ruleSkill).toHaveLength(1);
      expect(audit.flowSkill).toHaveLength(1);
      expect(audit.skillPassLog).toHaveLength(2);
      expect(audit.skillPassLog?.map((entry) => entry.kind)).toEqual(["flow", undefined]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 规则包缺值（B 档：按未传处理，但零静默） ----

test(
  "--rule-skill 缺值：按未传处理（exit 0）+ stderr 一行提示，不报用法错误",
  async () => {
    const stub = await startLoopbackStub(ruleSkillDirCorpus(0));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          // 只给旗标、不给值（PowerShell 变量为空时就是这个形态）
          "--rule-skill",
        ],
        stubEnv(stub.baseUrl),
      );

      // 不再让整条命令起不来：照常检视、exit 0
      expect(run.status).toBe(0);
      expect(run.stderr).not.toContain("requires a value");
      expect(run.stderr).toContain("review-pi: --rule-skill 缺少值，已忽略（本轮不装载该包）");
      // 零静默：紧接着那句「未装载任何规则包」要如实说「未传或缺值」
      expect(run.stderr).toContain("未装载任何规则包（--rule-skill-zip / --rule-skill / --skill 未传或缺值");

      // 审计里没有规则包条目、也没有 skill 会话 = 真的按「没传」跑了
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        ruleSkill?: unknown[];
        skillPassLog?: unknown[];
      };
      expect(audit.ruleSkill).toEqual([]);
      expect(audit.skillPassLog ?? []).toEqual([]);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 规则包多值输入（ADR-0034：逗号列表） ----
test(
  "--rule-skill 逗号列表：一次传两个目录就是两个规则包，各自开会话（ADR-0034）",
  async () => {
    const stub = await startLoopbackStub(ruleSkillDirCorpus(2));
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const skillDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");
      // 第二个目录必须换一个 skill 名：同名 skill 会按「后装载者胜出」去重（本轮口径）
      const altDir = path.join(makeTempDir("review-pi-rule-alt-"), "general-code-review-alt");
      mkdirSync(altDir, { recursive: true });
      writeFileSync(
        path.join(altDir, "SKILL.md"),
        "---\nname: general-code-review-alt\ndescription: Second pack.\n---\n\nSecond body.\n",
        "utf8",
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--rule-skill",
          `${skillDir},${altDir}`,
          "--strict-rule-skill",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        ruleSkill: { source: string; kind?: string; digest: string; name: string }[];
        skillPassLog?: { skill: string }[];
      };
      expect(audit.ruleSkill).toHaveLength(2);
      expect(audit.ruleSkill.map((entry) => entry.kind)).toEqual(["dir", "dir"]);
      expect(audit.skillPassLog).toHaveLength(2);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 运行进度投影（ADR-0016）进程面 ----

/** stdout 的键集（`ok` + ReviewOutcome）：进度绝不能新增键 */
const REVIEW_OUTCOME_KEYS = [
  "ok",
  "caseId",
  "runId",
  "truncated",
  "rounds",
  "toolCalls",
  "findings",
  "auditPath",
];

test(
  "进度缺省打印（非 TTY）：stderr 逐行投影阶段/请求/收尾摘要，stdout 仍是单 JSON 文档、键集不变",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      // stdout 契约零改动：单 JSON 文档、键集固定、无 progress 键
      const outcome = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(Object.keys(outcome)).toEqual(REVIEW_OUTCOME_KEYS);
      expect(run.stdout.endsWith("}\n")).toBe(true);
      expect(run.stdout).not.toContain("\r");

      // stderr：事件行逐条追加（非 TTY 不画状态行）
      expect(run.stderr).toContain("▶ phase 1/6 Change Understanding (round 1)");
      expect(run.stderr).toContain("▶ phase 6/6 Evidence Verification (round 1)");
      expect(run.stderr).toContain("req 1 ");
      expect(run.stderr).toMatch(
        /✓ 完成 · 耗时 \d+\.\ds · 模型调用 6 次 · token 输入 [\d,]+（未命中） · 输出 [\d,]+ · 缓存命中 [\d,]+（[\d.]+%） · 工具 0 次（主会话 0 \+ 规则 Skill 0） · Ledger 命中 \d+ 次（未重复读取原文） · \$\d+\.\d{4}/,
      );
      expect(run.stderr).not.toContain("\r");
      // 进度只报计数与摘要：结果全文（findings 文本 / 工具结果）不落地 stderr
      expect(run.stderr).not.toContain("哨兵意见描述");
      expectNoKeyLeak([{ label: "stdout", text: run.stdout }, { label: "stderr", text: run.stderr }]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "进度缺省打印（非 TTY）与 --no-progress 静音，但收尾摘要仍恒打一行；--progress 已移除 = 用法错误 exit 1",
  async () => {
    const quietStub = await startLoopbackStub([...oneFindingCorpus(), ...oneFindingCorpus()]);
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const outDir2 = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      const baseArgs = [
        "review",
        "--repo",
        repoFixturePath("sample"),
        "--mr-diff",
        mrFile,
        "--taskId",
        CLI_TASK_ID,
        "--tasks-dir",
        outDir,
      ];

      // 缺省（不传任何进度旗标）= 打印，不再看 stderr 是否 TTY
      const auto = await runBin(baseArgs, stubEnv(quietStub.baseUrl));
      expect(auto.status).toBe(0);
      expect(auto.stderr).toContain("▶ phase");
      expect(auto.stderr).toContain("req 1 ");
      // 进度关闭 ≠ 零输出：收尾摘要恒定打印（一行，避免「跑完什么都没说」）
      expect(auto.stderr).toContain("✓ 完成 · 耗时 ");
      // 阶段账本（最后一块）：总墙钟 + 主链路分段 + 审计明细，grep 前缀 [time]
      expect(auto.stderr).toContain("[time] 阶段耗时 | 总墙钟 ");
      expect(auto.stderr).toContain("[time] 阶段 | 六阶段审计 ");
      expect(auto.stderr).toContain("[time] 审计明细 | P1 ");
      expect(auto.stderr.indexOf("[time] 阶段耗时")).toBeGreaterThan(
        auto.stderr.indexOf("✓ 完成 · 耗时 "),
      );
      // 整任务 LLM 账本（ADR-0066）：在 [time] 块之后、恒走 stderr（因此进 review-pi.log）
      expect(auto.stderr).toContain("[usage] 任务总计 | 模型调用 ");
      expect(auto.stderr.indexOf("[usage] 任务总计")).toBeGreaterThan(
        auto.stderr.indexOf("[time] 阶段耗时"),
      );

      const explicitOff = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir2,
          "--no-progress",
        ],
        stubEnv(quietStub.baseUrl),
      );
      expect(explicitOff.status).toBe(0);
      expect(explicitOff.stderr).not.toContain("▶ phase");
      expect(explicitOff.stderr).not.toContain("req 1 ");
      expect(explicitOff.stderr).toContain("✓ 完成 · 耗时 ");
      // --no-progress 只静音事件行，收尾摘要与阶段账本照打
      expect(explicitOff.stderr).toContain("[time] 阶段耗时 | 总墙钟 ");
      expect(explicitOff.stderr).toContain("[usage] 任务总计 | 模型调用 ");

      // `--progress` 已移除（ADR-0055）：给迁移提示并 exit 1，不再静默接受
      const removed = await runBin([...baseArgs, "--progress"], {
        ...stubEnv(quietStub.baseUrl),
        timeoutMs: 30_000,
      });
      expect(removed.status).toBe(1);
      expect(removed.stdout).toBe("");
      expect(removed.stderr).toContain("--progress 已移除（ADR-0055）");
      expect(removed.stderr).toContain("usage:");
    } finally {
      await quietStub.close();
    }
  },
  240_000,
);

// ---- cwd session 索引 + export（ADR-0036）----
// 生产用法：在代码仓目录跑 review → cwd 落一份 `.review-pi-session.json`（绝对路径，
// 重复执行整份覆盖）→ `review-pi export` 直接读它打印主 / skill session。
// export 是纯文件系统命令：不加载配置、不需要 key、不调网关（这里把配置文件挪走、
// HOME 指向空沙箱来证明）。

test(
  "review 写好 cwd 索引；export 不读配置即可打印路径，--path 复制，--taskId 从任务目录反推",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const cwd = makeTempDir("review-pi-cli-index-");
      const outDir = makeTempDir("review-pi-cli-out-");
      const review = await runCliReview(
        outDir,
        writeMr(goldenFixture("vul4j-1.diff")),
        stubEnv(stub.baseUrl),
        { cwd },
      );
      expect(review.status).toBe(0);

      const indexPath = path.join(cwd, ".review-pi-session.json");
      expect(existsSync(indexPath)).toBe(true);
      const index = JSON.parse(readFileSync(indexPath, "utf8")) as {
        version: number;
        taskId: string;
        tasksDir: string;
        runId: string;
        repo: string;
        updatedAt: string;
        mains: string[];
        skills: string[];
      };
      const outcome = JSON.parse(review.stdout) as { runId: string };
      expect(index.version).toBe(2);
      expect(index.taskId).toBe(CLI_TASK_ID);
      expect(index.tasksDir).toBe(path.resolve(outDir));
      expect(index.runId).toBe(outcome.runId);
      // 绝对路径 + 指向真实文件（单遍 = 一条主会话 = session-<runId>.json）
      expect(index.mains).toHaveLength(1);
      const main = index.mains[0] as string;
      expect(path.isAbsolute(main)).toBe(true);
      expect(main).toBe(
        path.join(path.resolve(outDir), CLI_TASK_ID, "runs", `session-${outcome.runId}.json`),
      );
      expect(existsSync(main)).toBe(true);
      // 本次没装规则包 → 没有 skill 会话
      expect(index.skills).toEqual([]);
      // opencode-trace 留痕（ADR-0074）：run 时默认落盘 manifest.json + sessions/
      expect(existsSync(path.join(path.dirname(main), "opencode-trace", "manifest.json"))).toBe(true);

      // 配置文件缺席 + 空 HOME：export 仍应工作（不加载配置是硬约束）。
      // ADR-0072：缺省返回 OpenCode 兼容版（runs/opencode/），--native 返回原生。
      const unifiedMain = path.join(path.dirname(main), `session-${outcome.runId}.jsonl`);
      const absentConfig = path.join(cwd, "absent.jsonc");
      const exportRun = await runBin(["export"], {
        cwd,
        appendConfigArg: false,
        configPath: absentConfig,
        timeoutMs: 30_000,
      });
      expect(exportRun.status).toBe(0);
      expect(exportRun.stdout).toBe(`${unifiedMain}\n`);
      expect(existsSync(unifiedMain)).toBe(true);
      expect(exportRun.stderr).toBe("");

      const nativeRun = await runBin(["export", "--native"], {
        cwd,
        appendConfigArg: false,
        configPath: absentConfig,
        timeoutMs: 30_000,
      });
      expect(nativeRun.status).toBe(0);
      expect(nativeRun.stdout).toBe(`${main}\n`);

      // --jsonl：显式导出统一检视会话 JSONL（与缺省同一文件）
      const jsonlRun = await runBin(["export", "--jsonl"], {
        cwd,
        appendConfigArg: false,
        configPath: absentConfig,
        timeoutMs: 30_000,
      });
      expect(jsonlRun.status).toBe(0);
      expect(jsonlRun.stdout).toBe(`${unifiedMain}\n`);

      // --html：生成内嵌原始 JSONL 的单文件回放页，单行打印 HTML 路径
      const htmlRun = await runBin(["export", "--html"], {
        cwd,
        appendConfigArg: false,
        configPath: absentConfig,
        timeoutMs: 30_000,
      });
      const htmlFile = path.join(path.dirname(unifiedMain), `${CLI_TASK_ID}_session.html`);
      expect(htmlRun.status).toBe(0);
      expect(htmlRun.stdout).toBe(`${htmlFile}\n`);
      expect(existsSync(htmlFile)).toBe(true);
      expect(readFileSync(htmlFile, "utf8")).toContain("window.__SESSION_EMBED__ = {");

      // --path：平铺复制到 cwd 下的目录，返回复制后的绝对路径（--native 复制原生）
      const copyRun = await runBin(["export", "--native", "--path", "sessions"], {
        cwd,
        appendConfigArg: false,
        configPath: absentConfig,
        timeoutMs: 30_000,
      });
      const copied = path.join(cwd, "sessions", path.basename(main));
      expect(copyRun.status).toBe(0);
      expect(copyRun.stdout).toBe(`${copied}\n`);
      expect(readFileSync(copied, "utf8")).toBe(readFileSync(main, "utf8"));

      // --taskId：不经索引，直接读任务目录的 run.json（runId 由 auditPath 反推）
      const taskRun = await runBin(
        ["export", "--taskId", CLI_TASK_ID, "--tasks-dir", outDir, "--native"],
        { cwd, appendConfigArg: false, configPath: absentConfig, timeoutMs: 30_000 },
      );
      expect(taskRun.status).toBe(0);
      expect(taskRun.stdout).toBe(`${main}\n`);
      expectNoKeyLeak([
        { label: "export stdout", text: exportRun.stdout },
        { label: "export stderr", text: exportRun.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- 大 MR 分片（ADR-0039）进程面 ----
// 配置里把单片预算压到下限 10_000 字符；两文件 diff（各 < 10k、合计 > 10k）必然分两片。
// 断言：stderr 有一行片数提示 + 各事件带 [sN/M] 前缀；stdout 键集不变；
// run.json 有 shards[]；session 索引 v2 记两条主转录；export 按片顺序打印。

/** 两文件 diff：每块约 7.5k 字符（< 10k），合计 > 10k；变更行 182 < 200（不触发边界降级） */
function twoFileDiffForSharding(): string {
  const block = (name: string, marker: string): string =>
    [
      `diff --git a/${name} b/${name}`,
      `--- a/${name}`,
      `+++ b/${name}`,
      "@@ -1,2 +1,91 @@",
      `-old ${marker}`,
      `+new ${marker}`,
      ...Array.from(
        { length: 90 },
        (_, index) => `+padding ${marker} ${"x".repeat(45)} ${String(index)}`,
      ),
    ].join("\n");
  return [
    block("src/main/java/com/example/Alpha.java", "SHARD-ALPHA"),
    block("src/main/java/com/example/Beta.java", "SHARD-BETA"),
  ].join("\n");
}

test(
  "分片检视：stderr 报告片数与 [sN/M] 前缀，stdout 键集不变，run.json/索引/export 可寻址",
  async () => {
    // 一片 = 六回合检视；两片串行跑完后，收尾统一做一次 tips 语义生成（ADR-0065）。
    // 语料必须按「12 条检视 + 1 条 tips」排序——直接拼两个 oneFindingCorpus 会把
    // 第一份的 tips 回复错位插到第二片的第一回合。
    const reviewTurns = oneFindingCorpus().slice(0, 6);
    const tipsReply = oneFindingCorpus().slice(6);
    const corpus = [...reviewTurns, ...reviewTurns, ...tipsReply];
    const stub = await startLoopbackStub(corpus);
    try {
      const cwd = makeTempDir("review-pi-cli-shards-");
      const outDir = makeTempDir("review-pi-cli-out-");
      const diff = twoFileDiffForSharding();
      expect(diff.length).toBeGreaterThan(10_000);
      const mrFile = writeMr(diff);
      // 最小配置 + 分片预算压到下限。语料按位置回放（片间串行），并发保持 1；
      // 并行分片的日志隔离由 `pass-runner.test.ts` / `run-log.test.ts` 覆盖，
      // 真实并行验证见 `.scratch/fix/0.7.4/results/` 的分片实跑留痕。
      const configText = `${JSON.stringify(
        {
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: {
            split: { maxShardChars: 10_000, concurrency: 1 },
            coverage: { repair: { enabled: false } },
            findingScope: { enabled: false },
            confidence: { min: 0 },
            genericReview: { suppress: { rules: [] } },
            sessionArtifacts: {
              opencodeCompat: true,
              opencodeTrace: true,
              cwdIndex: true,
              legacyNativeTranscripts: true,
            },
          },
        },
        null,
        2,
      )}\n`;
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        { cwd, configText },
      );

      expect(run.status).toBe(0);
      // stdout 契约零改动
      const outcome = JSON.parse(run.stdout) as Record<string, unknown> & {
        findings: { id: string }[];
        runId: string;
      };
      expect(Object.keys(outcome)).toEqual(REVIEW_OUTCOME_KEYS);
      // 两片各产同一条候选（同 file/line/title）→ 合并为一条
      expect(outcome.findings).toHaveLength(1);

      // stderr：片数提示 + 两片的事件行都有前缀
      expect(run.stderr).toContain("review-pi: 分片检视 2 片（单片上限 10000 字符）");
      expect(run.stderr).toContain("[s1/2] ▶ phase 1/6 Change Understanding (round 1)");
      expect(run.stderr).toContain("[s2/2] ▶ phase 1/6 Change Understanding (round 1)");
      expect(run.stderr).toContain("review-pi: 覆盖账本 candidate");
      expect(run.stderr).not.toContain("\r");

      // O-02：非 TTY stderr 每行带时间戳 / 级别 / scope（分片行保留 [sN/M]）
      expect(run.stderr).toMatch(
        /^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s INFO \[s1\/2\] ▶ phase 1\/6/m,
      );
      // ADR-0084：分片账本的 stages 百分比之和不超过 100%（auditMs 不再与
      // 片间报文重叠）；7 行阶段恒定存在。
      const stageLines = run.stderr
        .split("\n")
        .filter((line) => line.includes("[time] 阶段 | "));
      expect(stageLines).toHaveLength(7);
      const stagePct = stageLines.reduce((sum, line) => {
        const match = /\(([0-9]+\.[0-9])%\)$/.exec(line);
        return sum + (match === null ? 0 : Number(match[1]));
      }, 0);
      // 浮点求和会把 100.1 抬成 100.1000000000000x，放 1e-9 的表示误差。
      expect(stagePct).toBeLessThanOrEqual(100.1 + 1e-9);

      // run.json：聚合记录带 shards[]，每片转录文件存在
      const runsDir = cliRunsDir(outDir);
      const record = JSON.parse(readFileSync(path.join(runsDir, "run.json"), "utf8")) as {
        shards: { index: number; runId: string; transcriptFile: string }[];
      };
      expect(record.shards.map((shard) => shard.index)).toEqual([1, 2]);
      for (const shard of record.shards) {
        expect(existsSync(path.join(runsDir, shard.transcriptFile))).toBe(true);
      }

      // ADR-0152 Phase 5：review-stats.runs[] 的路径统一相对 <task> 且可解析。
      const stats = JSON.parse(
        readFileSync(path.join(runsDir, "review-stats.json"), "utf8"),
      ) as {
        runs: { runDir?: string; recordPath?: string; auditPath?: string }[];
      };
      const taskRoot = path.dirname(runsDir);
      expect(stats.runs).toHaveLength(2);
      for (const entry of stats.runs) {
        expect(entry.runDir).toMatch(/^runs\/shards\/s\d{2}\/run-/);
        for (const relative of [entry.runDir, entry.recordPath, entry.auditPath]) {
          expect(relative, JSON.stringify(entry)).toBeDefined();
          expect(
            existsSync(path.join(taskRoot, ...(relative as string).split("/"))),
            relative,
          ).toBe(true);
        }
      }

      // B-04：trace 产物的审计路径按审计根解析，分片运行也必须生成 bundle。
      const traceManifestPath = path.join(runsDir, "opencode-trace", "manifest.json");
      expect(existsSync(traceManifestPath)).toBe(true);
      const traceManifest = JSON.parse(readFileSync(traceManifestPath, "utf8")) as {
        mainSession: string;
        sessions: string[];
      };
      expect(traceManifest.sessions).toHaveLength(2);
      expect(run.stderr).not.toContain("trace 留痕写入失败");

      // B-02：每片写独立的 review-pi.log（与分片 run 目录同层），顶层日志只留
      // 调度 / 汇总；片内事件行带时间戳 + 级别 + 片作用域，且不串到别的片。
      const topLog = readFileSync(path.join(runsDir, "review-pi.log"), "utf8");
      expect(topLog).toContain("review-pi: 分片检视 2 片");
      expect(topLog).toContain("[usage] 任务总计");
      expect(topLog).not.toContain("▶ phase 1/6 Change Understanding");
      for (const shard of record.shards) {
        const shardDir = path.dirname(path.join(runsDir, shard.transcriptFile));
        const shardLog = path.join(shardDir, "review-pi.log");
        expect(existsSync(shardLog)).toBe(true);
        const text = readFileSync(shardLog, "utf8");
        expect(text).toContain(`# scope: s${String(shard.index)}/2`);
        expect(text).toContain(`[s${String(shard.index)}/2] ▶ phase 1/6 Change Understanding`);
        // 行前缀：ISO 时间戳 + 相对耗时 + 级别
        expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s INFO \[s\d\/2\] ▶ phase/m);
        // 只有本片的事件行（另一片的行不落进来）
        const other = shard.index === 1 ? 2 : 1;
        expect(text).not.toContain(`[s${String(other)}/2]`);
      }

      // session 索引 v2：两条主转录（按片序），无 skill
      const index = JSON.parse(readFileSync(path.join(cwd, ".review-pi-session.json"), "utf8")) as {
        version: number;
        mains: string[];
        skills: string[];
      };
      expect(index.version).toBe(2);
      expect(index.mains).toHaveLength(2);
      expect(index.skills).toEqual([]);

      // export（不读配置）：按片序打印两条主转录（单行、逗号 + 空格分隔）。
      // ADR-0072：缺省 = OpenCode 兼容版（各片 runs/shards/…/opencode/）。
      const exportRun = await runBin(["export"], {
        cwd,
        appendConfigArg: false,
        configPath: path.join(cwd, "absent.jsonc"),
        timeoutMs: 30_000,
      });
      expect(exportRun.status).toBe(0);
      const unifiedMain = path.join(runsDir, `session-${outcome.runId}.jsonl`);
      expect(exportRun.stdout).toBe(`${unifiedMain}\n`);
      expect(existsSync(unifiedMain)).toBe(true);

      // 生命周期聚合会话（ADR-0073）：opencode/lifecycle-<runId>.json 存在，
      // 各 shard 主会话的 parentID 指向它（成为其子会话）。
      const lifecycleFile = path.join(runsDir, "opencode", `session-${outcome.runId}-lifecycle.json`);
      expect(existsSync(lifecycleFile)).toBe(true);
      for (const main of index.mains) {
        const compat = JSON.parse(
          readFileSync(path.join(path.dirname(main), "opencode", path.basename(main)), "utf8"),
        ) as { info: { parentID?: string } };
        expect(compat.info.parentID).toBe(`session-${outcome.runId}-lifecycle`);
      }

      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
        { label: "export stdout", text: exportRun.stdout },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

// ---- MCP 业务 tool（ADR-0045）：任务生命周期 + 片级结果 + 总结 ----

/** MCP stub 收到的 tools/call 记录 */
interface McpToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

interface McpStub {
  /** JSON-RPC 端点 URL（写进配置 `mcp.servers.<name>.url`） */
  readonly url: string;
  readonly toolCalls: () => readonly McpToolCall[];
  readonly close: () => Promise<void>;
}

/**
 * 回环 MCP stub：initialize → 结果；notifications（无 id）→ 202；
 * tools/call → 记录 + 成功（`failTools` 里的名字回 isError）。
 * 事件批量通道（report_events）与业务 tool 同一服务端。
 *
 * `options.initializeStatus` 可让 stub 对 `initialize` 回非 2xx——模拟「只实现
 * tools/call 的定制服务端」（Postman 单发能通、握手不通），验证无状态降级。
 */
function startMcpStub(
  failTools: readonly string[] = [],
  options: { readonly initializeStatus?: number } = {},
): Promise<McpStub> {
  const calls: McpToolCall[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        id?: number;
        method?: string;
        params?: { name?: unknown; arguments?: unknown };
      };
      if (message.id === undefined) {
        response.writeHead(202);
        response.end();
        return;
      }
      if (message.method === "initialize" && options.initializeStatus !== undefined) {
        response.writeHead(options.initializeStatus);
        response.end();
        return;
      }
      let result: unknown;
      if (message.method === "initialize") {
        result = { protocolVersion: "2025-06-18", serverInfo: { name: "stub", version: "1" } };
      } else if (message.method === "tools/call") {
        const name = String(message.params?.name ?? "");
        calls.push({
          name,
          args: (message.params?.arguments ?? {}) as Record<string, unknown>,
        });
        result = failTools.includes(name)
          ? { content: [{ type: "text", text: "tool rejected" }], isError: true }
          : { content: [{ type: "text", text: "ok" }] };
      } else {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: `unexpected ${message.method}` } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  return new Promise<McpStub>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        toolCalls: () => calls.map((call) => ({ ...call, args: { ...call.args } })),
        close: () =>
          new Promise<void>((closed) => {
            server.closeAllConnections?.();
            server.close(() => closed());
          }),
      });
    });
  });
}

const ZERO_USAGE_REPLY = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;

/**
 * 报文回复（ADR-0045 决策 4 修订）：模型只出**语义字段**（按 finding id 对齐）；
 * code / filePath / lineNum / level / ruleId 由 CLI 确定性组装。
 */
function payloadReplyForSentinelFinding(): string {
  return payloadReplyForFinding("F100");
}

/** 同一份语义回复，按 finding id 指定（ADR-0058 分批重试时每批只含自己的 id） */
function payloadReplyForFinding(id: string): string {
  return JSON.stringify({
    tips: [
      {
        id,
        category: "可靠性",
        subcategory: "测试桩",
        review: "[可靠性] 测试桩意见。影响评估：仅测试。",
        suggestion: "[重构思路] 无。代码示例：```无```",
      },
    ],
  });
}

/** 非流式一次性模型调用（报文 / 总结）计数 */
function countOneShotGatewayCalls(stub: LoopbackStub): number {
  return stub
    .requests()
    .filter(
      (record) =>
        record.method === "POST" &&
        record.url === "/v1/chat/completions" &&
        (record.body as { stream?: boolean } | undefined)?.stream === false,
    ).length;
}

test(
  "MCP 业务 tool：startTask → mrReviewResult → saveReviewSummary → endTask 按序上报，exit 0",
  async () => {
    const stub = await startLoopbackStub([
      ...oneFindingCorpusForReport(),
      {
        // 结构完整的规范总结。注意：本用例的权威 metrics 由实时 run 决定，
        // 这里的三行「—」通常过不了内容校验 → 回落确定性模板；两种形态都含
        // 四节结构，本用例只关心 MCP 调用顺序与总结非空。
        text: [
          "## 检视总览",
          "",
          "| 维度 | 统计 |",
          "|------|------|",
          "| 变更规模 | — |",
          "| 预算使用 | — |",
          "| 资源加载 | — |",
          "",
          "### 意见分布",
          "",
          "| severity | 数量 | 涉及文件 |",
          "|----------|------|---------|",
          "| fatal | 0 | — |",
          "| major | 0 | — |",
          "| minor | 1 | README.md |",
          "| suggestion | 0 | — |",
          "",
          "### 高优先级意见速览",
          "",
          "无。",
          "",
          "### 星级评价",
          "",
          "⭐⭐⭐ — 0 条 fatal，0 条 major，仅 minor / suggestion",
        ].join("\n"),
        usage: ZERO_USAGE_REPLY,
      },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
        mcpEventTool: "report_events",
        // 用 30ms 覆盖测试缺省的 0：验证两段沉降的日志点确实在
        // mrReviewResult→summary 与 summary→endTask 之间触发。
        env: { PIAGENT_TEST_TASK_TOOL_SETTLE_MS: "30" },
      });

      // 旁路纪律：exit 0，stdout 键集不受影响
      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as Record<string, unknown>;
      expect("findings" in outcome).toBe(true);

      // 顺序契约（ADR-0045 决策 2）：start → mrReviewResult（有意见的文件）→
      // mrReviewResult（本片其余文件，reviewTips: []）→ saveReviewSummary → end
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);

      // 参数形状：平铺、taskId 同值直传；结构字段由代码组装（真源行 / P2→Minor）
      expect(business[0]?.args).toEqual({ taskId: CLI_TASK_ID });
      expect(business[1]?.args).toMatchObject({ taskId: CLI_TASK_ID, filePath: "README.md" });
      const tips = (business[1]?.args.reviewTips ?? []) as Record<string, unknown>[];
      expect(tips).toHaveLength(1);
      expect(tips[0]).toMatchObject({
        code: "Sample repository for Zone B tests.", // CLI 按 --repo 抽的 README.md:1
        review: "#### [问题描述]\n\n哨兵意见。\n\n#### [影响评估]\n\n仅测试。",
        suggestion: "#### [重构思路]\n\n无。\n\n#### [修改示例]\n\n```\n无\n```",
        category: "可靠性",
        level: "Minor", // severity P2 → Minor（Q18 四档映射）
        ruleId: null, // id 无 RULE-CHECK@ 前缀 = 非规则会话产出
        lineNum: "1",
      });
      // 本片 diff 里的另一个文件没有意见 → 也按文件上报，reviewTips 为空
      expect(business[2]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java",
        reviewTips: [],
      });
      expect(business[3]?.args).toMatchObject({ taskId: CLI_TASK_ID });
      expect(String(business[3]?.args.markdownContent)).toContain("## 检视总览");
      expect(business[4]?.args).toEqual({ taskId: CLI_TASK_ID });

      // 业务调用留痕（mcp.json）：与 session 转录同目录，四个 tool 的输入 /
      // 输出 / 调用时间齐备；mrReviewResult 按实际调用次数逐条记录。
      const mcpLogPath = path.join(cliRunsDir(outDir), "mcp.json");
      expect(existsSync(mcpLogPath)).toBe(true);
      const mcpLog = JSON.parse(readFileSync(mcpLogPath, "utf8")) as {
        version: number;
        taskId: string;
        calls: {
          tool: string;
          startedAt: string;
          durationMs: number;
          ok: boolean;
          input: Record<string, unknown>;
          output: { ok: boolean; reason?: string; response?: string };
        }[];
      };
      expect(mcpLog.version).toBe(1);
      expect(mcpLog.taskId).toBe(CLI_TASK_ID);
      expect(mcpLog.calls.map((call) => call.tool)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(mcpLog.calls[0]?.input).toEqual({ taskId: CLI_TASK_ID });
      expect(mcpLog.calls[1]?.input).toMatchObject({
        taskId: CLI_TASK_ID,
        filePath: "README.md",
      });
      expect(mcpLog.calls.every((call) => call.ok)).toBe(true);
      expect(mcpLog.calls.every((call) => Number.isFinite(call.durationMs) && call.durationMs >= 0)).toBe(true);
      expect(
        mcpLog.calls.every((call) => !Number.isNaN(Date.parse(call.startedAt))),
      ).toBe(true);
      // 服务端回包原文一并留痕（stub 统一回 ok 文本）
      expect(mcpLog.calls[0]?.output.response).toBeTypeOf("string");

      // 批量事件通道照常（run.start / run.end 至少一批）
      const eventBatches = mcp.toolCalls().filter((call) => call.name === "report_events");
      expect(eventBatches.length).toBeGreaterThanOrEqual(1);

      // stderr 可见性：片级上报一行（2 文件：1 个有意见 + 1 个空 tips）+
      // saveReviewSummary 心跳
      expect(run.stderr).toContain("MCP mrReviewResult 已上报 2 文件 / 1 条意见");
      expect(run.stderr).toContain("MCP saveReviewSummary 生成中");
      // 两段固定沉降（ADR-0053）都在 stderr 可见：片级结果 → 总结 → endTask
      expect(run.stderr).toContain("MCP 固定等待 30ms（mrReviewResult → saveReviewSummary）");
      expect(run.stderr).toContain("MCP 固定等待 30ms（saveReviewSummary → endTask）");

      // 一次性模型调用走同一网关（非流式）：仅收尾总结一条（ADR-0090 报文零调用）
      expect(countOneShotGatewayCalls(stub)).toBe(1);

      // 统一 tips（ADR-0045）：无 engine 也产出 reviews_eval.json（12 键，
      // 与 mrReviewResult 同一份生成）；cwd 副本 review-result.json 逐字节相同
      const tipsPath = path.join(outDir, CLI_TASK_ID, "runs", "reviews_eval.json");
      expect(existsSync(tipsPath)).toBe(true);
      const tipsDoc = JSON.parse(readFileSync(tipsPath, "utf8")) as {
        filePath: string;
        reviewTips: Record<string, unknown>[];
      }[];
      expect(tipsDoc).toHaveLength(1);
      expect(tipsDoc[0]?.filePath).toBe("README.md");
      const tip = tipsDoc[0]?.reviewTips[0];
      expect(tip).toMatchObject({
        id: "F100", // 单遍路径不重编号
        code: "Sample repository for Zone B tests.",
        review: "#### [问题描述]\n\n哨兵意见。\n\n#### [影响评估]\n\n仅测试。",
        suggestion: "#### [重构思路]\n\n无。\n\n#### [修改示例]\n\n```\n无\n```",
        category: "可靠性",
        subcategory: "哨兵",
        severity: "Minor", // P2 → Minor（ADR-0052 四档，与 level 同值）
        level: "Minor", // P2 → 四档（Q18）
        ruleId: "",
        lineNum: 1,
        source: "common-reviewer",
        confidence: "Medium", // 0.5
      });
      // 只增不删：12 键
      expect(Object.keys(tip ?? {}).sort()).toEqual(
        [
          "category",
          "code",
          "confidence",
          "id",
          "level",
          "lineNum",
          "review",
          "ruleId",
          "source",
          "severity",
          "subcategory",
          "suggestion",
        ].sort(),
      );
      const cwdCopy = path.join(run.cwd, "review-result.json");
      expect(existsSync(cwdCopy)).toBe(true);
      expect(readFileSync(cwdCopy, "utf8")).toBe(readFileSync(tipsPath, "utf8"));

      // 置信度过滤留痕（ADR-0052）：阈值恒写（缺省 0 = 不过滤，ADR-0157 修订 2026-12-26），丢弃 0 条
      const auditDir = path.join(outDir, CLI_TASK_ID, "audit");
      const auditFile = readdirSync(auditDir)[0] as string;
      const audit = JSON.parse(readFileSync(path.join(auditDir, auditFile), "utf8")) as {
        tipsFilter?: unknown;
        severityFilter?: unknown;
      };
      expect(audit.tipsFilter).toEqual({ minConfidence: 0, droppedTips: 0 });
      expect(audit.severityFilter).toEqual({ minSeverity: "P3", droppedTips: 0 });
      const record = JSON.parse(
        readFileSync(path.join(outDir, CLI_TASK_ID, "runs", "run.json"), "utf8"),
      ) as { baseline: { audit: { tipsFilter?: unknown; severityFilter?: unknown } } };
      expect(record.baseline.audit.tipsFilter).toEqual({ minConfidence: 0, droppedTips: 0 });
      expect(record.baseline.audit.severityFilter).toEqual({ minSeverity: "P3", droppedTips: 0 });

      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0144：规则 Skill 产出的意见在 mrReviewResult 带 ruleSkillName（传入路径最后一层）",
  async () => {
    const stub = await startLoopbackStub([
      ...skillFindingCorpusForReport(),
      { text: "summary", usage: ZERO_USAGE_REPLY },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const skillDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--rule-skill",
          skillDir,
          "--strict-rule-skill",
        ],
        {
          ...stubEnv(stub.baseUrl),
          mcpServerUrl: mcp.url,
          mcpLegacySkillNameOnly: false,
        },
      );

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      const readme = business.find(
        (call) => call.name === "mrReviewResult" && call.args.filePath === "README.md",
      );
      expect(readme).toBeDefined();
      const tips = readme?.args.reviewTips as
        | { readonly skillName?: string; readonly ruleSkillName?: string; readonly ruleId?: string }[]
        | undefined;
      expect(tips).toHaveLength(1);
      // 显示名 = 传入 skill 目录 `.../general-code-review` 的最后一段
      expect(tips?.[0]?.ruleSkillName).toBe("general-code-review");
      expect(tips?.[0]).not.toHaveProperty("skillName");
      expect(tips?.[0]?.ruleId).toBe("1852");
      // 主路径没有来源表的文件仍是空包，不带归属字段
      for (const call of business.filter(
        (item) => item.name === "mrReviewResult" && item.args.filePath !== "README.md",
      )) {
        expect(call.args.reviewTips).toEqual([]);
      }
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0151：默认 legacySkillNameOnly=true，规则 Skill 只发 skillName（规则名回填）",
  async () => {
    const stub = await startLoopbackStub([
      ...skillFindingCorpusForReport(),
      { text: "summary", usage: ZERO_USAGE_REPLY },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const skillDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--rule-skill",
          skillDir,
          "--strict-rule-skill",
        ],
        { ...stubEnv(stub.baseUrl), mcpServerUrl: mcp.url },
      );

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      const readme = business.find(
        (call) => call.name === "mrReviewResult" && call.args.filePath === "README.md",
      );
      expect(readme).toBeDefined();
      const tips = readme?.args.reviewTips as
        | { readonly skillName?: string; readonly ruleSkillName?: string; readonly ruleId?: string }[]
        | undefined;
      expect(tips).toHaveLength(1);
      expect(tips?.[0]?.skillName).toBe("general-code-review");
      expect(tips?.[0]).not.toHaveProperty("ruleSkillName");
      expect(tips?.[0]?.ruleId).toBe("1852");
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0144：流程 Skill 产出的意见在 mrReviewResult 带 skillName、不带 ruleSkillName",
  async () => {
    const stub = await startLoopbackStub([
      ...skillFindingCorpusForReport(),
      { text: "summary", usage: ZERO_USAGE_REPLY },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const skillDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--skill",
          skillDir,
          "--strict-rule-skill",
        ],
        { ...stubEnv(stub.baseUrl), mcpServerUrl: mcp.url },
      );

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      const readme = business.find(
        (call) => call.name === "mrReviewResult" && call.args.filePath === "README.md",
      );
      expect(readme).toBeDefined();
      const tips = readme?.args.reviewTips as
        | { readonly skillName?: string; readonly ruleSkillName?: string; readonly ruleId?: string | null }[]
        | undefined;
      expect(tips).toHaveLength(1);
      expect(tips?.[0]?.skillName).toBe("general-code-review");
      expect(tips?.[0]).not.toHaveProperty("ruleSkillName");
      expect(tips?.[0]?.ruleId).toBeNull();
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0078：全部变更文件被预过滤剔除 → 跳过检视（一次空意见 + 统一四节总结），exit 0",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(
        [
          "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
          "--- a/pnpm-lock.yaml",
          "+++ b/pnpm-lock.yaml",
          "@@ -1 +1 @@",
          "-lockfileVersion: 9.0",
          "+lockfileVersion: 9.1",
        ].join("\n"),
      );

      const run = await runCliReview(outDir, mrFile, {
        ...stubEnv(stub.baseUrl),
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      // 过滤后无可检视文件：不跑检视，只保证业务工具齐全（ADR-0078 对齐 ADR-0075）
      // 跳过路径终态用 mrReviewSkip 替代 endTask（ADR-0132）
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "mrReviewSkip",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "pnpm-lock.yaml",
        reviewTips: [],
      });
      // ADR-0103：无可检视文件也发四节结构，但不谎报「未发现缺陷」
      const skipMarkdown = String(business[2]?.args.markdownContent);
      expect(skipMarkdown).toContain("## 检视总览");
      expect(skipMarkdown).toContain("无可检视文件，跳过检视。");
      expect(skipMarkdown).not.toContain("未发现缺陷");
      expect(skipMarkdown).toContain("—（未检视任何文件，不作星级评价）");
      expect(skipMarkdown).not.toContain("### 高优先级意见速览");
      expect(run.stderr).toContain("跳过检视");
      expect(stub.requests()).toHaveLength(0);

      // 跳过路径也写任务级意见文件（ADR-0152）：submit 空集、eval 稳定为 []。
      expect(
        JSON.parse(readFileSync(path.join(cliRunsDir(outDir), "reviews_eval.json"), "utf8")),
      ).toEqual([]);
      expect(existsSync(path.join(cliRunsDir(outDir), "reviews_submit.json"))).toBe(true);
      const outcome = JSON.parse(run.stdout) as { skipped?: string; findings: unknown[] };
      expect(outcome.skipped).toBe("no-reviewable-files");
      expect(outcome.findings).toEqual([]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0132：diff 超 maxDiffChars 跳过检视 → startTask → mrReviewResult → saveReviewSummary → mrReviewSkip，exit 0",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(
        [
          "diff --git a/src/main/java/Keep.java b/src/main/java/Keep.java",
          "--- a/src/main/java/Keep.java",
          "+++ b/src/main/java/Keep.java",
          "@@ -1 +1 @@",
          "-class Keep {}",
          `+class Keep { ${"x".repeat(2_000)} }`,
        ].join("\n"),
      );

      const run = await runCliReview(outDir, mrFile, {
        ...stubEnv(stub.baseUrl),
        mcpServerUrl: mcp.url,
        boundaryMaxDiffChars: 1_000,
      });

      expect(run.status).toBe(0);
      // 跳过路径的终态用 mrReviewSkip 替代 endTask（ADR-0132）；其余不变。
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "mrReviewSkip",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "src/main/java/Keep.java",
        reviewTips: [],
      });
      expect(business[2]?.args.markdownContent).toBe(
        "# 检视总结\n\nDiff 超大，跳过检视。",
      );
      expect(business[3]?.args).toEqual({ taskId: CLI_TASK_ID });
      expect(business.some((call) => call.name === "endTask")).toBe(false);
      expect(stub.requests()).toHaveLength(0);

      const outcome = JSON.parse(run.stdout) as { skipped?: string; findings: unknown[] };
      expect(outcome.skipped).toBe("diff-too-large");
      expect(outcome.findings).toEqual([]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "limits.mrFilter.excludeGlobs（ADR-0069）：命中 glob 的文件不进检视、仍补报空意见，exit 0",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const keep = "src/main/java/Keep.java";
      const mrFile = writeMr(
        [
          `diff --git a/${keep} b/${keep}`,
          `--- a/${keep}`,
          `+++ b/${keep}`,
          "@@ -1 +1 @@",
          "-class Keep {}",
          "+class Keep { }",
          "diff --git a/docs/guide.md b/docs/guide.md",
          "--- a/docs/guide.md",
          "+++ b/docs/guide.md",
          "@@ -1 +1 @@",
          "-old",
          "+new",
        ].join("\n"),
      );

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        configText: JSON.stringify({
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: { findingScope: { enabled: false }, mrFilter: { excludeGlobs: ["**/*.md"] } },
          mcp: {
            servers: {
              stub: { transport: "http", url: mcp.url, headers: {}, timeoutMs: 10_000 },
            },
            report: { server: "stub" },
          },
        }),
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: keep,
        reviewTips: [],
      });
      expect(business[2]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "docs/guide.md",
        reviewTips: [],
      });
      expect(run.stderr).toContain("exclude=1");
      expect(run.stderr).toContain("已补报 1 个变更文件 / 0 条意见");

      const tipsPath = path.join(cliRunsDir(outDir), "reviews_eval.json");
      expect(JSON.parse(readFileSync(tipsPath, "utf8"))).toEqual([]);
      const outcome = JSON.parse(run.stdout) as { findings: unknown[] };
      expect(outcome.findings).toEqual([]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "MCP 变更文件全覆盖（ADR-0068）：被过滤文件补报一次、已检视文件不重复上报",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const keep = "src/main/java/Keep.java";
      const drop = "pnpm-lock.yaml";
      const mrFile = writeMr(
        [
          `diff --git a/${keep} b/${keep}`,
          `--- a/${keep}`,
          `+++ b/${keep}`,
          "@@ -1 +1 @@",
          "-class Keep {}",
          "+class Keep { }",
          `diff --git a/${drop} b/${drop}`,
          `--- a/${drop}`,
          `+++ b/${drop}`,
          "@@ -1 +1 @@",
          "-lockfileVersion: 9.0",
          "+lockfileVersion: 9.1",
        ].join("\n"),
      );

      const run = await runCliReview(outDir, mrFile, {
        ...stubEnv(stub.baseUrl),
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      // 每个变更文件恰好一条：先片级（被检视的 Keep），再收尾补报（被过滤的 lockfile）
      expect(business.filter((call) => call.name === "mrReviewResult").map((call) => call.args.filePath)).toEqual([
        keep,
        drop,
      ]);
      expect(business[1]?.args).toEqual({ taskId: CLI_TASK_ID, filePath: keep, reviewTips: [] });
      expect(business[2]?.args).toEqual({ taskId: CLI_TASK_ID, filePath: drop, reviewTips: [] });
      expect(run.stderr).toContain("已上报 1 文件 / 0 条意见");
      expect(run.stderr).toContain("已补报 1 个变更文件 / 0 条意见");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "报文组装（ADR-0090）：确定性投影零模型调用，两文件各自上报 + tips 同源",
  async () => {
    const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
    const alpha = "src/main/java/com/example/Alpha.java";
    const beta = "src/main/java/com/example/Beta.java";
    const candidates = [alpha, beta].map((file, index) => ({
      id: `F10${String(index)}`,
      severity: "P2",
      category: "可靠性",
      file,
      line: 3,
      title: `${file} 中的哨兵意见`,
      description: "哨兵意见描述。",
      evidence: [`${file}:3`],
      rule: "sentinel-rule",
      confidence: 0.5,
      tips: {
        review: "[缺陷类型] 哨兵意见。影响评估：仅测试。",
        suggestion: "[重构思路] 无。代码示例：```无```",
        subcategory: "哨兵",
      },
    }));
    const stub = await startLoopbackStub([
      ...oneFindingCorpusForReport().map((reply, index) =>
        // 前 4 个相位回复沿用单 finding 语料；第 5/6 条换成两文件候选与裁决
        index < 4
          ? reply
          : index === 4
            ? { text: JSON.stringify({ candidates }), usage: ZERO }
            : {
                text: JSON.stringify({
                  verdicts: candidates.map((candidate) => ({
                    id: candidate.id,
                    pass: true,
                    reason: "stub verdict",
                  })),
                  complete: true,
                }),
                usage: ZERO,
              },
      ),
      { text: "# 检视总结", usage: ZERO },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(goldenFixture("two-file-shard.diff"));

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      expect(run.stderr).toContain("MCP mrReviewResult 已上报 2 文件 / 2 条意见");
      expect(run.stderr).not.toContain("跳过本片有意见文件");

      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(business[1]?.args).toMatchObject({
        taskId: CLI_TASK_ID,
        filePath: alpha,
      });
      expect(business[2]?.args).toMatchObject({
        taskId: CLI_TASK_ID,
        filePath: beta,
      });
      expect((business[1]?.args.reviewTips as unknown[]).length).toBe(1);
      expect((business[2]?.args.reviewTips as unknown[]).length).toBe(1);

      // 中文 tips 同源：两个文件组都落盘（直接取自候选 tips）
      const tipsPath = path.join(cliRunsDir(outDir), "reviews_eval.json");
      const tipsDoc = JSON.parse(readFileSync(tipsPath, "utf8")) as {
        filePath: string;
        reviewTips: { id: string; lineNum: number }[];
      }[];
      expect(tipsDoc.map((entry) => entry.filePath)).toEqual([alpha, beta]);
      expect(tipsDoc.flatMap((entry) => entry.reviewTips).map((tip) => tip.id)).toEqual([
        "F100",
        "F101",
      ]);

      // 一次性调用（ADR-0090）：仅收尾总结 1 次，报文零模型调用
      expect(countOneShotGatewayCalls(stub)).toBe(1);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "mcp.report.task = false：四个业务 tool 一个都不调（只发进度事件）",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
        mcpEventTool: "report_events",
        mcpTask: false,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business).toEqual([]);
      // 事件通道照常；业务 tool 全关，tips 直接取自候选（ADR-0090 零额外调用）
      expect(mcp.toolCalls().some((call) => call.name === "report_events")).toBe(true);
      expect(countOneShotGatewayCalls(stub)).toBe(0);
      expect(existsSync(path.join(cliRunsDir(outDir), "reviews_eval.json"))).toBe(true);
      expect(run.stderr).not.toContain("mrReviewResult");
      expect(run.stderr).not.toContain("saveReviewSummary");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "startTask 失败（isError）：旁路继续、exit 0，endTask 不补发（Q4：只在成功发出过时）",
  async () => {
    const stub = await startLoopbackStub([
      ...oneFindingCorpusForReport(),
      { text: "# 检视总结", usage: ZERO_USAGE_REPLY },
    ]);
    const mcp = await startMcpStub(["startTask"]);
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      expect(run.stderr).toContain("MCP startTask 失败");
      const names = mcp
        .toolCalls()
        .filter((call) => call.name !== "report_events")
        .map((call) => call.name);
      // startTask 失败了，但后续业务调用照常尝试（旁路不级联压制）；
      // endTask 不补发（没有「结束一个从未开始的 task」）
      expect(names).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "MCP 建连前移到读 diff 之前（ADR-0045 Q2）：预检失败也先见到 MCP 行",
  async () => {
    // MCP 指向不存在的端口：建连失败要降级为一行 stderr，而不是让检视起不来
    const run = await runBin(
      [
        "review",
        "--repo",
        repoFixturePath("sample"),
        "--mr-diff",
        path.join(makeTempDir("review-pi-cli-mr-"), "absent.diff"),
        "--taskId",
        CLI_TASK_ID,
        "--tasks-dir",
        makeTempDir("review-pi-cli-out-"),
      ],
      { mcpServerUrl: "http://127.0.0.1:1/mcp" },
    );

    // diff 缺失 → exit 1；但 MCP 建连失败的提示必须已经打出来（顺序：建连 → 读 diff）
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("MCP 上报不可用");
    expect(run.stderr).toContain("ENOENT");
    // 建连失败 ⇒ 没有业务调用、没有 startTask 提示
    expect(run.stderr).not.toContain("startTask");
  },
  60_000,
);

// ---- 统一 tips（ADR-0045 Q21-Q26）：mrReviewResult 与 reviews_eval.json 同源复用 ----

/** 单片六相位语料：Phase 5 出一条指向真实文件的候选（code 有真源行） */
function shardCorpusWithFinding(id: string, file: string): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const candidate = {
    id,
    severity: "P2",
    category: "可靠性",
    file,
    line: 3,
    title: `${file} 中的哨兵意见`,
    description: "哨兵意见描述。",
    evidence: [`${file}:3`],
    rule: "sentinel-rule",
    confidence: 0.5,
    tips: {
      review: "[缺陷类型] 哨兵意见。影响评估：仅测试。",
      suggestion: "[重构思路] 无。代码示例：```无```",
      subcategory: "哨兵",
    },
  };
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
    {
      text: JSON.stringify({ verdicts: [{ id, pass: true, reason: "stub verdict" }], complete: true }),
      usage: ZERO,
    },
  ];
}

const ALPHA = "src/main/java/com/example/Alpha.java";
const BETA = "src/main/java/com/example/Beta.java";

test(
  "统一 tips（Q26b / ADR-0090）：两片候选各带 tips → 两组都落盘，mrReviewResult 覆盖两片",
  async () => {
    // 片间串行 await：语料顺序 = s01 六相位 → s02 六相位 → 总结
    const stub = await startLoopbackStub([
      ...shardCorpusWithFinding("F100", ALPHA),
      ...shardCorpusWithFinding("F100", BETA),
      { text: "# 检视总结", usage: ZERO_USAGE_REPLY },
    ]);
    const mcp = await startMcpStub();
    try {
      const cwd = makeTempDir("review-pi-cli-cwd-");
      const outDir = makeTempDir("review-pi-cli-out-");
      const configText = `${JSON.stringify(
        {
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: {
            split: { maxShardChars: 10_000, concurrency: 1 },
            findingScope: { enabled: false },
            confidence: { min: 0 },
            genericReview: { suppress: { rules: [] } },
          },
          mcp: {
            servers: { stub: { transport: "http", url: mcp.url, headers: {}, timeoutMs: 10_000 } },
            report: { server: "stub", tool: "report_events" },
          },
        },
        null,
        2,
      )}
`;
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(twoFileDiffForSharding()),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        { cwd, configText },
      );

      expect(run.status).toBe(0);
      // ADR-0061：每文件必报——两片各带意见
      const reportedCalls = mcp
        .toolCalls()
        .filter((call) => call.name === "mrReviewResult");
      expect(reportedCalls.map((call) => call.args.filePath)).toEqual([ALPHA, BETA]);
      expect((reportedCalls[0]?.args.reviewTips as unknown[]).length).toBe(1);
      expect((reportedCalls[1]?.args.reviewTips as unknown[]).length).toBe(1);

      // tips：两组都产（直接取自候选 tips，聚合重编号后 id = F001）
      const tipsPath = path.join(outDir, CLI_TASK_ID, "runs", "reviews_eval.json");
      expect(existsSync(tipsPath)).toBe(true);
      const tipsDoc = JSON.parse(readFileSync(tipsPath, "utf8")) as {
        filePath: string;
        reviewTips: { id: string; code: string }[];
      }[];
      expect(tipsDoc.map((group) => group.filePath)).toEqual([ALPHA, BETA]);
      expect(tipsDoc[0]?.reviewTips[0]?.id).toBe("F001");
      expect(tipsDoc[0]?.reviewTips[0]?.code).toBe("public class Alpha {");
      expect(tipsDoc[1]?.reviewTips[0]?.code).toBe("public class Beta {");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  240_000,
);

test(
  "reviewer.stripModelPrefix：wire 的 model 字段剥掉最后一个 / 前的所有（配置 pan/test-model → test-model）",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const configText = `${JSON.stringify(
        {
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl, stripModelPrefix: true },
          model: { default: "pan/test-model" },
        },
        null,
        2,
      )}\n`;
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        { configText },
      );

      expect(run.status).toBe(0);
      // 全部检视请求的 wire model = 剥前缀后的 id；生效值全面一致
      // （参数回显 / 审计 / wire 都只见 test-model，前缀不出现在任何面）
      const models = stub
        .requests()
        .filter((record) => record.method === "POST")
        .map((record) => (record.body as { model?: unknown } | undefined)?.model);
      expect(models.length).toBeGreaterThanOrEqual(6);
      expect(new Set(models)).toEqual(new Set(["test-model"]));
      expect(run.stderr).toContain("test-model");
      expect(run.stderr).not.toContain("pan/");
      // 审计记生效值（发出的就是它）
      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as { model: string };
      expect(audit.model).toBe("test-model");
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "--model 已废弃并忽略（ADR-0093 阶段 1）：不进请求、不探测、审计无 modelFallback",
  async () => {
    // 这个 id 在网关上不存在；若还有旧降级逻辑，它会触发 404 探测链
    const stub = await startLoopbackStub(oneFindingCorpus(), { missingModels: ["ep-missing"] });
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--model",
          "ep-missing",
        ],
        {
          configText: `${JSON.stringify(
            {
              version: 1,
              reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
              model: { default: REVIEW_MODEL_ID },
              limits: { findingScope: { enabled: false } },
            },
            null,
            2,
          )}\n`,
        },
      );

      expect(run.status).toBe(0);
      // 可见告警：传入值与生效值同屏
      expect(run.stderr).toContain('--model 已废弃并忽略（传入 "ep-missing"');
      expect(run.stderr).toContain(`生效模型取配置文件 model.default "${REVIEW_MODEL_ID}"`);
      // 参数回显两行：--model 原始值 + 已忽略；生效模型来自配置
      expect(run.stderr).toContain(`  ${"--model".padEnd(20)}ep-missing（已废弃，已忽略）`);
      expect(run.stderr).toContain(`  ${"model.default".padEnd(20)}${REVIEW_MODEL_ID}（生效值）`);

      const posts = stub.requests().filter((record) => record.method === "POST");
      // 一次探针都不发（探针特征：max_tokens 1）
      expect(
        posts.some((record) => (record.body as { max_tokens?: unknown }).max_tokens === 1),
      ).toBe(false);
      const models = posts.map(
        (record) => (record.body as { model?: unknown } | undefined)?.model,
      );
      expect(models.length).toBeGreaterThan(0);
      expect(new Set(models)).toEqual(new Set([REVIEW_MODEL_ID]));

      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as Record<string, unknown>;
      expect(audit.model).toBe(REVIEW_MODEL_ID);
      expect("modelFallback" in audit).toBe(false);

      const record = JSON.parse(
        readFileSync(path.join(cliRunsDir(outDir), "run.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(record.model).toBe(REVIEW_MODEL_ID);
      expect("modelFallback" in record).toBe(false);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "reviewer.modelFallback（ADR-0093 阶段 1）：装载期告警且不生效——一次探测都不发",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        {
          configText: `${JSON.stringify(
            {
              version: 1,
              reviewer: {
                apiKey: SENTINEL_KEY,
                baseUrl: stub.baseUrl,
                modelFallback: "on-model-not-found",
              },
              model: { default: REVIEW_MODEL_ID },
              limits: { findingScope: { enabled: false } },
            },
            null,
            2,
          )}\n`,
        },
      );

      expect(run.status).toBe(0);
      expect(run.stderr).toContain("reviewer.modelFallback 已废弃（ADR-0093 阶段 1）");
      const posts = stub.requests().filter((record) => record.method === "POST");
      expect(
        posts.some((record) => (record.body as { max_tokens?: unknown }).max_tokens === 1),
      ).toBe(false);

      const outcome = JSON.parse(run.stdout) as { auditPath: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as Record<string, unknown>;
      expect(audit.model).toBe(REVIEW_MODEL_ID);
      expect("modelFallback" in audit).toBe(false);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "配置缺少 model.default：开跑前 fail fast（ADR-0093 阶段 1），零模型请求",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          writeMr(goldenFixture("vul4j-1.diff")),
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        {
          configText: `${JSON.stringify(
            {
              version: 1,
              reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
              limits: { findingScope: { enabled: false } },
            },
            null,
            2,
          )}\n`,
        },
      );

      expect(run.status).toBe(1);
      expect(run.stdout.trim()).toBe("");
      expect(run.stderr).toContain("model.default 必须在配置文件中显式给出");
      expect(run.stderr).toContain("config init");
      expect(stub.requests()).toHaveLength(0);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "smoke 的 --model 仍是合法探针覆盖：配置没有 model.default 也能诊断指定 id",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const run = await runBin(["smoke", "--model", "probe-model"], {
        configText: `${JSON.stringify(
          { version: 1, reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl } },
          null,
          2,
        )}\n`,
      });

      expect(run.status).toBe(0);
      const probed = stub
        .requests()
        .filter((record) => {
          const body = record.body as { max_tokens?: unknown; stream?: unknown } | undefined;
          return body?.max_tokens === 1 && body.stream !== true;
        })
        .map((record) => (record.body as { model?: unknown } | undefined)?.model);
      expect(probed).toEqual(["probe-model"]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "服务端不认 initialize（404）→ 自动降级无状态直调，四个业务 tool 照常送达，exit 0",
  async () => {
    const stub = await startLoopbackStub([
      ...oneFindingCorpusForReport(),
      { text: "# 检视总结", usage: ZERO_USAGE_REPLY },
    ]);
    // 只实现 tools/call 的定制服务端：initialize 回 404（与用户 Postman 场景同形）
    const mcp = await startMcpStub([], { initializeStatus: 404 });
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      // 降级说明只落一行 stderr，绝不改变结果
      expect(run.stderr).toContain("未接受 initialize");
      expect(mcp.toolCalls().map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "没有检视意见：mrReviewResult 仍按文件调用、reviewTips: []，saveReviewSummary / endTask 照常",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      // 零意见也要让平台知道「这些文件检视过了」：每个 diff 文件一条空 tips
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java",
        reviewTips: [],
      });
      expect(run.stderr).toContain("MCP mrReviewResult 已上报 1 文件 / 0 条意见");
      // 零意见：saveReviewSummary 发结构化模板（无速览 + 诚实说明），不触发一次性模型调用
      const summaryArgs = business[2]?.args as {
        readonly taskId?: unknown;
        readonly markdownContent?: unknown;
      };
      expect(summaryArgs.taskId).toBe(CLI_TASK_ID);
      const summaryMarkdown = String(summaryArgs.markdownContent);
      expect(summaryMarkdown).toContain("## 检视总览");
      expect(summaryMarkdown).toContain("### 意见分布");
      expect(summaryMarkdown).toContain("本次检视未发现缺陷。");
      expect(summaryMarkdown).not.toContain("### 高优先级意见速览");
      expect(countOneShotGatewayCalls(stub)).toBe(0);
      expect(run.stderr).toContain("未发现检视意见，发送结构化模板");

      // 空 tips 文档照样落盘（本次 run 的中文产物只有一个空数组）
      const tipsPath = path.join(outDir, CLI_TASK_ID, "runs", "reviews_eval.json");
      expect(existsSync(tipsPath)).toBe(true);
      expect(JSON.parse(readFileSync(tipsPath, "utf8"))).toEqual([]);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "全部候选被置信度过滤：无意见文件仍按文件调用 mrReviewResult、reviewTips: []（ADR-0056）",
  async () => {
    const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
    const diffPath = "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java";
    const candidate = {
      id: "F100",
      severity: "P2",
      category: "correctness",
      file: diffPath,
      line: 174,
      title: "哨兵意见标题",
      description: "哨兵意见描述。",
      evidence: [`${diffPath}:174`],
      rule: "sentinel-rule",
      confidence: 0.5,
    };
    const stub = await startLoopbackStub([
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
      {
        text: JSON.stringify({
          verdicts: [{ id: "F100", pass: true, reason: "stub verdict: evidence holds" }],
          complete: true,
        }),
        usage: ZERO,
      },
      // 有 finding（过滤只作用于中文 tips / 上报）；全部被过滤 ⇒ 没有可上报意见
      // ⇒ 总结按 ADR-0100 走与零意见相同的四节模板（未发现缺陷 + 四星），不再调用模型
      { text: "# 检视总结", usage: ZERO },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      // min=0.99：唯一候选（0.5）被置信度过滤 ⇒ 本片没有任何可发的中文意见。
      // 这里测的是「finding 存在、只在呈现层被过滤」的路径（ADR-0056），显式关掉选择层：
      // 选择层生效时置信度门由 findingSelection 执行，见下一个用例。
      const configText = `${JSON.stringify(
        {
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: { confidence: { min: 0.99 }, priorityExperiment: "none" },
          mcp: {
            servers: { stub: { transport: "http", url: mcp.url, headers: {}, timeoutMs: 10_000 } },
            report: { server: "stub" },
          },
        },
        null,
        2,
      )}\n`;
      const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), {
        configText,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: diffPath,
        reviewTips: [],
      });
      expect(run.stderr).toContain("MCP mrReviewResult 已上报 1 文件 / 0 条意见");
      const summaryArgs = business[2]?.args as {
        readonly taskId?: unknown;
        readonly markdownContent?: unknown;
      };
      expect(summaryArgs.taskId).toBe(CLI_TASK_ID);
      const summaryMarkdown = String(summaryArgs.markdownContent);
      expect(summaryMarkdown).toContain("## 检视总览");
      expect(summaryMarkdown).toContain("本次检视未向平台上报任何检视意见。");
      expect(summaryMarkdown).not.toContain("未发现缺陷");
      expect(summaryMarkdown).toContain("不作星级评价");
      expect(summaryMarkdown).not.toContain("### 高优先级意见速览");
      // 留痕同样要能证明「文件被检视过」
      const mcpLog = JSON.parse(
        readFileSync(path.join(cliRunsDir(outDir), "mcp.json"), "utf8"),
      ) as { calls: { tool: string; ok: boolean }[] };
      expect(mcpLog.calls.map((call) => call.tool)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(mcpLog.calls.every((call) => call.ok)).toBe(true);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "置信度门由选择层执行（enforce）：全部候选被过滤 ⇒ reviews_all 为空、总结走「未发现缺陷」，文件仍上报空 tips（ADR-0157 修订 2026-12-26）",
  async () => {
    const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
    const diffPath = "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java";
    const candidate = {
      id: "F100",
      severity: "P2",
      category: "correctness",
      file: diffPath,
      line: 174,
      title: "哨兵意见标题",
      description: "哨兵意见描述。",
      evidence: [`${diffPath}:174`],
      rule: "sentinel-rule",
      confidence: 0.5,
    };
    const stub = await startLoopbackStub([
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
      {
        text: JSON.stringify({
          verdicts: [{ id: "F100", pass: true, reason: "stub verdict: evidence holds" }],
          complete: true,
        }),
        usage: ZERO,
      },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      // 缺省配置下选择层 enforce 生效：置信度门在选择层执行，低置信意见不再留在 reviews_all。
      const configText = `${JSON.stringify(
        {
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: { confidence: { min: 0.99 } },
          mcp: {
            servers: { stub: { transport: "http", url: mcp.url, headers: {}, timeoutMs: 10_000 } },
            report: { server: "stub" },
          },
        },
        null,
        2,
      )}\n`;
      const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), {
        configText,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      // ADR-0056 仍然成立：文件照常上报，只是没有意见。
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: diffPath,
        reviewTips: [],
      });
      const summaryMarkdown = String(
        (business[2]?.args as { readonly markdownContent?: unknown }).markdownContent,
      );
      // 意见在选择层已被移除 = 本次检视没有意见，与其它选择层丢弃同一口径。
      expect(summaryMarkdown).toContain("本次检视未发现缺陷。");
      expect(summaryMarkdown).not.toContain("未向平台上报任何检视意见");
      const taskDir = path.join(outDir, CLI_TASK_ID);
      const reviewsAll = JSON.parse(
        readFileSync(path.join(taskDir, "runs", "reviews_all.json"), "utf8"),
      ) as { findings: unknown[] };
      expect(reviewsAll.findings).toEqual([]);
      const auditFile = readdirSync(path.join(taskDir, "audit"))[0] as string;
      const audit = JSON.parse(readFileSync(path.join(taskDir, "audit", auditFile), "utf8")) as {
        findingSelection?: { dropped?: number; droppedItems: { reason: string }[] };
      };
      expect(audit.findingSelection?.dropped).toBe(1);
      expect(audit.findingSelection?.droppedItems?.[0]?.reason).toBe("min_confidence:0.500");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "有 finding 但源码行读不到（tips 全部被校验跳过）：该文件仍发 reviewTips: []（ADR-0061）",
  async () => {
    const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
    const diffPath = "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java";
    const candidate = {
      id: "F100",
      severity: "P2",
      category: "correctness",
      file: diffPath,
      // 越界行号：`--repo` 抽不到源码行 → 报文按纪律跳过该条（绝不编 code）
      line: 9999,
      title: "哨兵意见标题",
      description: "哨兵意见描述。",
      evidence: [`${diffPath}:9999`],
      rule: "sentinel-rule",
      confidence: 0.5,
    };
    const stub = await startLoopbackStub([
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
      {
        text: JSON.stringify({
          verdicts: [{ id: "F100", pass: true, reason: "stub verdict: evidence holds" }],
          complete: true,
        }),
        usage: ZERO,
      },
      // 语义输出照常（category 可归一），但 code 取不到 → skippedTips
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const run = await runCliReview(outDir, writeMr(goldenFixture("vul4j-1.diff")), {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      // ADR-0061：报文里没有该条 tip，但文件仍必须有「已检视」登记 → 空列表
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: diffPath,
        reviewTips: [],
      });
      expect(run.stderr).toContain("跳过单条意见");
      expect(run.stderr).toContain("已上报 1 文件 / 0 条意见");
      // ADR-0057：空包不登记 finding，总结仍按「0 条已上报」生成
      const summaryArgs = business[2]?.args as {
        readonly taskId?: unknown;
        readonly markdownContent?: unknown;
      };
      expect(summaryArgs.taskId).toBe(CLI_TASK_ID);
      const summaryMarkdown = String(summaryArgs.markdownContent);
      expect(summaryMarkdown).toContain("本次检视未向平台上报任何检视意见。");
      expect(summaryMarkdown).not.toContain("未发现缺陷");
      expect(summaryMarkdown).toContain("不作星级评价");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "意见文件落盘失败：仍发 saveReviewSummary 与 endTask，随后 exit 1（上报不被产物 IO 吞掉）",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");
      // 让意见文件写盘必失败：把 eval 路径预先建成**目录**（写文件即报错）
      mkdirSync(path.join(outDir, CLI_TASK_ID, "runs", "reviews_eval.json"), {
        recursive: true,
      });

      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      // 产物即契约：落盘失败仍是运行失败
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("意见文件落盘失败");
      expect(run.stderr).toContain("failed to persist opinion files");
      // 但检视已经跑完：总结与 endTask 必须照发，不能留一条「有始无终」的任务
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      const summaryArgs = business[2]?.args as {
        readonly taskId?: unknown;
        readonly markdownContent?: unknown;
      };
      expect(summaryArgs.taskId).toBe(CLI_TASK_ID);
      const summaryMarkdown = String(summaryArgs.markdownContent);
      expect(summaryMarkdown).toContain("## 检视总览");
      expect(summaryMarkdown).toContain("本次检视未发现缺陷。");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "默认形态（不配 tool，ADR-0045 后）：只调四个业务 tool，零事件调用、无统计行、tips 照常产出",
  async () => {
    const stub = await startLoopbackStub([
      ...oneFindingCorpusForReport(),
      { text: "# 检视总结", usage: ZERO_USAGE_REPLY },
    ]);
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      // 只给 mcpServerUrl：配置里没有 tool / include / task——最小默认形态
      const run = await runCliReview(outDir, mrFile, {
        gatewayBaseUrl: stub.baseUrl,
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      // 服务端收到的就是业务 tool（顺序契约）：有意见的文件 + 本片其余文件
      // （reviewTips: []）各一条 mrReviewResult，一个事件都没有
      expect(mcp.toolCalls().map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      // 事件通道关闭：不打印事件统计行
      expect(run.stderr).not.toContain("MCP 上报 sent");
      // 统一 tips 照常产出（与业务调用无关的事件面缺席不影响）
      const tipsPath = path.join(outDir, CLI_TASK_ID, "runs", "reviews_eval.json");
      expect(existsSync(tipsPath)).toBe(true);
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "大 diff 跳过门：201 文件 → 逐文件空 tips + 固定总结 + mrReviewSkip，exit 0",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const blocks = Array.from({ length: 201 }, (_, index) => {
        const path = `src/F${String(index).padStart(3, "0")}.java`;
        return [
          `diff --git a/${path} b/${path}`,
          `--- a/${path}`,
          `+++ b/${path}`,
          "@@ -1 +1 @@",
          "-class C {}",
          "+class C { int v = 1; }",
        ].join("\n");
      });
      const mrFile = writeMr(blocks.join("\n"));

      const run = await runCliReview(outDir, mrFile, {
        ...stubEnv(stub.baseUrl),
        mcpServerUrl: mcp.url,
      });

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      const names = business.map((call) => call.name);
      expect(names[0]).toBe("startTask");
      expect(names.at(-2)).toBe("saveReviewSummary");
      expect(names.at(-1)).toBe("mrReviewSkip");
      expect(names.filter((name) => name === "mrReviewResult")).toHaveLength(201);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "src/F000.java",
        reviewTips: [],
      });
      expect(business.at(-2)?.args.markdownContent).toContain("超过上限 200");
      expect(business.at(-2)?.args.markdownContent).toContain("未检视任何文件");
      expect(business.some((call) => call.name === "endTask")).toBe(false);
      expect(stub.requests()).toHaveLength(0);

      const outcome = JSON.parse(run.stdout) as { skipped?: string; findings: unknown[] };
      expect(outcome.skipped).toBe("too-many-files");
      expect(outcome.findings).toEqual([]);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  240_000,
);

test(
  "ADR-0078：--include 未命中任何变更文件 → 跳过检视：业务工具齐全 + 统一四节总结 + exit 0",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(
        [
          "diff --git a/src/main/java/Keep.java b/src/main/java/Keep.java",
          "--- a/src/main/java/Keep.java",
          "+++ b/src/main/java/Keep.java",
          "@@ -1 +1 @@",
          "-class Keep {}",
          "+class Keep { }",
        ].join("\n"),
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--include",
          "^no-such-dir/",
        ],
        { ...stubEnv(stub.baseUrl), mcpServerUrl: mcp.url },
      );

      expect(run.status).toBe(0);
      // B-01：跳过路径也写统计（status=skipped，零用量、无 runs[]）。
      const statsPath = path.join(outDir, CLI_TASK_ID, "runs", "review-stats.json");
      expect(existsSync(statsPath)).toBe(true);
      const stats = JSON.parse(readFileSync(statsPath, "utf8")) as {
        status: string;
        skipReason?: string;
        runs: unknown[];
        requests: { calls: number };
      };
      expect(stats.status).toBe("skipped");
      expect(stats.skipReason).toBeTruthy();
      expect(stats.runs).toEqual([]);
      expect(stats.requests.calls).toBe(0);
      // 跳过路径终态用 mrReviewSkip 替代 endTask（ADR-0132）。
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "saveReviewSummary",
        "mrReviewSkip",
      ]);
      expect(business[1]?.args).toEqual({
        taskId: CLI_TASK_ID,
        filePath: "src/main/java/Keep.java",
        reviewTips: [],
      });
      // ADR-0103：无可检视文件也发四节结构，但不谎报「未发现缺陷」
      const skipMarkdown = String(business[2]?.args.markdownContent);
      expect(skipMarkdown).toContain("## 检视总览");
      expect(skipMarkdown).toContain("无可检视文件，跳过检视。");
      expect(skipMarkdown).not.toContain("未发现缺陷");
      expect(skipMarkdown).toContain("—（未检视任何文件，不作星级评价）");
      const outcome = JSON.parse(run.stdout) as { skipped?: string; findings: unknown[] };
      expect(outcome.skipped).toBe("no-reviewable-files");
      expect(outcome.findings).toEqual([]);
      // 跳过路径不调模型、不写 run 产物
      expect(stub.requests()).toHaveLength(0);
      // 跳过路径也写任务级意见文件（ADR-0152）：submit 空集、eval 稳定为 []。
      expect(
        JSON.parse(readFileSync(path.join(cliRunsDir(outDir), "reviews_eval.json"), "utf8")),
      ).toEqual([]);
      expect(existsSync(path.join(cliRunsDir(outDir), "reviews_submit.json"))).toBe(true);
      expect(run.stderr).toContain("跳过检视");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0119：跳过检视也按变更文件逐个上报空 tips（每个文件一次）",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(
        [
          "diff --git a/src/main/java/Keep.java b/src/main/java/Keep.java",
          "--- a/src/main/java/Keep.java",
          "+++ b/src/main/java/Keep.java",
          "@@ -1 +1 @@",
          "-class Keep {}",
          "+class Keep { }",
          "diff --git a/src/main/java/Other.java b/src/main/java/Other.java",
          "--- a/src/main/java/Other.java",
          "+++ b/src/main/java/Other.java",
          "@@ -1 +1 @@",
          "-class Other {}",
          "+class Other { }",
        ].join("\n"),
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--include",
          "^no-such-dir/",
        ],
        { ...stubEnv(stub.baseUrl), mcpServerUrl: mcp.url },
      );

      expect(run.status).toBe(0);
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "mrReviewSkip",
      ]);
      expect(business.slice(1, 3).map((call) => call.args.filePath)).toEqual([
        "src/main/java/Keep.java",
        "src/main/java/Other.java",
      ]);
      for (const call of business.slice(1, 3)) {
        expect(call.args.reviewTips).toEqual([]);
      }
      expect(stub.requests()).toHaveLength(0);
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0078：--include + --exclude 联动——白名单先选、黑名单后剔，仍照常检视并补报被剔文件",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const keep = "src/main/java/Keep.java";
      const droppedByExclude = "src/main/java/Keep.test.java";
      const droppedByInclude = "docs/guide.md";
      const droppedByGenerated = "src/generated/Api.java";
      const fileBlock = (file: string) =>
        [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -1 +1 @@", "-a", "+b"];
      const mrFile = writeMr(
        [
          ...fileBlock(keep),
          ...fileBlock(droppedByExclude),
          ...fileBlock(droppedByInclude),
          ...fileBlock(droppedByGenerated),
        ].join("\n"),
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--include",
          "^src/",
          "--exclude",
          "\\.test\\.java$",
          "--exclude",
          "^src/generated/",
        ],
        { ...stubEnv(stub.baseUrl), mcpServerUrl: mcp.url },
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { skipped?: string; findings: unknown[] };
      expect(outcome.skipped).toBeUndefined();
      expect(outcome.findings).toEqual([]);

      // 过滤发生了且只调了一次检视（六相位；请求数 > 0 即可，不锁 one-shot 生成细节）
      expect(stub.requests().length).toBeGreaterThan(0);
      expect(run.stderr).toContain("not-included=1");
      expect(run.stderr).toContain("regex-exclude=2");

      // 片级上报只覆盖 Keep；其余三个按 ADR-0068 在收尾补报空意见
      const business = mcp.toolCalls().filter((call) => call.name !== "report_events");
      expect(business.map((call) => call.name)).toEqual([
        "startTask",
        "mrReviewResult",
        "mrReviewResult",
        "mrReviewResult",
        "mrReviewResult",
        "saveReviewSummary",
        "endTask",
      ]);
      expect(
        business.filter((call) => call.name === "mrReviewResult").map((call) => call.args.filePath),
      ).toEqual([keep, droppedByExclude, droppedByInclude, droppedByGenerated]);
      expect(run.stderr).toContain("已补报 3 个变更文件 / 0 条意见");
    } finally {
      await stub.close();
      await mcp.close();
    }
  },
  180_000,
);

test(
  "ADR-0078：非法 --include 只忽略该条并提示，不中断检视",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(
        [
          "diff --git a/src/main/java/Keep.java b/src/main/java/Keep.java",
          "--- a/src/main/java/Keep.java",
          "+++ b/src/main/java/Keep.java",
          "@@ -1 +1 @@",
          "-class Keep {}",
          "+class Keep { }",
        ].join("\n"),
      );

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--include",
          "*.java",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      expect(run.stderr).toContain('--include "*.java" 不是合法正则，已忽略');
      // 非法条目被忽略、维度按清空处理 → 全部变更文件照常检视
      expect(stub.requests().length).toBeGreaterThan(0);
      const outcome = JSON.parse(run.stdout) as { skipped?: string; findings: unknown[] };
      expect(outcome.skipped).toBeUndefined();
      expect(outcome.findings).toEqual([]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

/** 全仓检视的一轮候选语料：finding 落在 multilang 仓库的真实文件上 */
function repoOneFindingCorpus(): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const candidate = {
    id: "F100",
    severity: "P2",
    category: "可靠性",
    file: "service/cmd/main.go",
    line: 1,
    title: "全仓哨兵意见",
    description: "全仓哨兵描述。",
    evidence: ["service/cmd/main.go:1"],
    rule: "",
    confidence: 0.6,
    tips: {
      review: "[缺陷类型] 全仓哨兵。影响评估：仅测试。",
      suggestion: "[重构思路] 无。代码示例：```无```",
      subcategory: "哨兵",
    },
  };
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: JSON.stringify({ candidates: [candidate] }), usage: ZERO },
    {
      text: JSON.stringify({
        verdicts: [{ id: "F100", pass: true, reason: "stub verdict: evidence holds" }],
        complete: true,
      }),
      usage: ZERO,
    },
  ];
}

test(
  "repo-review MCP（ADR-0117）：全仓四工具顺序、按文件 tips、currentTips 空数组",
  async () => {
    const stub = await startLoopbackStub(repoOneFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-repo-out-");
      const run = await runBin(
        [
          "repo-review",
          "--repo",
          repoFixturePath("multilang"),
          "--out",
          outDir,
          "--taskId",
          "repo-t1",
          "--files",
          "service/cmd/main.go",
          "--no-progress",
        ],
        {
          ...stubEnv(stub.baseUrl),
          mcpServerUrl: mcp.url,
          env: { PIAGENT_TEST_TASK_TOOL_SETTLE_MS: "0" },
        },
      );

      expect(run.status).toBe(0);
      const calls = mcp.toolCalls();
      expect(calls.map((call) => call.name)).toEqual([
        "fullRepoStartTask",
        "fullRepoReportReviewResult",
        "fullRepoFilerCurrentTips",
        "fullRepoEndTask",
      ]);
      expect(calls[0]?.args).toEqual({ taskId: "repo-t1" });
      const report = calls[1]?.args as {
        taskId: string;
        filePath: string;
        reviewTips: Record<string, unknown>[];
      };
      expect(report.taskId).toBe("repo-t1");
      expect(report.filePath).toBe("service/cmd/main.go");
      expect(report.reviewTips).toHaveLength(1);
      expect(report.reviewTips[0]).toMatchObject({
        category: "可靠性",
        subcategory: "哨兵",
        level: "Minor",
        ruleId: null,
        lineNum: "1",
      });
      expect(calls[2]?.args).toEqual({ taskId: "repo-t1", invalidatedTips: [] });
      expect(calls[3]?.args).toEqual({ taskId: "repo-t1" });
      // 运行日志：真跑的 stderr（含 MCP 上报行）实时镜像到任务目录。
      const repoLog = readFileSync(path.join(outDir, "runs", "review-pi.log"), "utf8");
      expect(repoLog).toContain("# taskId: repo-t1");
      expect(repoLog).toContain("fullRepoReportReviewResult");
      // B-02：组检视过程写组自己的日志（即使 --no-progress 没有事件行，也留下
      // 带作用域标签的日志头），顶层日志只留调度、组结果与上报行。
      const groupDirs = readdirSync(path.join(outDir, "runs", "groups"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^g\d{3}-/.test(entry.name))
        .map((entry) => entry.name);
      expect(groupDirs).toHaveLength(1);
      const groupLog = readFileSync(
        path.join(outDir, "runs", "groups", groupDirs[0] as string, "attempt-01", "review-pi.log"),
        "utf8",
      );
      expect(groupLog).toContain("# scope: group 1");
      expect(repoLog).not.toContain("# scope: group ");
      // ADR-0134：全仓也写与 PR 同形的 mcp.json（四个工具的输入/输出/时间）。
      const mcpLogPath = path.join(outDir, "runs", "mcp.json");
      expect(existsSync(mcpLogPath)).toBe(true);
      const mcpLog = JSON.parse(readFileSync(mcpLogPath, "utf8")) as {
        version: number;
        taskId: string;
        calls: {
          tool: string;
          ok: boolean;
          input: Record<string, unknown>;
          output: { ok: boolean; response?: string };
        }[];
      };
      expect(mcpLog.version).toBe(1);
      expect(mcpLog.taskId).toBe("repo-t1");
      expect(mcpLog.calls.map((call) => call.tool)).toEqual([
        "fullRepoStartTask",
        "fullRepoReportReviewResult",
        "fullRepoFilerCurrentTips",
        "fullRepoEndTask",
      ]);
      expect(mcpLog.calls[0]?.input).toEqual({ taskId: "repo-t1" });
      expect(mcpLog.calls[1]?.input).toMatchObject({
        taskId: "repo-t1",
        filePath: "service/cmd/main.go",
      });
      expect(mcpLog.calls.every((call) => call.ok)).toBe(true);
      expect(mcpLog.calls[0]?.output.response).toBeTypeOf("string");
      // ADR-0152：任务级 submit / eval 与 MCP 上报集同源。
      const submitDoc = JSON.parse(
        readFileSync(path.join(outDir, "runs", "reviews_submit.json"), "utf8"),
      ) as {
        files: {
          filePath: string;
          group?: string;
          reviewTips: { id?: string; mergeKey?: string }[];
          ok: boolean;
        }[];
      };
      expect(submitDoc.files).toHaveLength(1);
      expect(submitDoc.files[0]).toMatchObject({
        filePath: "service/cmd/main.go",
        ok: true,
      });
      expect(submitDoc.files[0]?.group).toMatch(/^g\d{3}-/);
      expect(submitDoc.files[0]?.reviewTips[0]?.id).toBeTruthy();
      expect(submitDoc.files[0]?.reviewTips[0]?.mergeKey).toBeTruthy();
      const evalDoc = JSON.parse(
        readFileSync(path.join(outDir, "runs", "reviews_eval.json"), "utf8"),
      ) as { filePath: string; reviewTips: { id?: string; mergeKey?: string }[] }[];
      expect(evalDoc).toHaveLength(1);
      expect(evalDoc[0]?.filePath).toBe("service/cmd/main.go");
      expect(evalDoc[0]?.reviewTips[0]?.id).toBe(
        submitDoc.files[0]?.reviewTips[0]?.id,
      );
      expect(evalDoc[0]?.reviewTips[0]).not.toHaveProperty("mergeKey");
      // 不误用 PR 的四个 tool
      expect(
        calls.filter((call) =>
          ["startTask", "mrReviewResult", "saveReviewSummary", "endTask"].includes(call.name),
        ),
      ).toEqual([]);
    } finally {
      await mcp.close();
      await stub.close();
    }
  },
  30_000,
);

/** R-21 历史意见失效检查：夹具仓副本 + .aireview/history_review_tips.json */
function repoWithHistoryTips(): string {
  const root = makeTempDir("review-pi-cli-repo-hist-");
  const source = repoFixturePath("multilang");
  mkdirSync(path.join(root, "service", "cmd"), { recursive: true });
  copyFileSync(
    path.join(source, "service", "cmd", "main.go"),
    path.join(root, "service", "cmd", "main.go"),
  );
  mkdirSync(path.join(root, ".aireview"), { recursive: true });
  const history = [
    // 文件不在磁盘 → 规则失效「文件已删除」
    {
      id: "1",
      taskId: "1234567",
      status: "PENDING",
      filePath: "src/gone.ts",
      lineNum: 12,
      patchLine: "+ const legacy = 1;",
      reviewMsg: "遗留问题",
      suggestions: "修复",
      vulnerabilityType: "X",
      level: "HIGH",
      subcategory: "c",
      ruleId: "R1",
      networkZone: "green",
      createDate: "2026-11-21T10:26:42",
    },
    // 与本次 finding 同文件同行同代码 + 文本过线 → 硬档失效「重复」
    {
      id: "2",
      taskId: "1234567",
      status: "PENDING",
      filePath: "service/cmd/main.go",
      lineNum: 1,
      patchLine: "+ package main",
      reviewMsg: "全仓哨兵意见：可靠性问题",
      suggestions: "修复",
      vulnerabilityType: "X",
      level: "HIGH",
      subcategory: "c",
      ruleId: "R2",
      networkZone: "green",
      createDate: "2026-11-22T10:26:42",
    },
    // INVALIDATED 恒跳过；REJECTED 不在默认状态集
    {
      id: "3",
      taskId: "1234567",
      status: "INVALIDATED",
      filePath: "service/cmd/main.go",
      lineNum: 1,
      patchLine: "+ package main",
      reviewMsg: "已失效过的意见",
    },
    {
      id: "4",
      taskId: "1234567",
      status: "REJECTED",
      filePath: "service/cmd/main.go",
      lineNum: 1,
      patchLine: "+ package main",
      reviewMsg: "被驳回的意见",
    },
  ];
  writeFileSync(
    path.join(root, ".aireview", "history_review_tips.json"),
    JSON.stringify(history, null, 2),
    "utf8",
  );
  return root;
}

test(
  "repo-review R-21：历史意见失效检查端到端——currentTips 携带中文 reason 清单 + result 摘要 + sidecar",
  async () => {
    const stub = await startLoopbackStub(repoOneFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-repo-hist-out-");
      const repoRoot = repoWithHistoryTips();
      const run = await runBin(
        [
          "repo-review",
          "--repo",
          repoRoot,
          "--out",
          outDir,
          "--taskId",
          "repo-hist-1",
          "--files",
          "service/cmd/main.go",
          "--no-progress",
        ],
        {
          ...stubEnv(stub.baseUrl),
          mcpServerUrl: mcp.url,
          env: { PIAGENT_TEST_TASK_TOOL_SETTLE_MS: "0" },
        },
      );

      expect(run.status).toBe(0);
      const calls = mcp.toolCalls();
      // ADR-0129：批次上报告本批新增（重复），收尾补发 end-sweep（文件已删除）。
      expect(calls.map((call) => call.name)).toEqual([
        "fullRepoStartTask",
        "fullRepoReportReviewResult",
        "fullRepoFilerCurrentTips",
        "fullRepoFilerCurrentTips",
        "fullRepoEndTask",
      ]);
      const batchTips = calls[2]?.args as {
        taskId: string;
        invalidatedTips: { reason: string; tipsId: number }[];
      };
      expect(batchTips.taskId).toBe("repo-hist-1");
      expect(batchTips.invalidatedTips).toEqual([{ reason: "重复", tipsId: 2 }]);
      const sweepTips = calls[3]?.args as {
        taskId: string;
        invalidatedTips: { reason: string; tipsId: number }[];
      };
      expect(sweepTips).toEqual({
        taskId: "repo-hist-1",
        invalidatedTips: [{ reason: "文件已删除", tipsId: 1 }],
      });
      // result 摘要 + sidecar 留痕
      const result = JSON.parse(
        readFileSync(path.join(outDir, "repo-review-result.json"), "utf8"),
      ) as {
        historyTips?: { invalidated: number; kept: number; byReason: Record<string, number> };
      };
      expect(result.historyTips).toMatchObject({
        total: 4,
        checked: 2,
        skippedInvalidated: 1,
        skippedStatus: 1,
        invalidated: 2,
        byReason: { 文件已删除: 1, 重复: 1 },
      });
      const sidecar = JSON.parse(
        readFileSync(path.join(outDir, "history-tips-invalidation.json"), "utf8"),
      ) as { items: { tipsId: number; outcome: string }[] };
      expect(sidecar.items).toHaveLength(2);
      expect(run.stderr).toContain("历史意见失效检查完成：失效 2");
    } finally {
      await mcp.close();
      await stub.close();
    }
  },
  30_000,
);

test(
  "repo-review R-21：MCP 未启用时整个失效检查跳过（含 LLM 车道）+ 一行留痕",
  async () => {
    const stub = await startLoopbackStub(repoOneFindingCorpus());
    try {
      const outDir = makeTempDir("review-pi-cli-repo-hist-nomcp-");
      const repoRoot = repoWithHistoryTips();
      const run = await runBin(
        [
          "repo-review",
          "--repo",
          repoRoot,
          "--out",
          outDir,
          "--taskId",
          "repo-hist-2",
          "--files",
          "service/cmd/main.go",
          "--no-progress",
        ],
        { ...stubEnv(stub.baseUrl) },
      );
      expect(run.status).toBe(0);
      expect(run.stderr).toContain("MCP 未启用，跳过历史意见失效检查");
      // 未产出任何失效产物
      expect(existsSync(path.join(outDir, "history-tips-invalidation.json"))).toBe(false);
    } finally {
      await stub.close();
    }
  },
  30_000,
);

test(
  "repo-review：零意见组按文件逐个上报（5 个文件 = 5 次 fullRepoReportReviewResult）",
  async () => {
    const stub = await startLoopbackStub(noFindingCorpus());
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-repo-out-");
      const files = [
        "native/src/math.cpp",
        "service/cmd/main.go",
        "service/pkg/__init__.py",
        "service/pkg/util.py",
        "web/src/app.ts",
      ];
      const run = await runBin(
        [
          "repo-review",
          "--repo",
          repoFixturePath("multilang"),
          "--out",
          outDir,
          "--taskId",
          "repo-t2",
          "--files",
          files.join(","),
          "--group-by",
          "files",
          "--max-files-per-group",
          "5",
          "--no-progress",
        ],
        { ...stubEnv(stub.baseUrl), mcpServerUrl: mcp.url, env: { PIAGENT_TEST_TASK_TOOL_SETTLE_MS: "0" } },
      );

      expect(run.status).toBe(0);
      const reports = mcp
        .toolCalls()
        .filter((call) => call.name === "fullRepoReportReviewResult");
      expect(reports.map((call) => (call.args as { filePath: string }).filePath)).toEqual(files);
      for (const report of reports) {
        expect((report.args as { reviewTips: unknown[] }).reviewTips).toEqual([]);
      }

      // ADR-0152 任务级记录 + trace：组目录不落意见副本。
      const runsDir = path.join(outDir, "runs");
      const taskRecord = JSON.parse(readFileSync(path.join(runsDir, "run.json"), "utf8")) as {
        layoutVersion?: number;
        source: string;
        groups: { slug: string; attempt: number }[];
      };
      expect(taskRecord.layoutVersion).toBe(2);
      expect(taskRecord.source).toBe("repo-scan");
      expect(taskRecord.groups).toHaveLength(1);
      const slug = taskRecord.groups[0]?.slug ?? "";
      expect(existsSync(path.join(runsDir, "groups", slug, "attempt-01", "reviews_all.json"))).toBe(
        false,
      );
      expect(existsSync(path.join(runsDir, "reviews_all.json"))).toBe(true);
      expect(existsSync(path.join(runsDir, "opencode-trace", "manifest.json"))).toBe(true);
      const auditFiles = readdirSync(path.join(outDir, "audit")).filter((name) =>
        name.endsWith(".json"),
      );
      expect(auditFiles).toHaveLength(1);
    } finally {
      await mcp.close();
      await stub.close();
    }
  },
  180_000,
);

test(
  "repo-review：缺 --taskId → fail fast，零 tool 调用",
  async () => {
    const mcp = await startMcpStub();
    try {
      const outDir = makeTempDir("review-pi-cli-repo-out-");
      const run = await runBin(
        [
          "repo-review",
          "--repo",
          repoFixturePath("multilang"),
          "--out",
          outDir,
          "--no-progress",
        ],
        { mcpServerUrl: mcp.url },
      );
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("missing required flag --taskId");
      expect(mcp.toolCalls()).toEqual([]);
    } finally {
      await mcp.close();
    }
  },
  30_000,
);

test(
  "repo-review：运行日志镜像 stderr 到 <out>/runs/review-pi.log（dry-run 也留痕）",
  async () => {
    const outDir = makeTempDir("review-pi-cli-repo-log-");
    const run = await runBin([
      "repo-review",
      "--repo",
      repoFixturePath("multilang"),
      "--out",
      outDir,
      "--taskId",
      "repo-log-t1",
      "--dry-run",
    ]);

    expect(run.status).toBe(0);
    const logPath = path.join(outDir, "runs", "review-pi.log");
    expect(existsSync(logPath)).toBe(true);
    const log = readFileSync(logPath, "utf8");
    expect(log).toContain("# review-pi run log");
    expect(log).toContain(`# version: ${REVIEW_PI_VERSION}`);
    expect(log).toContain("# taskId: repo-log-t1");
    expect(log).toContain("[repo-review] dry-run: discovered=");
    expect(log).toContain("[repo-review]   001 ");
  },
  30_000,
);

test(
  "clean（ADR-0138）：缺省 dry-run，进程面可解析根并输出 JSON 计划",
  async () => {
    const root = makeTempDir("review-pi-cli-clean-");
    mkdirSync(path.join(root, "t-1", "runs"), { recursive: true });
    writeFileSync(path.join(root, "t-1", "runs", "run.json"), "{}", "utf8");

    const run = await runBin(
      ["clean", "--older-than", "0d", "--root", root, "--json"],
      { timeoutMs: 30_000 },
    );
    expect(run.status, run.stderr).toBe(0);
    const report = JSON.parse(run.stdout) as {
      mode: string;
      roots: string[];
      candidates: Array<{ taskId: string }>;
      deleted: unknown[];
    };
    expect(report.mode).toBe("dry-run");
    expect(report.roots).toHaveLength(1);
    expect(report.candidates.map((task) => task.taskId)).toEqual(["t-1"]);
    expect(report.deleted).toEqual([]);
    expect(existsSync(path.join(root, "t-1", "runs", "run.json"))).toBe(true);
  },
  60_000,
);

// ---- Skill-only（ADR-0153）：--skill-only 进程面 ----

/** skill-only 语料：skill 会话 submit 工具回合 + 确认文本 + Phase 6 裁决 */
function skillOnlyCorpus(coverageFiles: readonly string[]): FakeReply[] {
  const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;
  const candidate = {
    id: "RULE-CHECK@general-code-review@README.md:1",
    severity: "P2",
    category: "可靠性",
    file: "README.md",
    line: 1,
    title: "哨兵 skill-only 意见",
    description: "skill-only 会话产出的哨兵意见。",
    evidence: ["README.md:1"],
    rule: "规则ID：1852",
    confidence: 0.5,
    tips: {
      review: "[缺陷类型] 哨兵 skill-only 意见。影响评估：仅测试。",
      suggestion: "[重构思路] 无。代码示例：```无```",
      subcategory: "哨兵",
    },
  };
  return [
    // skill 会话第 1 回合：submit 工具（候选 + 逐文件覆盖证明）
    {
      usage: ZERO,
      toolCalls: [
        {
          id: "call-submit-1",
          name: "review_submit_candidates",
          arguments: {
            candidates: [candidate],
            files: coverageFiles.map((file) => ({
              file,
              status: "checked",
            })),
          },
        },
      ],
    },
    // skill 会话第 2 回合：确认文本
    { text: "已提交。", usage: ZERO },
    // 主会话 Phase 6（skill-only 只剩这一相）
    {
      text: JSON.stringify({
        verdicts: [{ id: candidate.id, pass: true, reason: "stub verdict: evidence holds" }],
        complete: true,
      }),
      usage: ZERO,
    },
  ];
}

test(
  "--skill-only：跳过通用六阶段，审计带 skillOnly + submit 工具通道；阶段标签 = Skill 检视",
  async () => {
    const diffText = goldenFixture("vul4j-1.diff");
    const stub = await startLoopbackStub(
      skillOnlyCorpus(listChangedFilePaths(diffText)),
    );
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, diffText, "utf8");
      const skillDir = path.join(packageDir, "testdata", "rule-skills", "general-code-review");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--rule-skill",
          skillDir,
          "--strict-rule-skill",
          "--skill-only",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { auditPath: string; runId: string };
      const audit = JSON.parse(readFileSync(outcome.auditPath, "utf8")) as {
        requests: unknown[];
        phaseLog: { phase: string }[];
        skillOnly?: Record<string, unknown>;
        lite?: unknown;
        skillPassLog?: {
          skill: string;
          submission?: string;
          coverageMissing?: string[];
        }[];
        ruleSkill: unknown[];
      };
      // 主会话只有 Phase 6 一个请求；phaseLog 只有 Evidence Verification
      expect(audit.requests).toHaveLength(1);
      expect(audit.phaseLog.map((entry) => entry.phase)).toEqual(["Evidence Verification"]);
      // skillOnly 审计在场；lite 整键缺席
      expect(audit.skillOnly).toMatchObject({
        enabled: true,
        skippedPhases: [1, 2, 3, 4, 5],
        phaseProfile: "skill-only",
        maxRounds: 1,
        verify: "phase6",
        shardCount: 1,
        skillCount: 1,
      });
      expect(audit.lite).toBeUndefined();
      // skillPassLog：工具通道 + 覆盖完整（无 coverageMissing）
      expect(audit.skillPassLog).toHaveLength(1);
      expect(audit.skillPassLog?.[0]).toMatchObject({
        skill: "general-code-review",
        submission: "tool",
      });
      expect("coverageMissing" in (audit.skillPassLog?.[0] ?? {})).toBe(false);
      // 阶段账本标签：Skill 检视（不再叫六阶段审计）
      expect(run.stderr).toContain("Skill 检视");
      expectNoKeyLeak([
        { label: "stdout", text: run.stdout },
        { label: "stderr", text: run.stderr },
      ]);
    } finally {
      await stub.close();
    }
  },
  180_000,
);

test(
  "--skill-only 不带任何 Skill 输入：用法错误（exit 1，不落 run、不调模型）",
  async () => {
    const stub = await startLoopbackStub([]);
    try {
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = path.join(makeTempDir("review-pi-cli-mr-"), "VUL4J-1.diff");
      writeFileSync(mrFile, goldenFixture("vul4j-1.diff"), "utf8");

      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
          "--skill-only",
        ],
        stubEnv(stub.baseUrl),
      );

      expect(run.status).toBe(1);
      expect(run.stderr).toContain("--skill-only 需要至少一个 Skill 输入");
      // 不落 run：任务目录下没有任何产物
      expect(existsSync(path.join(outDir, CLI_TASK_ID, "runs"))).toBe(false);
    } finally {
      await stub.close();
    }
  },
  120_000,
);

// ---- 统一检视会话（Unified Review Session）----
test(
  "统一检视会话：默认只写 session-<runId>.jsonl，旧 session 产物默认关闭",
  async () => {
    const stub = await startLoopbackStub(oneFindingCorpus());
    try {
      const cwd = makeTempDir("review-pi-cli-unified-");
      const outDir = makeTempDir("review-pi-cli-out-");
      const mrFile = writeMr(goldenFixture("vul4j-1.diff"));
      const configText = `${JSON.stringify(
        {
          version: 1,
          reviewer: { apiKey: SENTINEL_KEY, baseUrl: stub.baseUrl },
          model: { default: REVIEW_MODEL_ID },
          limits: { findingScope: { enabled: false } },
        },
        null,
        2,
      )}\n`;
      const run = await runBin(
        [
          "review",
          "--repo",
          repoFixturePath("sample"),
          "--mr-diff",
          mrFile,
          "--taskId",
          CLI_TASK_ID,
          "--tasks-dir",
          outDir,
        ],
        { cwd, configText },
      );
      expect(run.status).toBe(0);
      const outcome = JSON.parse(run.stdout) as { runId: string };
      const runsDir = cliRunsDir(outDir);
      const unified = path.join(runsDir, `session-${outcome.runId}.jsonl`);
      expect(existsSync(unified)).toBe(true);
      // 默认四类旧 session 产物不生成
      expect(existsSync(path.join(runsDir, `session-${outcome.runId}.json`))).toBe(false);
      expect(existsSync(path.join(runsDir, "opencode"))).toBe(false);
      expect(existsSync(path.join(runsDir, "opencode-trace"))).toBe(false);
      expect(existsSync(path.join(cwd, ".review-pi-session.json"))).toBe(false);

      const record = JSON.parse(readFileSync(path.join(runsDir, "run.json"), "utf8")) as {
        sessionFile?: string;
      };
      expect(record.sessionFile).toBe(`session-${outcome.runId}.jsonl`);

      const lines = readFileSync(unified, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(lines[0]).toMatchObject({
        type: "meta",
        schemaVersion: 1,
        kind: "review-session",
        runId: outcome.runId,
        taskId: CLI_TASK_ID,
        caseId: "VUL4J-1",
        source: "mr",
        command: "review",
      });
      const events = lines.filter((line) => line.type === "event");
      const kinds = new Set(events.map((line) => line.kind as string));
      for (const kind of ["run.start", "llm.request", "llm.response", "message", "phase.start", "span.start"]) {
        expect(kinds.has(kind), `missing ${kind}`).toBe(true);
      }
      expect(lines.some((line) => line.type === "session")).toBe(true);
      expect(lines.at(-2)).toMatchObject({ type: "snapshot" });
      expect(lines.at(-1)).toMatchObject({
        type: "run.end",
        runId: outcome.runId,
        status: "succeeded",
      });
      // 凭据禁止落盘
      expect(readFileSync(unified, "utf8")).not.toContain(SENTINEL_KEY);
      // 序号 / 事件 ID 唯一递增
      const seqs = lines.map((line) => line.seq as number);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    } finally {
      await stub.close();
    }
  },
  180_000,
);
