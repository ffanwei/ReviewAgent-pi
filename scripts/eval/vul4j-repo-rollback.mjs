#!/usr/bin/env node
/**
 * VUL4J 仓级回滚召回评测：把修复后快照回滚成漏洞态，再跑 `repo-review` 全仓检视。
 *
 * 与 vul4j-eval.mjs 的区别：
 *   - 那个是 MR/diff 级（只看补丁）；
 *   - 这个是仓级：`git apply -R` 撤销修复 → 扫整个仓库 → 命中按回滚后的行号判定。
 *
 * 关键处理：truth 行号是 **fixed 侧**，回滚后行号会漂移；本脚本解析修复 diff，
 * 把每个 truth 位置映射成 base 侧行号（`-` 行直接对应；纯新增块取插入点）。
 *
 * 用法：
 *   node scripts/eval/vul4j-repo-rollback.mjs --dry-run --cases VUL4J-57
 *   node scripts/eval/vul4j-repo-rollback.mjs --cases VUL4J-57 --config C:/Users/Li/.PiAgent/PiAgent2.jsonc
 *   node scripts/eval/vul4j-repo-rollback.mjs --cases VUL4J-57,VUL4J-25 --out repo-diff-skill-result/vul4j-repo-rollback/<stamp>
 *
 * 产物：<out>/<caseId>/{repo,result.json,metrics.json} + <out>/metrics.json + <out>/report.md
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REVIEW_PI_BIN = join(REPO_ROOT, "packages", "review-pi", "bin", "review-pi.js");
const CASES_PATH_DEFAULT = join(REPO_ROOT, "data", "vul4j", "target-cases.json");
const DIFFS_DIR = join(REPO_ROOT, ".cache", "datasets", "vul4j-diffs");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function fail(message) {
  process.stderr.write(`[vul4j-repo-rollback] ${message}\n`);
  process.exit(1);
}

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${String(d.getFullYear())}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function normalizePath(value) {
  return String(value ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
}

/** 从 diff 文本判断路径前缀层数：有 `a/`/`b/` 用 -p1，否则 -p0。 */
function detectStripLevel(diffText) {
  if (/^diff --git a\//m.test(diffText) || /^--- a\//m.test(diffText) || /^\+\+\+ b\//m.test(diffText)) {
    return 1;
  }
  return 0;
}

/** 去掉二进制文件块（GIT binary patch / Binary files），否则 git apply 会整体失败。 */
function sanitizeDiff(diffText) {
  const lines = diffText.split(/\r?\n/);
  const hasGitHeader = lines.some((line) => line.startsWith("diff --git "));
  const blocks = [];
  let current = [];
  const flush = () => {
    if (current.length === 0) return;
    const text = current.join("\n");
    if (!/GIT binary patch|^Binary files .* differ$/m.test(text)) blocks.push(text);
    current = [];
  };
  for (const line of lines) {
    const startsBlock = hasGitHeader ? line.startsWith("diff --git ") : line.startsWith("--- ");
    if (startsBlock) flush();
    current.push(line);
  }
  flush();
  return `${blocks.join("\n")}\n`;
}

function run(cmd, args, options = {}) {
  const startedAt = Date.now();
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
  return { ...result, durationMs: Date.now() - startedAt };
}

function prepareRepo(snapshot, workDir, rawDiff) {
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  cpSync(snapshot, workDir, { recursive: true });

  const init = run("git", ["-C", workDir, "-c", "core.longpaths=true", "init", "-q"]);
  if (init.status !== 0) return { ok: false, stage: "git-init", detail: init.stderr };
  const add = run("git", ["-C", workDir, "-c", "core.longpaths=true", "add", "-A"]);
  if (add.status !== 0) return { ok: false, stage: "git-add", detail: add.stderr };
  const commit = run("git", [
    "-C", workDir,
    "-c", "core.longpaths=true",
    "-c", "user.email=eval@local",
    "-c", "user.name=eval",
    "commit", "-q", "-m", "vuln snapshot",
  ]);
  if (commit.status !== 0) return { ok: false, stage: "git-commit", detail: commit.stderr };

  const diffText = sanitizeDiff(rawDiff);
  const level = detectStripLevel(diffText);
  const diffPath = join(REVIEW_DIFF_TMP_DIR, `${basename(dirname(workDir))}.diff`);
  mkdirSync(REVIEW_DIFF_TMP_DIR, { recursive: true });
  writeFileSync(diffPath, diffText, "utf8");

  // 快照是修复后树；diff 方向因案例而异（fix→vuln 或 vuln→fix），
  // 用 git apply --check 先探方向，再真正应用。
  const forward = run("git", ["-C", workDir, "-c", "core.longpaths=true", "apply", "--check", "--whitespace=nowarn", `-p${String(level)}`, diffPath]);
  if (forward.status === 0) {
    const applied = run("git", ["-C", workDir, "-c", "core.longpaths=true", "apply", "--whitespace=nowarn", `-p${String(level)}`, diffPath]);
    if (applied.status === 0) return { ok: true, stripLevel: level, direction: "forward", diffText };
  }
  const reverse = run("git", ["-C", workDir, "-c", "core.longpaths=true", "apply", "--check", "-R", "--whitespace=nowarn", `-p${String(level)}`, diffPath]);
  if (reverse.status === 0) {
    const applied = run("git", ["-C", workDir, "-c", "core.longpaths=true", "apply", "-R", "--whitespace=nowarn", `-p${String(level)}`, diffPath]);
    if (applied.status === 0) return { ok: true, stripLevel: level, direction: "reverse", diffText };
  }
  return {
    ok: false,
    stage: "git-apply",
    detail: `forward: ${String(forward.stderr).slice(0, 300)} | reverse: ${String(reverse.stderr).slice(0, 300)}`,
    stripLevel: level,
  };
}

