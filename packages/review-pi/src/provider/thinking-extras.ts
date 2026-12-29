// 按模型 id 前缀解析「关思考」请求体附加字段（配置驱动，不做供应商硬编码）。
//
// 为什么不在锁档适配层：这些是一次性调用，不经 pi-ai 序列化缝；不同 OpenAI
// 兼容服务关闭思维链的字段并不统一（`chat_template_kwargs` / `thinking` / …），
// 统一由 `limits.thinking.off` 映射，用户可按自己的供应商补充；是否对某个
// 调用类别生效由 `limits.thinking.categories` 控制（ADR-0131）。
//
// 匹配规则：模型 id 按 `/` 分段（覆盖 `Pro/deepseek-ai/DeepSeek-V3` 这类带
// 路由前缀的写法），任一段以映射键开头（大小写不敏感）即命中；多个命中取
// 最长键。未命中返回 undefined —— 未知协议一个字段都不发，行为与改动前一致。
//
// 供应商拒绝 extras（HTTP 400/422）时的摘除回退在 `one-shot-llm` 层完成，
// 本模块只负责「类别 + 模型 id → extras」这层纯映射。

import type {
  ThinkingCategory,
  ThinkingEffort,
  ThinkingEffortMap,
  ThinkingLimits,
} from "../shared/config-limits.js";

export interface ThinkingExtras {
  /** 命中的映射键（小写），用于留痕 / 排障 */
  readonly matchedPrefix: string;
  readonly extras: Readonly<Record<string, unknown>>;
}

/** 类别开关 + 模型前缀映射 → 要注入的 extras；类别 on / 未命中的前缀都返回 undefined */
export function thinkingExtrasFor(
  category: ThinkingCategory,
  modelId: string,
  limits: ThinkingLimits,
): Readonly<Record<string, unknown>> | undefined {
  if (limits.categories[category] !== "off") {
    return undefined;
  }
  return resolveThinkingOffExtras(modelId, limits.off)?.extras;
}

export function resolveThinkingOffExtras(
  modelId: string,
  mapping: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): ThinkingExtras | undefined {
  const segments = modelId.toLowerCase().split("/");
  let best: ThinkingExtras | undefined;
  for (const [prefix, extras] of Object.entries(mapping)) {
    const needle = prefix.trim().toLowerCase();
    if (needle === "" || Object.keys(extras).length === 0) {
      continue;
    }
    if (!segments.some((segment) => segment.startsWith(needle))) {
      continue;
    }
    if (best === undefined || needle.length > best.matchedPrefix.length) {
      best = { matchedPrefix: needle, extras };
    }
  }
  return best;
}

/** 按模型前缀解析主 agent 思考档位；未命中回退既有锁档 high。 */
export function resolveThinkingEffort(
  modelId: string,
  mapping: ThinkingEffortMap,
  fallback: ThinkingEffort = "high",
): { readonly effort: ThinkingEffort; readonly matchedPrefix?: string } {
  const segments = modelId.toLowerCase().split("/");
  let best: { readonly prefix: string; readonly effort: ThinkingEffort } | undefined;
  for (const [prefix, effort] of Object.entries(mapping)) {
    const needle = prefix.trim().toLowerCase();
    if (needle === "") {
      continue;
    }
    if (!segments.some((segment) => segment.startsWith(needle))) {
      continue;
    }
    if (best === undefined || needle.length > best.prefix.length) {
      best = { prefix: needle, effort };
    }
  }
  if (best === undefined) {
    return { effort: fallback };
  }
  return { effort: best.effort, matchedPrefix: best.prefix };
}
