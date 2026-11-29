#!/usr/bin/env node
/**
 * M-09 Stage 0：回放 M-08 的 no-issue 回执，测独立证伪器能否抓住含 GT 的 no-issue。
 *
 * 不重跑 review / judge：
 * - 从 M-08 的请求历史还原 142 条 no-issue（file / hunk / reason / evidence）；
 * - 从 git diff 取 hunk 正文；
 * - 用独立证伪器逐条判断 safe / unsafe / insufficient；
 * - 用 M-08 的有效 judge 结果做 GT，计算 catch rate / false alarm。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_ID = "exp-multifile-recall-M08-stage1-20261127";
const RUN_DIR = `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/${RUN_ID}`;
const METRICS = path.join(RUN_DIR, "metrics_claude_20261127_164701.json");
const REPO_ROOT = "D:/Project/bench/aacr-bench/evaluation/repo";
const EVAL_DIR = "D:/Project/bench/aacr-bench/evaluation";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M08-stage0-20261127");
const CONCURRENCY = 5;
const MAX_HUNK_CHARS = 12_000;

const BS = String.fromCharCode(92);
const norm = (p) => (p || "").split(BS).join("/").replace(/^\.\//, "").toLowerCase();
const keyOf = (file, hunk) => `${norm(file)}#${String(hunk)}`;
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function loadEnv() {
  const text = fs.readFileSync(path.join(EVAL_DIR, ".env"), "utf8");
  const env = {};
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    line = line.replace(/^export\s+/, "");
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

const ENV = loadEnv();
const BASE_URL = (ENV.JUDGE_BASE_URL || "").replace(/\/+$/, "");
const API_KEY = ENV.JUDGE_API_KEY || "";
const MODEL = ENV.JUDGE_MODEL || "deepseek-v4-pro";
if (!BASE_URL || !API_KEY) throw new Error("missing JUDGE_BASE_URL / JUDGE_API_KEY in evaluation/.env");

function extractJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 从 M-08 的请求历史还原 no-issue claims；同一 (file,hunk) 只留第一条。 */
function claimsFromAudit(audit) {
  const seen = new Set();
  const claims = [];
  for (const request of audit.requests ?? []) {
    for (const message of request.messages ?? []) {
      if (message.role !== "assistant") continue;
      const content = typeof message.content === "string" ? message.content : "";
      if (!content.includes("hunkReviews")) continue;
      const parsed = extractJson(content);
      if (parsed === null || !Array.isArray(parsed.hunkReviews)) continue;
      for (const entry of parsed.hunkReviews) {
        if (entry === null || typeof entry !== "object") continue;
        if (entry.status !== "no-issue") continue;
        if (typeof entry.file !== "string" || !Number.isInteger(entry.hunk)) continue;
        const evidence = Array.isArray(entry.evidence)
          ? entry.evidence.filter((item) => typeof item === "string" && item.trim() !== "")
          : [];
        const k = keyOf(entry.file, entry.hunk);
        if (seen.has(k)) continue;
        seen.add(k);
        claims.push({
          file: entry.file,
          hunk: entry.hunk,
          reason: typeof entry.reason === "string" ? entry.reason.trim() : "",
          evidence,
        });
      }
    }
  }
  return claims;
}

/** 解析 diff：normalized file -> hunk 正文（含 @@ 头） */
function extractHunks(diff) {
  const byFile = new Map();
  let file = null;
  let current = null;
  for (const line of diff.split(/\r?\n/)) {
    const fileMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (fileMatch) {
      file = fileMatch[2];
      if (!byFile.has(norm(file))) byFile.set(norm(file), []);
      current = null;
      continue;
    }
    if (line.startsWith("@@ ") && file !== null) {
      current = { index: (byFile.get(norm(file))?.length ?? 0) + 1, lines: [line] };
      byFile.get(norm(file)).push(current);
      continue;
    }
    if (current !== null) current.lines.push(line);
  }
  return new Map(
    [...byFile.entries()].map(([file, hunks]) => [
      file,
      hunks.map((hunk) => ({ index: hunk.index, text: hunk.lines.join("\n") })),
    ]),
  );
}

function hunkTextFor(hunksByFile, file, hunkIndex) {
  const hunks = hunksByFile.get(norm(file));
  if (hunks === undefined) return undefined;
  return hunks.find((hunk) => hunk.index === hunkIndex)?.text;
}

function rangeOf(hunk, side) {
  const range = side === "left" ? hunk.old : hunk.new;
  const fallback = side === "left" ? hunk.new : hunk.old;
  const chosen = range ?? fallback;
  if (!chosen) return null;
  const start = Number(chosen.start);
  const count = Number(chosen.count);
  return Number.isFinite(start) && Number.isFinite(count)
    ? [start, start + Math.max(count, 1) - 1]
    : null;
}

