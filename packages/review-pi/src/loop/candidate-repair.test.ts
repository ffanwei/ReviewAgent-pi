import { expect, test } from "vitest";
import type { FetchFunction } from "@earendil-works/pi-ai";

import type { RetryPolicy } from "../shared/llm-retry.js";
import { createCandidateRepair } from "./candidate-repair.js";

// 有界一次性候选修复（P1 步骤 3）：只修信封字段，绝不编造证据；
// 调用失败 / 解析失败一律返回空数组，原候选继续走拦截链。

const NO_WAIT: RetryPolicy = {
  maxAttempts: 1,
  baseDelayMs: 0,
  maxDelayMs: 0,
  maxRetryAfterMs: 0,
};

function llm(fetch: FetchFunction): Parameters<typeof createCandidateRepair>[0] {
  return {
    baseUrl: "https://gw.example.com/v1",
    apiKey: "sk-repair-sentinel",
    modelId: "deepseek-v4-flash",
    timeoutMs: 5_000,
    retry: NO_WAIT,
    fetch,
  };
}

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("返回候选数组；提示词禁止编造证据且请求走结构化输出", async () => {
  const bodies: string[] = [];
  const fetch: FetchFunction = async (_url, init) => {
    bodies.push(String(init?.body ?? ""));
    return completion(
      JSON.stringify({
        candidates: [{ ...{}, id: "F001", severity: "P1", category: "CORRECTNESS" }],
      }),
    );
  };
  const repair = createCandidateRepair(llm(fetch));
  const candidates = await repair({ round: 1, candidates: [{ id: "F001" }] });

  expect(candidates).toHaveLength(1);
  const body = JSON.parse(bodies[0] ?? "{}") as {
    response_format?: { type?: string };
    messages?: { content?: string }[];
  };
  expect(body.response_format).toEqual({ type: "json_object" });
  const system = body.messages?.[0]?.content ?? "";
  expect(system).toContain("绝不编造输入中不存在的 evidence、行号、文件路径、代码摘录或符号");
  expect(system).toContain("原样保留输入 id");
  expect(system).not.toContain("sk-repair-sentinel");
});

test("wireExtras（candidate-repair 关思考）进入请求体", async () => {
  const bodies: string[] = [];
  const fetch: FetchFunction = async (_url, init) => {
    bodies.push(String(init?.body ?? ""));
    return completion(JSON.stringify({ candidates: [] }));
  };
  const repair = createCandidateRepair({
    ...llm(fetch),
    wireExtras: { thinking: { type: "disabled" } },
  });
  await repair({ round: 1, candidates: [{ id: "F001" }] });
  const body = JSON.parse(bodies[0] ?? "{}") as { thinking?: unknown };
  expect(body.thinking).toEqual({ type: "disabled" });
});

test("HTTP 失败 → 空数组（不外溢到检视链）", async () => {
  const fetch: FetchFunction = async () => new Response("bad request", { status: 400 });
  const repair = createCandidateRepair(llm(fetch));
  await expect(repair({ round: 1, candidates: [{ id: "F001" }] })).resolves.toEqual([]);
});

test("回包不是合法 JSON → 空数组", async () => {
  const fetch: FetchFunction = async () => completion("not json at all");
  const repair = createCandidateRepair(llm(fetch));
  await expect(repair({ round: 1, candidates: [{ id: "F001" }] })).resolves.toEqual([]);
});

test("回包第一次非法、重发后合法 → 返回修复候选，最多两次调用", async () => {
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    return calls === 1
      ? completion("not json at all")
      : completion(
          JSON.stringify({
            candidates: [{ id: "F001", severity: "P1", category: "可靠性" }],
          }),
        );
  };
  const repair = createCandidateRepair(llm(fetch));
  const candidates = await repair({ round: 1, candidates: [{ id: "F001" }] });
  expect(calls).toBe(2);
  expect(candidates).toEqual([{ id: "F001", severity: "P1", category: "可靠性" }]);
});

test("回包重复键折叠候选 → 空数组，不静默返回最后一条", async () => {
  const fetch: FetchFunction = async () =>
    completion('{"candidates":[{"id":"F001","id":"F002","id":"F003"}]}');
  const repair = createCandidateRepair(llm(fetch));
  await expect(
    repair({ round: 1, candidates: [{ id: "F001" }, { id: "F002" }, { id: "F003" }] }),
  ).resolves.toEqual([]);
});

test("空候选集：不发请求", async () => {
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    return completion('{"candidates":[]}');
  };
  const repair = createCandidateRepair(llm(fetch));
  await expect(repair({ round: 1, candidates: [] })).resolves.toEqual([]);
  expect(calls).toBe(0);
});
