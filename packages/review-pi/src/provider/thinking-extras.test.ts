import { expect, test } from "vitest";

import type { ThinkingLimits } from "../shared/config-limits.js";
import {
  resolveThinkingEffort,
  resolveThinkingOffExtras,
  thinkingExtrasFor,
} from "./thinking-extras.js";

const MAPPING = {
  deepseek: { chat_template_kwargs: { enable_thinking: false } },
  qwen: { chat_template_kwargs: { enable_thinking: false } },
  glm: { thinking: { type: "disabled" } },
  "deepseek-v4-pro": { thinking: { type: "disabled" } },
} as const;

test("裸模型 id：按段前缀命中", () => {
  expect(resolveThinkingOffExtras("deepseek-v4-flash", MAPPING)).toEqual({
    matchedPrefix: "deepseek",
    extras: { chat_template_kwargs: { enable_thinking: false } },
  });
  expect(resolveThinkingOffExtras("glm-5.3-flash", MAPPING)?.matchedPrefix).toBe("glm");
});

test("带路由 / 供应商前缀：任一分段命中即可（大小写不敏感）", () => {
  expect(resolveThinkingOffExtras("Pro/deepseek-ai/DeepSeek-V3", MAPPING)?.matchedPrefix).toBe(
    "deepseek",
  );
  expect(resolveThinkingOffExtras("openrouter/qwen/qwen3-coder", MAPPING)?.matchedPrefix).toBe(
    "qwen",
  );
});

test("多命中取最长键（更具体的映射优先）", () => {
  expect(resolveThinkingOffExtras("deepseek-v4-pro", MAPPING)).toEqual({
    matchedPrefix: "deepseek-v4-pro",
    extras: { thinking: { type: "disabled" } },
  });
});

test("未命中 / 空映射 / 空 extras：返回 undefined（未知协议一个字段都不发）", () => {
  expect(resolveThinkingOffExtras("claude-sonnet-5-5", MAPPING)).toBeUndefined();
  expect(resolveThinkingOffExtras("deepseek-v4-flash", {})).toBeUndefined();
  expect(resolveThinkingOffExtras("deepseek-v4-flash", { deepseek: {} })).toBeUndefined();
});

test("段前缀不等于子串：`xdeepseek` 不命中 deepseek", () => {
  expect(resolveThinkingOffExtras("vendor-xdeepseek-model", MAPPING)).toBeUndefined();
});

test("按类别开关：off 才注入，on / 未命中前缀都不发字段（ADR-0131）", () => {
  const limits: ThinkingLimits = {
    categories: {
      agent: "off",
      "coverage-repair": "off",
      "candidate-repair": "on",
      "reply-repair": "off",
      summary: "on",
      "history-verdict": "off",
    },
    off: MAPPING,
    effort: {},
  };
  expect(thinkingExtrasFor("coverage-repair", "deepseek-v4-flash", limits)).toEqual({
    chat_template_kwargs: { enable_thinking: false },
  });
  expect(thinkingExtrasFor("reply-repair", "glm-5.3-flash", limits)).toEqual({
    thinking: { type: "disabled" },
  });
  expect(thinkingExtrasFor("candidate-repair", "deepseek-v4-flash", limits)).toBeUndefined();
  expect(thinkingExtrasFor("summary", "deepseek-v4-flash", limits)).toBeUndefined();
  expect(thinkingExtrasFor("history-verdict", "claude-sonnet-5-5", limits)).toBeUndefined();
});

test("resolveThinkingEffort：按模型段前缀最长匹配，未命中回退 high", () => {
  const mapping = { qwen: "omit", "qwen3-pro": "xhigh", deepseek: "medium" } as const;
  expect(resolveThinkingEffort("qwen3.8-27b", mapping)).toEqual({
    effort: "omit",
    matchedPrefix: "qwen",
  });
  expect(resolveThinkingEffort("vendor/qwen3-pro", mapping)).toEqual({
    effort: "xhigh",
    matchedPrefix: "qwen3-pro",
  });
  expect(resolveThinkingEffort("deepseek-v4-flash", mapping)).toEqual({
    effort: "medium",
    matchedPrefix: "deepseek",
  });
  expect(resolveThinkingEffort("claude-sonnet-5-5", mapping)).toEqual({ effort: "high" });
});