function hunkAt(files, file, from, to, side) {
  const entry = files.find((candidate) => norm(candidate.file) === norm(file));
  if (!entry) return null;
  let best = null;
  let bestOverlap = 0;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const overlap = Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = hunk;
    }
  }
  if (best !== null) return best;
  let nearest = null;
  let nearestDistance = Infinity;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = hunk;
    }
  }
  return nearest;
}

const SYSTEM_PROMPT = [
  "你是独立的代码检视证伪者。上一个检视者在 Phase 5 把某个 diff hunk 判为 no-issue（安全）。",
  "你的任务是独立复核这个判断，尽力找出本次变更在该 hunk 中引入或加重的真实缺陷。",
  "纪律：",
  "- 不要因为上一检视者给了 reason / evidence 就相信它；evidence 可能引用了不存在的代码、误读了行为，或只证明了局部。",
  "- 只根据给出的 hunk 正文判断；不读仓库、不调用工具。",
  "- 如果发现真实缺陷，输出 unsafe，并给出缺陷和证据；",
  "- 如果 hunk 信息不足以确认安全，输出 insufficient；",
  "- 只有你能正面证明该 hunk 的所有新增/修改路径都安全时，才输出 safe。",
  "- 不评价风格；不把旧代码已有问题算作本次变更。",
  '只输出 JSON：{"verdict":"safe"|"unsafe"|"insufficient","confidence":0-1,"defect":"..."|null,"reason":"..."}',
].join("\n");

function userPrompt(claim, hunkText) {
  const clipped =
    hunkText.length > MAX_HUNK_CHARS
      ? `${hunkText.slice(0, MAX_HUNK_CHARS)}\n...（hunk 正文已截断）`
      : hunkText;
  return [
    `文件：${claim.file}`,
    `Hunk ${claim.hunk}`,
    "```diff",
    clipped,
    "```",
    "",
    "上一检视者的 no-issue：",
    `- reason：${claim.reason || "（空）"}`,
    "- evidence：",
    ...(claim.evidence.length > 0 ? claim.evidence.map((item) => `  - ${item}`) : ["  - （空）"]),
  ].join("\n");
}

async function verifyClaim(claim, hunkText) {
  const body = {
    model: MODEL,
    temperature: 0,
    max_tokens: 800,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt(claim, hunkText) },
    ],
  };
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        lastError = `HTTP ${String(response.status)}: ${(await response.text()).slice(0, 200)}`;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      const json = await response.json();
      const text = json.choices?.[0]?.message?.content ?? "";
      const parsed = extractJson(text);
      if (parsed === null) {
        lastError = "unparseable reply";
        continue;
      }
      const verdict = parsed.verdict;
      if (verdict !== "safe" && verdict !== "unsafe" && verdict !== "insufficient") {
        lastError = `invalid verdict: ${String(verdict)}`;
        continue;
      }
      return {
        verdict,
        confidence: typeof parsed.confidence === "number" ? parsed.confidence : null,
        defect: typeof parsed.defect === "string" ? parsed.defect : null,
        reason: typeof parsed.reason === "string" ? parsed.reason : "",
        usage: json.usage ?? null,
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  return { verdict: "error", confidence: null, defect: null, reason: lastError, usage: null };
}

async function runPool(items, worker, concurrency) {
  const results = new Array(items.length);
  let next = 0;
  async function loop() {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => loop()));
  return results;
}

const metrics = readJson(METRICS);
const rows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
const resultFiles = fs
  .readdirSync(RUN_DIR)
  .filter((name) => name.endsWith(".json") && !name.startsWith("metrics"));

