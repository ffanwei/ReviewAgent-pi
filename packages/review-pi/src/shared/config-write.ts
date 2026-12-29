// 配置文件回写（smoke 的 thinking-off 探测结果）：JSONC 保注释的最小修改。
//
// 只改 `limits.thinking.off.<prefix>` 一个叶子；用 jsonc-parser 的
// modify + applyEdits，按原文件的 EOL / 缩进做局部编辑，注释与其它键不动。
// 写入走同目录临时文件 + rename，避免半写坏配置；绝不打印配置内容。

import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { applyEdits, modify, parse } from "jsonc-parser";
import type { ThinkingEffort } from "./config-limits.js";

export interface ThinkingOffWriteResult {
  readonly changed: boolean;
  readonly prefix: string;
  readonly extras: Readonly<Record<string, unknown>>;
}

export interface ThinkingEffortWriteResult {
  readonly changed: boolean;
  readonly prefix: string;
  readonly effort: ThinkingEffort;
}

/**
 * 选择写回用的模型前缀：优先复用已有键里最长的大小写不敏感前缀；
 * 没有命中时取模型 id 最后一段的第一段（deepseek-v4-flash → deepseek）。
 */
export function thinkingPrefixFor(modelId: string, existing: readonly string[]): string {
  const normalized = modelId.trim().toLowerCase();
  const matches = existing
    .map((key) => key.trim())
    .filter((key) => key !== "" && normalized.startsWith(key.toLowerCase()))
    .sort((left, right) => right.length - left.length);
  if (matches[0] !== undefined) {
    return matches[0];
  }
  const tail = normalized.split("/").pop() ?? normalized;
  const token = tail.split(/[-.:]/)[0] ?? tail;
  return token === "" ? normalized : token;
}

/**
 * 把 thinking-off 字段写入配置文件的 `limits.thinking.off.<prefix>`。
 * 已与目标值一致时返回 `changed: false`，不做 IO 写。
 */
export function writeThinkingOffMapping(
  path: string,
  modelId: string,
  extras: Readonly<Record<string, unknown>>,
): ThinkingOffWriteResult {
  const text = readFileSync(path, "utf8");
  const parsed: unknown = parse(text, [], { allowTrailingComma: true, disallowComments: false });
  const root = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const limits = asRecord(root.limits);
  const thinking = asRecord(limits?.thinking);
  const thinkingOff = asRecord(thinking?.off);
  const prefix = thinkingPrefixFor(modelId, thinkingOff !== undefined ? Object.keys(thinkingOff) : []);

  const current = thinkingOff?.[prefix];
  if (current !== undefined && canonicalJson(current) === canonicalJson(extras)) {
    return { changed: false, prefix, extras };
  }

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const edits = modify(text, ["limits", "thinking", "off", prefix], extras, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol },
  });
  const next = applyEdits(text, edits);
  const tmp = join(dirname(path), `.${basename(path)}.${String(process.pid)}.${String(Date.now())}.tmp`);
  let mode: number | undefined;
  try {
    mode = statSync(path).mode;
  } catch {
    mode = undefined;
  }
  writeFileSync(tmp, next, {
    encoding: "utf8",
    ...(mode !== undefined ? { mode } : {}),
  });
  try {
    renameSync(tmp, path);
  } catch {
    rmSync(path, { force: true });
    renameSync(tmp, path);
  }
  return { changed: true, prefix, extras };
}

/**
 * 把 smoke 实测可用的主 agent 思考档位写入
 * `limits.thinking.effort.<prefix>`（值为 `omit` 或具体档位）。
 * 前缀优先复用已有 effort 键或 off 键中的最长匹配，避免同一模型写出新前缀。
 */
export function writeThinkingEffortMapping(
  path: string,
  modelId: string,
  effort: ThinkingEffort,
): ThinkingEffortWriteResult {
  const text = readFileSync(path, "utf8");
  const parsed: unknown = parse(text, [], { allowTrailingComma: true, disallowComments: false });
  const root = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const limits = asRecord(root.limits);
  const thinking = asRecord(limits?.thinking);
  const thinkingEffort = asRecord(thinking?.effort);
  const thinkingOff = asRecord(thinking?.off);
  const existingPrefixes = [
    ...Object.keys(thinkingEffort ?? {}),
    ...Object.keys(thinkingOff ?? {}),
  ];
  const prefix = thinkingPrefixFor(modelId, existingPrefixes);

  const current = thinkingEffort?.[prefix];
  if (current === effort) {
    return { changed: false, prefix, effort };
  }

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const edits = modify(text, ["limits", "thinking", "effort", prefix], effort, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol },
  });
  const next = applyEdits(text, edits);
  const tmp = join(dirname(path), `.${basename(path)}.${String(process.pid)}.${String(Date.now())}.tmp`);
  let mode: number | undefined;
  try {
    mode = statSync(path).mode;
  } catch {
    mode = undefined;
  }
  writeFileSync(tmp, next, {
    encoding: "utf8",
    ...(mode !== undefined ? { mode } : {}),
  });
  try {
    renameSync(tmp, path);
  } catch {
    rmSync(path, { force: true });
    renameSync(tmp, path);
  }
  return { changed: true, prefix, effort };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
