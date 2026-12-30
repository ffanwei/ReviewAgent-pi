import { describe, expect, test } from "vitest";
import {
  assertDiffWithinCharLimit,
  filterDiffForReview,
  formatMrFilterNotice,
  listChangedFilePaths,
  MrDiffTooLargeError,
  normalizeDiffPathForRegex,
  toMrFilterRecord,
} from "./mr-input.js";

const SOURCE = [
  "diff --git a/src/A.java b/src/A.java",
  "--- a/src/A.java",
  "+++ b/src/A.java",
  "@@ -1,2 +1,3 @@",
  " class A {",
  "+  int x;",
  " }",
].join("\n");

const LOCKFILE = [
  "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
  "--- a/pnpm-lock.yaml",
  "+++ b/pnpm-lock.yaml",
  "@@ -1,2 +1,2 @@",
  "-lockfileVersion: '5.4'",
  "+lockfileVersion: '6.0'",
].join("\n");

function block(path: string, body: readonly string[] = ["@@ -1 +1 @@", "-a", "+b"]): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    ...body,
  ].join("\n");
}

describe("filterDiffForReview：整块剔除噪声（绝不切 hunk）", () => {
  test("lockfile：源码块逐字节保留，剔除块记账", () => {
    const input = `${SOURCE}\n${LOCKFILE}`;
    const result = filterDiffForReview(input);
    expect(result.diff).toBe(SOURCE);
    expect(result.dropped).toEqual([{ path: "pnpm-lock.yaml", reason: "lockfile" }]);
    expect(result.droppedChars).toBe(input.length - SOURCE.length);
  });

  test("生成目录 / 生成代码后缀：reason = generated", () => {
    const input = [SOURCE, block("node_modules/pkg/index.js"), block("src/Api.generated.java")].join("\n");
    const result = filterDiffForReview(input);
    expect(result.dropped).toEqual([
      { path: "node_modules/pkg/index.js", reason: "generated" },
      { path: "src/Api.generated.java", reason: "generated" },
    ]);
    expect(result.diff).toBe(SOURCE);
  });

  test("minified：reason = minified（优先于 generated）", () => {
    const result = filterDiffForReview(block("dist/app.min.js"));
    expect(result.dropped).toEqual([{ path: "dist/app.min.js", reason: "minified" }]);
    expect(result.diff).toBe("");
  });

  test("二进制块：reason = binary", () => {
    const input = [
      "diff --git a/assets/logo.png b/assets/logo.png",
      "Binary files a/assets/logo.png and b/assets/logo.png differ",
    ].join("\n");
    const result = filterDiffForReview(input);
    expect(result.dropped).toEqual([{ path: "assets/logo.png", reason: "binary" }]);
    expect(result.diff).toBe("");
  });

  test("hunk 体里以 `--- ` / `+++ ` 开头的增删行不误判为新文件头", () => {
    const input = block("src/A.java", [
      "@@ -1,3 +1,3 @@",
      "--- old comment",
      "+++ new comment",
      " context",
    ]);
    const result = filterDiffForReview(input);
    expect(result.dropped).toEqual([]);
    expect(result.diff).toBe(input);
  });

  test("无命中：返回原串（调用方可用 === 判零介入）", () => {
    const result = filterDiffForReview(SOURCE);
    expect(result.diff).toBe(SOURCE);
    expect(result.dropped).toEqual([]);
    expect(result.droppedChars).toBe(0);
  });

  test("没有 diff --git 头时退回 `--- `/`+++ `/`@@ ` 文件头对", () => {
    const plain = ["--- a/yarn.lock", "+++ b/yarn.lock", "@@ -1 +1 @@", "-a", "+b"].join("\n");
    const result = filterDiffForReview(plain);
    expect(result.dropped).toEqual([{ path: "yarn.lock", reason: "lockfile" }]);
    expect(result.diff).toBe("");
  });
});