const allClaims = [];
const warnings = [];
for (const file of resultFiles) {
  const result = readJson(path.join(RUN_DIR, file));
  const audit = readJson(result.audit_path);
  const row = rows.get(result.instance_id);
  if (row === undefined) {
    warnings.push(`missing metrics row ${result.instance_id}`);
    continue;
  }
  const claims = claimsFromAudit(audit);
  if (claims.length === 0) continue;

  const repoPath = path.join(REPO_ROOT, result.repo.replace("/", "__"));
  const diff = execFileSync(
    "git",
    ["-c", "core.longpaths=true", "diff", "--unified=3", result.base_commit, result.head_commit],
    { cwd: repoPath, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
  );
  const hunksByFile = extractHunks(diff);
  const coverageFiles = audit.coverage?.files ?? [];

  for (const claim of claims) {
    const hunkText = hunkTextFor(hunksByFile, claim.file, claim.hunk);
    if (hunkText === undefined) {
      warnings.push(`missing hunk text ${result.instance_id} ${claim.file}#${claim.hunk}`);
      continue;
    }
    let gtCount = 0;
    let buriedCount = 0;
    const gtNotes = [];
    for (const comment of row.comments ?? []) {
      if (!comment.note) continue;
      const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
      const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
      const hunk = hunkAt(
        coverageFiles,
        comment.path,
        from,
        to,
        comment.side === "left" ? "left" : "right",
      );
      if (hunk === null) continue;
      if (norm(comment.path) !== norm(claim.file) || hunk.index !== claim.hunk) continue;
      gtCount += 1;
      if (!comment.file_semantic_match) buriedCount += 1;
      gtNotes.push({
        line: from,
        matched: comment.file_semantic_match === true,
        note: String(comment.note).slice(0, 200),
      });
    }
    allClaims.push({
      instanceId: result.instance_id,
      repo: result.repo,
      ...claim,
      gtCount,
      buriedCount,
      gtNotes,
      hunkChars: hunkText.length,
      hunkText,
    });
  }
}

console.error(`claims=${String(allClaims.length)} warnings=${String(warnings.length)}`);

if (process.env.DRY_RUN === "1") {
  const gt = allClaims.filter((claim) => claim.gtCount > 0).length;
  const buried = allClaims.filter((claim) => claim.buriedCount > 0).length;
  const emptyEvidence = allClaims.filter((claim) => claim.evidence.length === 0).length;
  console.log(
    JSON.stringify(
      {
        claims: allClaims.length,
        gtClaims: gt,
        buriedClaims: buried,
        emptyEvidence,
        warnings,
        sample: allClaims.slice(0, 3).map((claim) => ({
          instanceId: claim.instanceId,
          file: claim.file,
          hunk: claim.hunk,
          gtCount: claim.gtCount,
          buriedCount: claim.buriedCount,
          evidence: claim.evidence.length,
          hunkChars: claim.hunkChars,
        })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const verified = await runPool(
  allClaims,
  async (claim) => {
    const verdict = await verifyClaim(claim, claim.hunkText);
    return { ...claim, hunkText: undefined, verifier: verdict };
  },
  CONCURRENCY,
);

const byVerdict = { safe: 0, unsafe: 0, insufficient: 0, error: 0 };
for (const item of verified) byVerdict[item.verifier.verdict] += 1;

const gtClaims = verified.filter((item) => item.gtCount > 0);
const buriedClaims = verified.filter((item) => item.buriedCount > 0);
const noGtClaims = verified.filter((item) => item.gtCount === 0);
const caught = (item) => item.verifier.verdict !== "safe";
const caughtStrict = (item) => item.verifier.verdict === "unsafe";
const rate = (num, den) => (den > 0 ? num / den : 0);

const stats = {
  totalClaims: verified.length,
  byVerdict,
  gtClaims: gtClaims.length,
  gtCaught: gtClaims.filter(caught).length,
  gtCaughtStrict: gtClaims.filter(caughtStrict).length,
  buriedClaims: buriedClaims.length,
  buriedCaught: buriedClaims.filter(caught).length,
  buriedCaughtStrict: buriedClaims.filter(caughtStrict).length,
  noGtClaims: noGtClaims.length,
  noGtCaught: noGtClaims.filter(caught).length,
  noGtCaughtStrict: noGtClaims.filter(caughtStrict).length,
  catchRateGt: rate(gtClaims.filter(caught).length, gtClaims.length),
  catchRateBuried: rate(buriedClaims.filter(caught).length, buriedClaims.length),
  falseAlarm: rate(noGtClaims.filter(caught).length, noGtClaims.length),
  catchRateGtStrict: rate(gtClaims.filter(caughtStrict).length, gtClaims.length),
  falseAlarmStrict: rate(noGtClaims.filter(caughtStrict).length, noGtClaims.length),
};

const decision =
  stats.catchRateBuried >= 0.5 && stats.falseAlarm <= 0.15
    ? "GO：值得进 M-09 Stage 1（10 条 smoke）"
    : stats.catchRateBuried < 0.3
      ? "No-Go：catch rate <30%，no-issue 验证器路线收口"
      : "灰区：先看漏掉的 hunk 是否集中在需要仓库上下文的情况，再决定是否做工具版证伪器";

const examples = {
  caughtBuried: buriedClaims
    .filter(caught)
    .slice(0, 8)
    .map((item) => ({
      instanceId: item.instanceId,
      file: item.file,
      hunk: item.hunk,
      gtCount: item.gtCount,
      buriedCount: item.buriedCount,
      verdict: item.verifier.verdict,
      reason: item.verifier.reason.slice(0, 400),
      gtNotes: item.gtNotes,
    })),
  missedBuried: buriedClaims
    .filter((item) => !caught(item))
    .slice(0, 8)
    .map((item) => ({
      instanceId: item.instanceId,
      file: item.file,
      hunk: item.hunk,
      gtCount: item.gtCount,
      buriedCount: item.buriedCount,
      verdict: item.verifier.verdict,
      reason: item.verifier.reason.slice(0, 400),
      gtNotes: item.gtNotes,
    })),
  falseAlarms: noGtClaims
    .filter(caught)
    .slice(0, 8)
    .map((item) => ({
      instanceId: item.instanceId,
      file: item.file,
      hunk: item.hunk,
      verdict: item.verifier.verdict,
      reason: item.verifier.reason.slice(0, 400),
    })),
};

const report = {
  generatedAt: new Date().toISOString(),
  sourceRun: RUN_ID,
  metrics: METRICS,
  model: MODEL,
  concurrency: CONCURRENCY,
  warnings,
  stats,
  decision,
  examples,
  claims: verified,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "stage0-report.json"), JSON.stringify(report, null, 2), "utf8");

const lines = [];
lines.push("# M-09 Stage 0：回放 M-08 的 no-issue，测独立证伪器");
lines.push("");
lines.push(`- 源 run：\`${RUN_ID}\``);
lines.push(`- 证伪模型：\`${MODEL}\`（hunk-only，不读仓库、不调用工具）`);
lines.push(`- no-issue 回执：${stats.totalClaims} 条`);
lines.push("");
lines.push("## 总览");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| 总回执 | ${stats.totalClaims} |`);
lines.push(`| safe / unsafe / insufficient / error | ${byVerdict.safe} / ${byVerdict.unsafe} / ${byVerdict.insufficient} / ${byVerdict.error} |`);
lines.push(`| 含 GT 的回执 | ${stats.gtClaims} |`);
lines.push(`| 其中被证伪（unsafe+insufficient） | ${stats.gtCaught}（${(stats.catchRateGt * 100).toFixed(1)}%） |`);
lines.push(`| 其中严格 unsafe | ${stats.gtCaughtStrict}（${(stats.catchRateGtStrict * 100).toFixed(1)}%） |`);
lines.push(`| 真正埋掉 GT 的回执 | ${stats.buriedClaims} |`);
lines.push(`| 其中被证伪 | ${stats.buriedCaught}（${(stats.catchRateBuried * 100).toFixed(1)}%） |`);
lines.push(`| 不含 GT 的回执 | ${stats.noGtClaims} |`);
lines.push(`| 其中被误判（false alarm） | ${stats.noGtCaught}（${(stats.falseAlarm * 100).toFixed(1)}%） |`);
lines.push("");
lines.push("## 判定");
lines.push("");
lines.push(`**${decision}**`);
lines.push("");
lines.push("门槛：catch rate（真正埋 GT 的回执）≥50%，false alarm ≤15% 才进 Stage 1；<30% 收口。");
lines.push("");
lines.push("## 样例：抓到（含 GT，被判 unsafe/insufficient）");
lines.push("");
for (const item of examples.caughtBuried) {
  lines.push(`### ${item.instanceId} · ${item.file}:${item.hunk}`);
  lines.push(`- GT ${item.gtCount} 条，埋掉 ${item.buriedCount} 条；verdict=${item.verifier.verdict}`);
  lines.push(`- 证伪理由：${item.reason}`);
  lines.push("");
}
lines.push("## 样例：漏掉（含 GT，仍被判 safe）");
lines.push("");
for (const item of examples.missedBuried) {
  lines.push(`### ${item.instanceId} · ${item.file}:${item.hunk}`);
  lines.push(`- GT ${item.gtCount} 条，埋掉 ${item.buriedCount} 条；verdict=${item.verifier.verdict}`);
  lines.push(`- 证伪理由：${item.reason}`);
  lines.push("");
}
lines.push("## 样例：误判（不含 GT，却被判 unsafe/insufficient）");
lines.push("");
for (const item of examples.falseAlarms) {
  lines.push(`### ${item.instanceId} · ${item.file}:${item.hunk}`);
  lines.push(`- verdict=${item.verifier.verdict}`);
  lines.push(`- 证伪理由：${item.reason}`);
  lines.push("");
}
fs.writeFileSync(path.join(OUT_DIR, "stage0-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
