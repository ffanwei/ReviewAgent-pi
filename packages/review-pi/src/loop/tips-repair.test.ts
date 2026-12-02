import { expect, test } from "vitest";
import type { FetchFunction } from "@earendil-works/pi-ai";

import type { Finding } from "../contracts/finding.js";
import type { RetryPolicy } from "../shared/llm-retry.js";
import {
  applyTipsFormatRepair,
  createTipsFormatRepair,
  type TipsFormatRepairFn,
} from "./tips-repair.js";

const NO_WAIT: RetryPolicy = {
  maxAttempts: 1,
  baseDelayMs: 0,
  maxDelayMs: 0,
  maxRetryAfterMs: 0,
};

const VALID_REVIEW =
  "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽后无法再打开文件。";
const VALID_SUGGESTION =
  "#### [重构思路]\n\n在错误路径上 defer Close。\n\n#### [修改示例]\n\n```go\ndefer f.Close()\n```";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F001",
    severity: "P1",
    category: "可靠性",
    file: "src/a.ts",
    line: 1,
    title: "文件句柄泄漏",
    description: "错误路径没有关闭文件句柄。",
    evidence: ["src/a.ts:1 const f = open(path)"],
    rule: "RES-001",
    confidence: 0.8,
    tips: {
      review: "[缺陷类型] 文件句柄泄漏。影响评估：fd 耗尽。",
      suggestion: "[重构思路] 加 defer。代码示例：`defer f.Close()`",
      subcategory: "资源释放",
    },
    ...overrides,
  };
}

test("无模型修复：确定性转四段式并留痕", async () => {
  const outcome = await applyTipsFormatRepair({ findings: [finding()], round: 1 });
  expect(outcome.usedOneShot).toBe(false);
  expect(outcome.findings[0]?.tips).toEqual({
    review: "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
    suggestion: "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n`defer f.Close()`",
    subcategory: "资源释放",
  });
  expect(outcome.audit).toMatchObject({ checked: 1, deterministic: 1, oneShot: 0, unresolved: 0 });
});

test("确定性修复后仍缺小节：一次模型修复采用结果", async () => {
  const calls: unknown[] = [];
  const repair: TipsFormatRepairFn = async (request) => {
    calls.push(request);
    return [{ id: "F001", review: VALID_REVIEW, suggestion: VALID_SUGGESTION }];
  };
  const outcome = await applyTipsFormatRepair({
    findings: [finding({ tips: { review: "#### [问题描述]\n\n泄漏。", suggestion: "", subcategory: "资源释放" } })],
    round: 1,
    repair,
  });
  expect(calls).toHaveLength(1);
  expect(outcome.usedOneShot).toBe(true);
  expect(outcome.findings[0]?.tips?.review).toBe(VALID_REVIEW);
  expect(outcome.findings[0]?.tips?.suggestion).toBe(VALID_SUGGESTION);
  expect(outcome.audit).toMatchObject({ checked: 1, deterministic: 0, oneShot: 1, unresolved: 0 });
});

test("模型修复仍不合格：保留原文并计入 unresolved", async () => {
  const repair: TipsFormatRepairFn = async () => [
    { id: "F001", review: "只有一句话。", suggestion: "" },
  ];
  const original = finding({ tips: { review: "#### [问题描述]\n\n泄漏。", suggestion: "", subcategory: "资源释放" } });
  const outcome = await applyTipsFormatRepair({ findings: [original], round: 1, repair });
  expect(outcome.findings[0]).toBe(original);
  expect(outcome.audit).toMatchObject({
    oneShot: 0,
    unresolved: 1,
    unresolvedCandidates: ["F001"],
  });
});

test("归一化兜底生成的 tips（review=description 且 suggestion 为空）不触发模型请求", async () => {
  let called = false;
  const repair: TipsFormatRepairFn = async () => {
    called = true;
    return [];
  };
  const outcome = await applyTipsFormatRepair({
    findings: [
      finding({
        description: "错误路径没有关闭文件句柄。",
        tips: { review: "错误路径没有关闭文件句柄。", suggestion: "", subcategory: "" },
      }),
    ],
    round: 1,
    repair,
  });
  expect(called).toBe(false);
  expect(outcome.usedOneShot).toBe(false);
  expect(outcome.findings[0]?.tips?.review).toBe("错误路径没有关闭文件句柄。");
  expect(outcome.audit).toMatchObject({ unresolved: 1 });
});

test("createTipsFormatRepair：解析合法回包并再次确定性校验", async () => {
  const fetch: FetchFunction = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({
                tips: [{ id: "F001", review: VALID_REVIEW, suggestion: VALID_SUGGESTION }],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const repair = createTipsFormatRepair({
    baseUrl: "https://gw.example.com/v1",
    apiKey: "sk-repair-sentinel",
    modelId: "deepseek-v4-flash",
    timeoutMs: 5_000,
    retry: NO_WAIT,
    fetch,
  });
  expect(
    await repair({
      round: 1,
      candidates: [
        {
          id: "F001",
          title: "文件句柄泄漏",
          description: "错误路径没有关闭文件句柄。",
          evidence: ["src/a.ts:1 const f = open(path)"],
          review: "泄漏。",
          suggestion: "",
        },
      ],
    }),
  ).toEqual([{ id: "F001", review: VALID_REVIEW, suggestion: VALID_SUGGESTION }]);
});
