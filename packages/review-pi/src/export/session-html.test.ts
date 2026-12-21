import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, expect, test } from "vitest";

import { exportSessionHtml } from "./session-html.js";
import { exportSessions } from "./session-export.js";
import { writeSessionIndex } from "./session-index.js";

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

const RUN_ID = "20261221_101500_000";
const SAMPLE_JSONL = [
  JSON.stringify({ type: "meta", schemaVersion: 1, runId: RUN_ID, taskId: "t-html", command: "review" }),
  JSON.stringify({ type: "event", seq: 1, eventId: "e1", kind: "run.start", ts: 1 }),
  JSON.stringify({ type: "run.end", seq: 2, eventId: "e2", status: "succeeded", ts: 2 }),
  "",
].join("\n");

function makeUnifiedRun(tasksRoot: string, taskId = "t-html"): string {
  const runs = path.join(tasksRoot, taskId, "runs");
  mkdirSync(runs, { recursive: true });
  const session = path.join(runs, `session-${RUN_ID}.jsonl`);
  writeFileSync(session, SAMPLE_JSONL, "utf8");
  writeFileSync(
    path.join(runs, "run.json"),
    JSON.stringify({ source: "mr", runId: RUN_ID, sessionFile: `session-${RUN_ID}.jsonl` }),
    "utf8",
  );
  return session;
}

async function indexRun(cwd: string, tasksRoot: string, taskId = "t-html"): Promise<void> {
  await writeSessionIndex(cwd, {
    version: 2,
    taskId,
    tasksDir: tasksRoot,
    runId: RUN_ID,
    repo: path.join(cwd, "repo"),
    updatedAt: "2026-12-21T10:15:00.000Z",
    mains: [path.join(tasksRoot, taskId, "runs", `session-${RUN_ID}.json`)],
    skills: [],
  });
}

function embeddedRawGz(html: string): string {
  const match = /window\.__SESSION_EMBED__ = (\{.*?\});<\/script>/s.exec(html);
  if (!match?.[1]) {
    throw new Error("embedded session payload not found");
  }
  const embed = JSON.parse(match[1]) as { rawGz: string };
  return embed.rawGz;
}

test("--html：缺省写到统一会话同目录的 {taskId}_session.html，内嵌原始 JSONL 可还原", async () => {
  const cwd = makeTempDir("review-pi-html-");
  const tasksRoot = path.join(cwd, "tasks");
  const source = makeUnifiedRun(tasksRoot);
  await indexRun(cwd, tasksRoot);

  const result = await exportSessionHtml({ cwd });
  expect(result.source).toBe(source);
  expect(result.output).toBe(path.join(path.dirname(source), `t-html_session.html`));
  expect(result.copiedTo).toBeUndefined();
  expect(existsSync(result.output)).toBe(true);

  const html = readFileSync(result.output, "utf8");
  expect(html).not.toContain("/*__SESSION_EMBED__*/");
  expect(html).toContain("检视会话回放");
  expect(html).toContain("导出 session JSONL");
  const rawGz = embeddedRawGz(html);
  expect(gunzipSync(Buffer.from(rawGz, "base64")).toString("utf8")).toBe(SAMPLE_JSONL);
  const embed = /window\.__SESSION_EMBED__ = (\{.*?\});<\/script>/s.exec(html);
  expect(embed?.[1]).toContain(`"file":"t-html_session.jsonl"`);
});

test("--html --path：写到目标目录并返回目标绝对路径", async () => {
  const cwd = makeTempDir("review-pi-html-path-");
  const tasksRoot = path.join(cwd, "tasks");
  makeUnifiedRun(tasksRoot);
  await indexRun(cwd, tasksRoot);

  const result = await exportSessionHtml({ cwd, destPath: "out/html" });
  const expected = path.join(cwd, "out", "html", `t-html_session.html`);
  expect(result.output).toBe(expected);
  expect(result.copiedTo).toBe(path.join(cwd, "out", "html"));
  expect(existsSync(expected)).toBe(true);
});

test("--jsonl --path：统一会话复制为 <taskId>_session.jsonl", async () => {
  const cwd = makeTempDir("review-pi-jsonl-copy-");
  const tasksRoot = path.join(cwd, "tasks");
  const source = makeUnifiedRun(tasksRoot);
  await indexRun(cwd, tasksRoot);

  const result = await exportSessions({ cwd, requireUnified: true, destPath: "out" });
  const target = path.join(cwd, "out", "t-html_session.jsonl");
  expect(result.returned).toEqual([target]);
  expect(readFileSync(target, "utf8")).toBe(readFileSync(source, "utf8"));
});

test("--html / --jsonl：没有统一检视会话时人话报错，不回退旧格式", async () => {
  const cwd = makeTempDir("review-pi-html-missing-");
  const tasksRoot = path.join(cwd, "tasks");
  const runs = path.join(tasksRoot, "old", "runs");
  mkdirSync(runs, { recursive: true });
  writeFileSync(path.join(runs, "run.json"), JSON.stringify({ source: "mr" }), "utf8");
  await writeSessionIndex(cwd, {
    version: 2,
    taskId: "old",
    tasksDir: tasksRoot,
    runId: RUN_ID,
    repo: path.join(cwd, "repo"),
    updatedAt: "2026-12-21T10:15:00.000Z",
    mains: [path.join(runs, `session-${RUN_ID}.json`)],
    skills: [],
  });

  await expect(exportSessionHtml({ cwd })).rejects.toThrow(/没有统一检视会话 JSONL/);
  await expect(exportSessions({ cwd, requireUnified: true })).rejects.toThrow(/没有统一检视会话 JSONL/);
});

test("--html 内嵌 JSON 转义 </script>，避免会话内容截断页面脚本", async () => {
  const cwd = makeTempDir("review-pi-html-escape-");
  const tasksRoot = path.join(cwd, "tasks");
  const runs = path.join(tasksRoot, "t-html", "runs");
  mkdirSync(runs, { recursive: true });
  const malicious = `${SAMPLE_JSONL}</script><script>window.__PWNED__=1</script>\n`;
  writeFileSync(path.join(runs, `session-${RUN_ID}.jsonl`), malicious, "utf8");
  writeFileSync(
    path.join(runs, "run.json"),
    JSON.stringify({ source: "mr", runId: RUN_ID, sessionFile: `session-${RUN_ID}.jsonl` }),
    "utf8",
  );
  await indexRun(cwd, tasksRoot);

  const result = await exportSessionHtml({ cwd });
  const html = readFileSync(result.output, "utf8");
  expect(html).not.toContain("window.__PWNED__");
  expect(gunzipSync(Buffer.from(embeddedRawGz(html), "base64")).toString("utf8")).toBe(malicious);
});