describe("filterDiffForReview：limits.mrFilter.excludeGlobs（ADR-0069）", () => {
  test("裸后缀 glob（*.md）只比文件名：任意目录下的 md 都剔除", () => {
    const input = [SOURCE, block("README.md"), block("docs/guide/intro.md")].join("\n");
    const result = filterDiffForReview(input, { excludeGlobs: ["*.md"] });
    expect(result.diff).toBe(SOURCE);
    expect(result.dropped).toEqual([
      { path: "README.md", reason: "exclude" },
      { path: "docs/guide/intro.md", reason: "exclude" },
    ]);
  });

  test("**/*.md 与 *.md 等价：根文件与深层文件都命中", () => {
    const input = [block("README.md"), block("docs/guide/intro.md"), block("src/A.md")].join("\n");
    const result = filterDiffForReview(input, { excludeGlobs: ["**/*.md"] });
    expect(result.dropped.map((entry) => entry.path)).toEqual([
      "README.md",
      "docs/guide/intro.md",
      "src/A.md",
    ]);
  });

  test("目录 glob（docs/**）：只命中该目录，不误伤同名前缀", () => {
    const input = [block("docs/a.md"), block("docs/x/y.md"), block("docs-old/b.md")].join("\n");
    const result = filterDiffForReview(input, { excludeGlobs: ["docs/**"] });
    expect(result.dropped.map((entry) => entry.path)).toEqual(["docs/a.md", "docs/x/y.md"]);
  });

  test("大小写不敏感；未命中的文件逐字节保留", () => {
    const input = [SOURCE, block("CHANGELOG.MD")].join("\n");
    const result = filterDiffForReview(input, { excludeGlobs: ["*.md"] });
    expect(result.diff).toBe(SOURCE);
    expect(result.dropped).toEqual([{ path: "CHANGELOG.MD", reason: "exclude" }]);
  });

  test("空数组 / 未传 = 不排除（原串返回）", () => {
    expect(filterDiffForReview(SOURCE, { excludeGlobs: [] }).diff).toBe(SOURCE);
    expect(filterDiffForReview(SOURCE).dropped).toEqual([]);
  });

  test("原因优先级：内置原因（generated / test）先于 exclude", () => {
    const input = [block("node_modules/pkg/README.md"), block("docs/notes.md")].join("\n");
    const result = filterDiffForReview(input, { excludeGlobs: ["*.md"], skipTestFiles: true });
    expect(result.dropped).toEqual([
      { path: "node_modules/pkg/README.md", reason: "generated" },
      { path: "docs/notes.md", reason: "exclude" },
    ]);
  });

  test("审计记账：exclude 计数进入固定原因键", () => {
    const input = [SOURCE, block("docs/a.md"), block("docs/b.md")].join("\n");
    const record = toMrFilterRecord(filterDiffForReview(input, { excludeGlobs: ["**/*.md"] }));
    expect(record?.reasons).toEqual({
      lockfile: 0,
      generated: 0,
      minified: 0,
      binary: 0,
      test: 0,
      exclude: 2,
      "not-included": 0,
      "regex-exclude": 0,
    });
    expect(record?.paths).toEqual([
      { path: "docs/a.md", reason: "exclude" },
      { path: "docs/b.md", reason: "exclude" },
    ]);
  });
});

describe("assertDiffWithinCharLimit：入口体积门", () => {
  test("界内放行、超限抛人话错误、null 关门", () => {
    expect(() => assertDiffWithinCharLimit("x".repeat(10), 10)).not.toThrow();
    expect(() => assertDiffWithinCharLimit("x".repeat(11), 10)).toThrow(/MR diff 过大/);
    expect(() => assertDiffWithinCharLimit("x".repeat(11), 10)).toThrow(/maxDiffChars/);
    expect(() => assertDiffWithinCharLimit("x".repeat(1_000), null)).not.toThrow();
  });

  test("超限抛结构化 MrDiffTooLargeError（CLI 据此走「跳过检视 + 上报空意见 + 固定总结」）", () => {
    try {
      assertDiffWithinCharLimit("x".repeat(11), 10);
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(MrDiffTooLargeError);
      expect((error as MrDiffTooLargeError).kind).toBe("diff-too-large");
      expect((error as MrDiffTooLargeError).diffLength).toBe(11);
      expect((error as MrDiffTooLargeError).maxChars).toBe(10);
    }
  });
});