const REVIEW_DIFF_TMP_DIR = join(REPO_ROOT, ".cache", "tmp");

function buildCoverageMap(result) {
  const map = new Map();
  // 以组内 hunk 账本为准：文件级 state 会把 output-truncated 的文件记成 no-issue。
  for (const group of result.groups ?? []) {
    for (const cf of group.coverage?.files ?? []) {
      const notReached = (cf.hunks ?? []).some((h) => h.status === "not-reached");
      map.set(normalizePath(cf.file), notReached ? "not-reached" : "reviewed");
    }
  }
  for (const f of result.coverage?.files ?? []) {
    const key = normalizePath(f.path);
    if (!map.has(key)) map.set(key, f.state);
  }
  return map;
}

function evaluateCase(caseId, mappedTruth, findings, coverageFiles, tolerance) {
  const fileSet = new Set(mappedTruth.map((t) => t.file));
  const rollbackFiles = new Set(mappedTruth.map((t) => t.file));
  const hits = new Array(mappedTruth.length).fill(false);
  const matchedFindingIds = new Set();
  const rows = [];
  for (const finding of findings) {
    const file = normalizePath(finding.file);
    let hitIndex = -1;
    for (let i = 0; i < mappedTruth.length; i += 1) {
      const t = mappedTruth[i];
      if (t.file !== file) continue;
      if (finding.line >= t.lineStart - tolerance && finding.line <= t.lineEnd + tolerance) {
        hitIndex = i;
        break;
      }
    }
    if (hitIndex >= 0) {
      hits[hitIndex] = true;
      matchedFindingIds.add(finding.id);
    }
    rows.push({
      id: finding.id,
      severity: finding.severity,
      category: finding.category,
      file,
      line: finding.line,
      match: hitIndex >= 0,
      title: finding.title,
    });
  }

  const rollbackFileFindings = rows.filter((r) => fileSet.has(r.file));
  const matchedRollbackFindings = rollbackFileFindings.filter((r) => r.match);
  const truthFilesNotReached = [...fileSet].filter((f) => {
    const state = coverageFiles.get(f);
    return state === undefined || state === "not-reached";
  });
  return {
    truth: mappedTruth.length,
    truthHit: hits.filter(Boolean).length,
    recall: mappedTruth.length === 0 ? 0 : hits.filter(Boolean).length / mappedTruth.length,
    findings: findings.length,
    matchedFindings: matchedFindingIds.size,
    rollbackFileFindings: rollbackFileFindings.length,
    matchedRollbackFindings: matchedRollbackFindings.length,
    rollbackFilePrecision:
      rollbackFileFindings.length === 0 ? 0 : matchedRollbackFindings.length / rollbackFileFindings.length,
    precisionAll: findings.length === 0 ? 0 : matchedFindingIds.size / findings.length,
    truthFilesNotReached,
    rows,
    hits,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const casesPath = typeof args["cases-file"] === "string" ? resolve(args["cases-file"]) : CASES_PATH_DEFAULT;
  if (!existsSync(casesPath)) fail(`缺少案例清单：${casesPath}`);
  const allCases = JSON.parse(readFileSync(casesPath, "utf8"));
  const selectedIds =
    typeof args.cases === "string" ? args.cases.split(",").map((s) => s.trim()).filter(Boolean) : allCases.map((c) => c.caseId);
  const cases = allCases.filter((c) => selectedIds.includes(c.caseId));
  if (cases.length === 0) fail("没有可评的案例");

  const tolerance = Number(args.tolerance ?? 5);
  const configPath = typeof args.config === "string" ? resolve(args.config) : undefined;
  const maxRounds = String(args["max-rounds"] ?? "1");
  const outDir = typeof args.out === "string" ? resolve(args.out) : join(REPO_ROOT, "repo-diff-skill-result", "vul4j-repo-rollback", stamp());
  const dryRun = args["dry-run"] === true;
  const aggregateOnly = args["aggregate-only"] === true;
  mkdirSync(outDir, { recursive: true });

  process.stdout.write(`[vul4j-repo-rollback] ${String(cases.length)} 例，容差 ±${String(tolerance)}，maxRounds=${maxRounds}，归档 ${relative(REPO_ROOT, outDir)}\n`);

  if (aggregateOnly) {
    const results = cases.map((caseData) => {
      const p = join(outDir, caseData.caseId, "metrics.json");
      return existsSync(p)
        ? JSON.parse(readFileSync(p, "utf8"))
        : { caseId: caseData.caseId, error: "missing metrics.json" };
    });
    writeAggregate(outDir, tolerance, results);
    return;
  }

  if (args["synthesize-only"] === true) {
    const results = [];
    for (const caseData of cases) {
      const caseId = caseData.caseId;
      const caseDir = join(outDir, caseId);
      mkdirSync(caseDir, { recursive: true });
      const taskDir = join(caseDir, "run");
      const resultJson = join(taskDir, caseId, "repo-review-result.json");
      let result = null;
      if (existsSync(resultJson)) {
        try {
          result = JSON.parse(readFileSync(resultJson, "utf8"));
        } catch {
          result = null;
        }
      }
      if (result === null) result = synthesizePartialResult(taskDir, caseId);
      if (result === null) {
        results.push({ caseId, error: "synthesize: missing job.json" });
        continue;
      }
      const mapped = caseData.truth.locations.map((loc) => ({
        file: normalizePath(loc.file),
        lineStart: loc.lineStart,
        lineEnd: loc.lineEnd,
        defectNature: loc.defectNature,
      }));
      const coverageFiles = buildCoverageMap(result);
      const evaluation = evaluateCase(caseId, mapped, result.findings, coverageFiles, tolerance);
      const entry = {
        caseId,
        partial: result.partial === true,
        mapped,
        unmapped: [],
        changedAtTruth: null,
        files: result.files,
        groups: result.groups.length,
        usage: result.usage,
        coverageSummary: result.coverage.summary,
        ...evaluation,
      };
      writeFileSync(join(caseDir, "metrics.json"), JSON.stringify({ ...entry, findingRows: result.findings }, null, 2), "utf8");
      results.push(entry);
      process.stdout.write(
        `[vul4j-repo-rollback] ${caseId}：partial 汇总 命中 ${String(evaluation.truthHit)}/${String(evaluation.truth)}，findings=${String(evaluation.findings)}\n`,
      );
    }
    writeAggregate(outDir, tolerance, results);
    return;
  }

  const results = [];
  for (const caseData of cases) {
    const caseId = caseData.caseId;
    const caseDir = join(outDir, caseId);
    const workDir = join(caseDir, "repo");
    const runDir = join(caseDir, "run");
    mkdirSync(caseDir, { recursive: true });

    const diffPath = join(DIFFS_DIR, `${caseId}.diff`);
    if (!existsSync(diffPath)) {
      results.push({ caseId, error: `缺 diff：${relative(REPO_ROOT, diffPath)}` });
      continue;
    }
    const snapshot = resolve(REPO_ROOT, caseData.repoPath);
    if (!existsSync(snapshot)) {
      results.push({ caseId, error: `缺快照：${relative(REPO_ROOT, snapshot)}` });
      continue;
    }

    const rawDiff = readFileSync(diffPath, "utf8");
    const prep = prepareRepo(snapshot, workDir, rawDiff);
    if (!prep.ok) {
      results.push({ caseId, error: `回滚失败（${prep.stage}）：${String(prep.detail).slice(0, 400)}` });
      process.stderr.write(`[vul4j-repo-rollback] ${caseId}：回滚失败（${prep.stage}）\n`);
      continue;
    }
    const diffText = prep.diffText;
    // VUL4J 的 truth 行号就是 **漏洞态（MR 新侧）** 的坐标——回滚后的树与它同构，
    // 直接按原行号匹配，不做偏移。这里只做路径归一与回滚是否真的改到真值行的抽查。
    const mapped = caseData.truth.locations.map((loc) => ({
      file: normalizePath(loc.file),
      lineStart: loc.lineStart,
      lineEnd: loc.lineEnd,
      defectNature: loc.defectNature,
    }));
    const unmapped = [];
    const changedAtTruth = mapped.filter((loc) => {
      try {
        const before = readFileSync(join(snapshot, loc.file), "utf8").split(/\r?\n/);
        const after = readFileSync(join(workDir, loc.file), "utf8").split(/\r?\n/);
        return before.slice(loc.lineStart - 1, loc.lineEnd).join("\n") !== after.slice(loc.lineStart - 1, loc.lineEnd).join("\n");
      } catch {
        return false;
      }
    }).length;
    process.stdout.write(
      `[vul4j-repo-rollback] ${caseId}：真值位 ${String(mapped.length)} 个（回滚改到 ${String(changedAtTruth)} 个，direction=${prep.direction}）...\n`,
    );
    if (dryRun) {
      writeFileSync(join(caseDir, "mapping.json"), JSON.stringify({ caseId, direction: prep.direction, mapped, unmapped, changedAtTruth }, null, 2), "utf8");
      results.push({ caseId, dryRun: true, direction: prep.direction, mapped, unmapped, changedAtTruth, stripLevel: prep.stripLevel });
      continue;
    }

    process.stdout.write(`[vul4j-repo-rollback] ${caseId}：全仓检视（${String(caseData.truth.locations.length)} 个真值位）...\n`);
    mkdirSync(runDir, { recursive: true });
    const reviewArgs = [
      REVIEW_PI_BIN,
      "repo-review",
      "--repo", workDir,
      "--taskId", caseId,
      "--tasks-dir", runDir,
      "--max-rounds", maxRounds,
      "--no-progress",
    ];
    if (configPath !== undefined) reviewArgs.push("--config", configPath);
    const review = run(process.execPath, reviewArgs, { cwd: runDir, timeout: 120 * 60 * 1000 });

    const resultPath = join(runDir, caseId, "repo-review-result.json");
    let result = null;
    if (existsSync(resultPath)) {
      try {
        result = JSON.parse(readFileSync(resultPath, "utf8"));
      } catch {
        result = null;
      }
    }
    if (result === null) {
      // 进程被杀 / 未收尾：用 job.json + 已完成组的 reviews_all.json 兜底汇总，
      // 保证已花的模型调用不白费；标记 partial 供报告区分。
      result = synthesizePartialResult(runDir, caseId);
      if (result !== null) {
        process.stderr.write(`[vul4j-repo-rollback] ${caseId}：无 repo-review-result.json，使用 partial 兜底（${String(result.groups.length)} 组）\n`);
      }
    }
    if (result === null) {
      const spawnError = review.error === undefined ? "" : ` ${review.error.message}`;
      results.push({ caseId, error: `无结果：${relative(REPO_ROOT, resultPath)}（exit ${String(review.status)}${spawnError}）`, mapped, unmapped, stderr: String(review.stderr).slice(-2000) });
      process.stderr.write(`[vul4j-repo-rollback] ${caseId}：无结果（exit ${String(review.status)}${spawnError}）\n`);
      continue;
    }

    const coverageFiles = buildCoverageMap(result);
    const evaluation = evaluateCase(caseId, mapped, result.findings ?? [], coverageFiles, tolerance);
    const entry = {
      caseId,
      stripLevel: prep.stripLevel,
      direction: prep.direction,
      partial: result.partial === true,
      changedAtTruth,
      mapped,
      unmapped,
      reviewStatus: review.status,
      reviewDurationMs: review.durationMs,
      files: result.files,
      groups: Array.isArray(result.groups) ? result.groups.length : 0,
      usage: result.usage,
      coverageSummary: result.coverage?.summary,
      ...evaluation,
    };
    writeFileSync(join(caseDir, "metrics.json"), JSON.stringify({ ...entry, findingRows: result.findings ?? [] }, null, 2), "utf8");
    results.push(entry);
    process.stdout.write(
      `[vul4j-repo-rollback] ${caseId}：命中 ${String(evaluation.truthHit)}/${String(evaluation.truth)}，findings=${String(evaluation.findings)}，回滚文件精准度=${(evaluation.rollbackFilePrecision * 100).toFixed(1)}%，未覆盖真值文件=${String(evaluation.truthFilesNotReached.length)}\n`,
    );
  }

  if (!dryRun) {
    writeAggregate(outDir, tolerance, results);
  }
}

function sanitizeGroupKey(key) {
  const value = String(key).replace(/[^a-zA-Z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");
  return value === "" ? "root" : value;
}

/** 进程被杀或未收尾时，从 job.json + 已完成组的 reviews_all.json 兜底汇总。 */
function synthesizePartialResult(runDir, caseId) {
  const taskDir = join(runDir, caseId);
  const jobPath = join(taskDir, "job.json");
  if (!existsSync(jobPath)) return null;
  let job;
  try {
    job = JSON.parse(readFileSync(jobPath, "utf8"));
  } catch {
    return null;
  }
  const groups = Array.isArray(job.groups) ? job.groups : [];
  if (groups.length === 0) return null;

  const findings = [];
  const files = [];
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  for (const group of groups) {
    const dirName = `g${String(group.index).padStart(3, "0")}-${sanitizeGroupKey(group.key)}`;
    const reviewsPath = join(taskDir, "runs", dirName, "runs", "reviews_all.json");
    let groupFindings = [];
    if (existsSync(reviewsPath)) {
      try {
        groupFindings = JSON.parse(readFileSync(reviewsPath, "utf8")).findings ?? [];
      } catch {
        groupFindings = [];
      }
    }
    findings.push(...groupFindings);
    const state = group.status === "done" ? (groupFindings.length > 0 ? "candidate" : "no-issue") : "not-reached";
    for (const file of group.files ?? []) {
      files.push({
        path: file,
        state,
        findingIds: groupFindings
          .filter((f) => normalizePath(f.file) === normalizePath(file))
          .map((f) => f.id),
      });
    }
    if (group.usage !== undefined) {
      usage.inputTokens += group.usage.inputTokens ?? 0;
      usage.outputTokens += group.usage.outputTokens ?? 0;
      usage.cacheReadTokens += group.usage.cacheReadTokens ?? 0;
    }
  }
  return {
    partial: true,
    files: { discovered: new Set(files.map((f) => f.path)).size, selected: new Set(files.map((f) => f.path)).size, skipped: 0 },
    groups: groups.map((group) => ({ key: group.key, status: group.status, files: group.files ?? [] })),
    findings,
    usage,
    coverage: {
      summary: {
        selected: files.length,
        candidate: files.filter((f) => f.state === "candidate").length,
        noIssue: files.filter((f) => f.state === "no-issue").length,
        notReached: files.filter((f) => f.state === "not-reached").length,
      },
      files,
    },
  };
}

function writeAggregate(outDir, tolerance, results) {
  const ok = results.filter((r) => r.error === undefined);
  const totals = ok.reduce(
    (acc, r) => {
      acc.truth += r.truth;
      acc.hit += r.truthHit;
      acc.findings += Array.isArray(r.findings) ? r.findings.length : (r.findings ?? 0);
      acc.matched += r.matchedFindings;
      acc.rollbackFindings += r.rollbackFileFindings;
      acc.matchedRollback += r.matchedRollbackFindings;
      acc.notReachedTruthFiles += Array.isArray(r.truthFilesNotReached) ? r.truthFilesNotReached.length : (r.truthFilesNotReached ?? 0);
      return acc;
    },
    { truth: 0, hit: 0, findings: 0, matched: 0, rollbackFindings: 0, matchedRollback: 0, notReachedTruthFiles: 0 },
  );
  const summary = {
    cases: results.length,
    ok: ok.length,
    errors: results.length - ok.length,
    truth: totals.truth,
    hit: totals.hit,
    recallMicro: totals.truth === 0 ? 0 : totals.hit / totals.truth,
    caseRecall: ok.length === 0 ? 0 : ok.filter((r) => r.truthHit > 0).length / ok.length,
    findings: totals.findings,
    matchedFindings: totals.matched,
    rollbackFileFindings: totals.rollbackFindings,
    matchedRollbackFindings: totals.matchedRollback,
    rollbackFilePrecision: totals.rollbackFindings === 0 ? 0 : totals.matchedRollback / totals.rollbackFindings,
    truthFilesNotReached: totals.notReachedTruthFiles,
  };
  writeFileSync(join(outDir, "metrics.json"), JSON.stringify({ generatedAt: new Date().toISOString(), tolerance, summary, cases: results }, null, 2), "utf8");
  process.stdout.write(
    `[vul4j-repo-rollback] 汇总：案例 ${String(summary.ok)}/${String(summary.cases)}，位置召回 ${(summary.recallMicro * 100).toFixed(1)}%（${String(summary.hit)}/${String(summary.truth)}），案例召回 ${(summary.caseRecall * 100).toFixed(1)}%，回滚文件精准度 ${(summary.rollbackFilePrecision * 100).toFixed(1)}%（${String(summary.matchedRollbackFindings)}/${String(summary.rollbackFileFindings)}）\n`,
  );
}

main();
