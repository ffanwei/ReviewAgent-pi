import { expect, test } from "vitest";
import { evidenceCodeSegments, groundFindingEvidence } from "./evidence-grounding.js";

const FILE = [
  "public class Foo {",
  "  void run() {",
  "    const value = compute(alpha, beta);",
  "    if (value == null) { return; }",
  "  }",
  "}",
].join("\n");

function ground(evidence: readonly string[], file: string | null = FILE) {
  return groundFindingEvidence({ evidence }, file, 30);
}

test("整段逐字命中 → grounded", () => {
  const result = ground(["src/Foo.java:3 — const value = compute(alpha, beta);"]);
  expect(result.status).toBe("grounded");
  expect(result.matchedEntries).toBe(1);
});

test("多行 / 分号 / 省略号拼接仍可定位 → grounded", () => {
  const result = ground([
    "src/Foo.java:3-4 — const value = compute(alpha, beta); ... if (value == null) { return; }",
  ]);
  expect(result.status).toBe("grounded");
});

test("代码后追加中文解释 → 前缀窗口命中，仍 grounded", () => {
  const result = ground([
    "src/Foo.java:3 — const value = compute(alpha, beta); 这里可能返回 null，需要判空。",
  ]);
  expect(result.status).toBe("grounded");
});

test("纯中文描述没有代码片段 → unverified", () => {
  const result = ground(["src/Foo.java:3 — 这里可能返回空值，需要增加判空逻辑。"]);
  expect(result.status).toBe("unverified");
  expect(evidenceCodeSegments("src/Foo.java:3 — 这里可能返回空值，需要增加判空逻辑。")).toEqual([]);
});

test("编造代码 → unverified", () => {
  const result = ground(["src/Foo.java:3 — const value = totallyFabricated(input);"]);
  expect(result.status).toBe("unverified");
});

test("文件不可读 → unverifiable（调用方 fail-open）", () => {
  const result = ground(["src/Foo.java:3 — const value = compute(alpha, beta);"], null);
  expect(result.status).toBe("unverifiable");
});

test("多行代码每条独立匹配；中文说明行被跳过", () => {
  const segments = evidenceCodeSegments(
    "a.ts:1 — const x = 1;\n这是说明\nconst y = 2;",
  );
  expect(segments).toEqual(["const x = 1", "const y = 2"]);
});

test("中文说明 + 反引号代码（混合格式）→ grounded", () => {
  const result = ground([
    "src/Foo.java:3 — 这里会计算 `const value = compute(alpha, beta);`，需要检查空值",
  ]);
  expect(result.status).toBe("grounded");
});

test("去掉中文说明后的代码仍可定位 → grounded", () => {
  const result = ground([
    "src/Foo.java:3 — fabs(line.y) 与 fabs(line.x) 两个分支都返回 true",
  ]);
  const result2 = groundFindingEvidence(
    { evidence: ["src/Foo.java:3 — const value = compute(alpha, beta); 这里可能返回 null"] },
    FILE,
    30,
  );
  expect(result.status).toBe("unverified"); // 文件里没有 fabs；不应误判
  expect(result2.status).toBe("grounded");
});

test("line N / 冒号 / 无破折号引用格式仍可定位 → grounded", () => {
  expect(ground(["line 3: const value = compute(alpha, beta);"]).status).toBe("grounded");
  expect(ground(["src/Foo.java:3: const value = compute(alpha, beta);"]).status).toBe("grounded");
  expect(ground(["src/Foo.java:3 const value = compute(alpha, beta);"]).status).toBe("grounded");
});

test("跨文件 evidence：cited file 可读且匹配 → grounded", () => {
  const cited = "const external = helper(alpha);";
  const result = groundFindingEvidence(
    { evidence: ["src/Other.java:1 — const external = helper(alpha);"] },
    FILE,
    30,
    { file: "src/Foo.java", readFile: (path) => (path === "src/Other.java" ? cited : null) },
  );
  expect(result.status).toBe("grounded");
});

test("跨文件 evidence：cited file 不可读 → unverifiable（不是 unverified）", () => {
  const result = groundFindingEvidence(
    { evidence: ["src/Other.java:1 — const external = helper(alpha);"] },
    FILE,
    30,
    { file: "src/Foo.java", readFile: () => null },
  );
  expect(result.status).toBe("unverifiable");
});

test("反引号短代码片段仍可匹配（如 exit 0）", () => {
  const result = groundFindingEvidence(
    { evidence: ["scripts/run.sh:1 — cleanup 中固定执行 `exit 0`"] },
    "#!/bin/sh\ncleanup() {\n  exit 0\n}\n",
    30,
    { file: "scripts/run.sh", readFile: () => null },
  );
  expect(result.status).toBe("grounded");
});

test("编造的代码即使加反引号仍为 unverified", () => {
  const result = ground(["src/Foo.java:3 — `const value = totallyFabricated(input);`"]);
  expect(result.status).toBe("unverified");
});

test("行感知：短片段在引用行附近命中 → grounded", () => {
  const longFile = [
    "#!/bin/sh",
    "cleanup() {",
    "  rm -rf \"$TMP\"",
    "  exit 0",
    "}",
  ].join("\n");
  const result = groundFindingEvidence(
    { evidence: ["scripts/run.sh:4 — cleanup 中固定执行 `exit 0`"] },
    longFile,
    30,
  );
  expect(result.status).toBe("grounded");
});

test("行感知：短片段不在引用行附近（远处同名代码）→ unverified", () => {
  const lines = ["#!/bin/sh", "main() {", "  echo hi", "}", ...Array.from({ length: 25 }, (_, i) => `# filler ${i}`), "  exit 0"];
  const result = groundFindingEvidence(
    { evidence: ["scripts/run.sh:2 — 脚本末尾固定执行 `exit 0`"] },
    lines.join("\n"),
    30,
  );
  expect(result.status).toBe("unverified");
});

test("行感知：长片段行号偏差时回退全文件匹配 → grounded", () => {
  const lines = ["public class Foo {", "  // cited line is off", ...Array.from({ length: 15 }, (_, i) => `  // filler ${i}`), "  void run() { const distant = computeSomething(alphaValue, betaValue); }", "}"];
  const result = groundFindingEvidence(
    { evidence: ["src/Foo.java:2 — const distant = computeSomething(alphaValue, betaValue);"] },
    lines.join("\n"),
    30,
  );
  expect(result.status).toBe("grounded");
});

test("行感知：多行范围引用在结束行附近命中 → grounded", () => {
  const lines = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "  return compute(x);"];
  const result = groundFindingEvidence(
    { evidence: ["src/Foo.java:8-11 — return compute(x);"] },
    lines.join("\n"),
    30,
  );
  expect(result.status).toBe("grounded");
});