describe("toMrFilterRecord / formatMrFilterNotice", () => {
  test("无剔除 => undefined（审计缺席省键）", () => {
    expect(toMrFilterRecord(filterDiffForReview(SOURCE))).toBeUndefined();
  });

  test("计数、固定原因键序、paths 截断 20 条", () => {
    const input = Array.from({ length: 25 }, (_, index) => block(`pkg-${String(index)}/yarn.lock`)).join("\n");
    const record = toMrFilterRecord(filterDiffForReview(input));
    expect(record).toBeDefined();
    expect(record?.droppedFiles).toBe(25);
    expect(record?.paths).toHaveLength(20);
    expect(record?.reasons).toEqual({
      lockfile: 25,
      generated: 0,
      minified: 0,
      binary: 0,
      test: 0,
      exclude: 0,
      "not-included": 0,
      "regex-exclude": 0,
    });
    expect(formatMrFilterNotice(record!)).toContain("lockfile=25");
  });
});

describe("测试文件跳过（limits.testFiles.skip）", () => {
  const TEST_FILE = block("src/test/java/com/example/FooTest.java");
  const SPEC_FILE = block("web/src/button.spec.tsx");
  const PROD_FILE = block("src/main/java/com/example/Foo.java");

  test("缺省 skip=true：测试文件整块剔除，生产文件逐字节保留", () => {
    const input = [PROD_FILE, TEST_FILE, SPEC_FILE].join("\n");
    const result = filterDiffForReview(input);
    expect(result.diff).toBe(PROD_FILE);
    expect(result.dropped).toEqual([
      { path: "src/test/java/com/example/FooTest.java", reason: "test" },
      { path: "web/src/button.spec.tsx", reason: "test" },
    ]);
  });

  test("显式 skip=false：测试文件原样保留（零介入）", () => {
    const input = [PROD_FILE, TEST_FILE, SPEC_FILE].join("\n");
    const result = filterDiffForReview(input, { skipTestFiles: false });
    expect(result.diff).toBe(input);
    expect(result.dropped).toEqual([]);
    expect(result.droppedChars).toBe(0);
  });

  test("testdata 目录按测试文件剔除，test-fixtures 仍不被误剔除", () => {
    const fixture = block("testdata/baselines/reference/importTag3.types");
    const helpers = block("src/test-fixtures/helper.ts");
    const result = filterDiffForReview([fixture, helpers].join("\n"));
    expect(result.dropped).toEqual([
      { path: "testdata/baselines/reference/importTag3.types", reason: "test" },
    ]);
    expect(result.diff).toBe(helpers);
  });

  test("审计 reasons 固定含 test 键", () => {
    const record = toMrFilterRecord(
      filterDiffForReview([PROD_FILE, TEST_FILE].join("\n"), { skipTestFiles: true }),
    );
    expect(record?.reasons).toEqual({
      lockfile: 0,
      generated: 0,
      minified: 0,
      binary: 0,
      test: 1,
      exclude: 0,
      "not-included": 0,
      "regex-exclude": 0,
    });
    expect(formatMrFilterNotice(record!)).toContain("test=1");
  });
});

describe("listChangedFilePaths：过滤前的变更文件全集（ADR-0068）", () => {
  test("含被预过滤剔除的文件，按 diff 顺序去重", () => {
    const input = [
      block("src/main/java/Foo.java"),
      block("src/test/java/FooTest.java"),
      block("pnpm-lock.yaml"),
      block("src/main/java/Foo.java"),
      block("assets/logo.png"),
    ].join("\n");
    expect(listChangedFilePaths(input)).toEqual([
      "src/main/java/Foo.java",
      "src/test/java/FooTest.java",
      "pnpm-lock.yaml",
      "assets/logo.png",
    ]);
    // 显式关闭测试文件跳过时，过滤只额外剔除 lockfile；变更全集仍是 5 个
    expect(
      filterDiffForReview(input, { skipTestFiles: false }).dropped.map((entry) => entry.path),
    ).toEqual(["pnpm-lock.yaml"]);
  });

  test("删除文件退回旧侧路径；无法识别的块不进结果", () => {
    const deleted = [
      "diff --git a/old/Removed.java b/old/Removed.java",
      "deleted file mode 100644",
      "--- a/old/Removed.java",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-class Removed {}",
    ].join("\n");
    expect(listChangedFilePaths(deleted)).toEqual(["old/Removed.java"]);
    expect(listChangedFilePaths("")).toEqual([]);
    expect(listChangedFilePaths("not a diff")).toEqual([]);
  });

  test("二进制块按块头取路径", () => {
    const binary = [
      "diff --git a/assets/logo.png b/assets/logo.png",
      "new file mode 100644",
      "index 0000000..1111111",
      "Binary files /dev/null and b/assets/logo.png differ",
    ].join("\n");
    expect(listChangedFilePaths(binary)).toEqual(["assets/logo.png"]);
  });
});

