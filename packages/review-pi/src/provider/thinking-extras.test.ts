import { expect, test } from "vitest";

import { resolveThinkingOffExtras } from "./thinking-extras.js";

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
