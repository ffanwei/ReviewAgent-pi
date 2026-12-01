import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import { expect, test } from "vitest";

import { thinkingPrefixFor, writeThinkingOffMapping } from "./config-write.js";

function tempConfig(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "review-pi-config-write-"));
  const path = join(dir, "PiAgent.jsonc");
  writeFileSync(path, text, "utf8");
  return path;
}

function parsedThinkingOff(path: string): Record<string, unknown> | undefined {
  const parsed = parse(readFileSync(path, "utf8"), [], {
    allowTrailingComma: true,
    disallowComments: false,
  }) as { limits?: { thinking?: { off?: Record<string, unknown> } } };
  return parsed.limits?.thinking?.off;
}

test("thinkingPrefixFor：优先已有键的最长前缀，未知模型取首段", () => {
  expect(thinkingPrefixFor("deepseek-v4-flash", ["deepseek", "glm"])).toBe("deepseek");
  expect(thinkingPrefixFor("deepseek/v4-flash", ["deepseek"])).toBe("deepseek");
  expect(thinkingPrefixFor("qwen3-coder", ["qwen"])).toBe("qwen");
  expect(thinkingPrefixFor("acme-v1", ["deepseek"])).toBe("acme");
});

test("写回 thinkingOff：只改目标叶子，保留注释与其它键", () => {
  const path = tempConfig(`{
  // 顶部注释：秘密只写这里
  "reviewer": { "apiKey": "sentinel" },
  "limits": {
    "thinking": {
      "categories": { "coverage-repair": "off" }, // 类别开关
      "off": {
        "deepseek": { "thinking": { "type": "disabled" } }
      }
    },
    "coverage": { "repair": { "enabled": false } }
  }
}
`);
  const result = writeThinkingOffMapping(path, "deepseek-v4-flash", {
    chat_template_kwargs: { enable_thinking: false },
  });
  expect(result).toMatchObject({ changed: true, prefix: "deepseek" });
  const text = readFileSync(path, "utf8");
  expect(text).toContain("// 顶部注释：秘密只写这里");
  expect(text).toContain("// 类别开关");
  expect(text).toContain('"apiKey": "sentinel"');
  expect(parsedThinkingOff(path)).toEqual({
    deepseek: { chat_template_kwargs: { enable_thinking: false } },
  });
});

test("写回 thinkingOff：值已一致 → changed=false 且不动文件", () => {
  const text = `{
  "limits": { "thinking": {
    "off": { "deepseek": { "thinking": { "type": "disabled" } } }
  } }
}
`;
  const path = tempConfig(text);
  const result = writeThinkingOffMapping(path, "deepseek-v4-flash", {
    thinking: { type: "disabled" },
  });
  expect(result.changed).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("写回 thinkingOff：CRLF 文件保持 CRLF", () => {
  const path = tempConfig(
    `{\r\n  "limits": { "thinking": { "off": {} } }\r\n}\r\n`,
  );
  writeThinkingOffMapping(path, "acme-v1", { enable_thinking: false });
  const text = readFileSync(path, "utf8");
  expect(text).toContain("\r\n");
  expect(text.replace(/\r\n/g, "")).not.toContain("\n");
  expect(parsedThinkingOff(path)).toEqual({ acme: { enable_thinking: false } });
});