describe("检视范围正则（ADR-0078）", () => {
  const include = (patterns: readonly string[]) => ({ source: "cli" as const, patterns });
  const configInclude = (patterns: readonly string[]) => ({ source: "config" as const, patterns });

  test("include：OR 语义，未命中的块记 not-included", () => {
    const input = [block("src/A.java"), block("pkg/B.ts"), block("docs/C.md")].join("\n");
    const result = filterDiffForReview(input, { includeFilter: include(["^src/", "^pkg/"]) });
    expect(result.diff).toBe([block("src/A.java"), block("pkg/B.ts")].join("\n"));
    expect(result.dropped).toEqual([{ path: "docs/C.md", reason: "not-included" }]);
  });

  test("include 命中即越过 test / generated / 配置 excludeGlobs 启发式", () => {
    const input = [
      block("src/A.java"),
      block("src/A.test.ts"),
      block("src/Api.generated.java"),
      block("docs/guide.md"),
    ].join("\n");
    const result = filterDiffForReview(input, {
      includeFilter: include(["^(src|docs)/"]),
      excludeGlobs: ["**/*.md"],
      skipTestFiles: true,
    });
    expect(result.dropped).toEqual([]);
    expect(result.diff).toBe(input);
  });

  test("exclude 压过 include：命中记 regex-exclude", () => {
    const input = [block("src/A.java"), block("src/A.test.ts")].join("\n");
    const result = filterDiffForReview(input, {
      includeFilter: include(["^src/"]),
      excludeFilter: include(["\\.test\\.ts$"]),
    });
    expect(result.diff).toBe(block("src/A.java"));
    expect(result.dropped).toEqual([{ path: "src/A.test.ts", reason: "regex-exclude" }]);
  });

  test("只有 exclude：与内置/配置排除并存", () => {
    const input = [block("src/A.java"), block("vendor/lib.js"), block("src/gen.ts")].join("\n");
    const result = filterDiffForReview(input, {
      excludeFilter: include(["^src/gen\\.ts$"]),
    });
    expect(result.dropped).toEqual([
      { path: "vendor/lib.js", reason: "generated" },
      { path: "src/gen.ts", reason: "regex-exclude" },
    ]);
  });

  test("binary 恒剔：即使命中 include", () => {
    const binary = [
      "diff --git a/assets/logo.png b/assets/logo.png",
      "new file mode 100644",
      "Binary files /dev/null and b/assets/logo.png differ",
    ].join("\n");
    const result = filterDiffForReview(binary, { includeFilter: include(["assets/"]) });
    expect(result.dropped).toEqual([{ path: "assets/logo.png", reason: "binary" }]);
  });

  test("归一化：git 引号 + 八进制路径按 UTF-8 还原后再匹配", () => {
    const cjk = [
      'diff --git "a/\\344\\270\\255\\346\\226\\207.md" "b/\\344\\270\\255\\346\\226\\207.md"',
      '--- "a/\\344\\270\\255\\346\\226\\207.md"',
      '+++ "b/\\344\\270\\255\\346\\226\\207.md"',
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n");
    const result = filterDiffForReview(cjk, { includeFilter: include(["^中文\\.md$"]) });
    expect(result.dropped).toEqual([]);
    expect(result.diff).toBe(cjk);
    expect(normalizeDiffPathForRegex('"b/\\344\\270\\255\\346\\226\\207.md"')).toBe("中文.md");
  });

  test("审计：规则原文进 filters；0 剔除也留痕", () => {
    const input = block("src/A.java");
    const result = filterDiffForReview(input, {
      includeFilter: configInclude(["^src/"]),
      excludeFilter: include(["\\.test\\."]),
    });
    const record = toMrFilterRecord(result);
    expect(record?.droppedFiles).toBe(0);
    expect(record?.filters).toEqual({
      include: { source: "config", patterns: ["^src/"] },
      exclude: { source: "cli", patterns: ["\\.test\\."] },
    });
  });
});
