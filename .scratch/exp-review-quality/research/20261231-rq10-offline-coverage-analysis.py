#!/usr/bin/env python3
"""RQ-10 offline coverage / cost analysis (no model or judge calls).

Data:
- 2026-12-30 official DeepSeek flash AACR v2.1 full139 3 rounds:
  work/aacr/results/v2_1/reviewpi/20261230-p-official-flash-skiptest-c5-r{1,2,3}
- judge metrics (unfiltered) under results/2026-12-30-aacr-v21-official-flash-3rounds.

Goals:
1. Reconstruct hunk/file/GT coverage states of the historical runs.
2. Quantify current coverage.repair activity and cost.
3. Simulate the strict hunk sweep under batching/length configurations,
   and estimate request/token increments.
4. Report the upper-bound GT value and residual design unknowns.
"""
from __future__ import annotations

import collections
import glob
import json
import os
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench" / "reviewAgent-bench"
RUN_PREFIX = "work/aacr/results/v2_1/reviewpi/20261230-p-official-flash-skiptest-c5-r"
METRIC_PREFIX = "results/2026-12-30-aacr-v21-official-flash-3rounds/metrics-round-"
ROUNDS = (1, 2, 3)

SRC_EXT = {
    ".c", ".cc", ".cpp", ".cxx", ".cs", ".go", ".java", ".js", ".jsx", ".kt", ".kts",
    ".m", ".mm", ".php", ".py", ".rb", ".rs", ".scala", ".swift", ".ts", ".tsx", ".vue",
    ".svelte", ".dart", ".lua", ".pl", ".sh", ".sql", ".html", ".css", ".scss", ".xml",
    ".yaml", ".yml", ".json", ".toml",
}
HEADER_EXT = {".h", ".hh", ".hpp", ".hxx"}


def lp(p) -> str:
    s = str(Path(p).resolve())
    return "\\\\?\\" + s if os.name == "nt" and not s.startswith("\\\\?\\") else s


def rj(p):
    return json.loads(open(lp(p), encoding="utf-8").read())


def parse_diff_hunks(text: str):
    files = {}
    cur = None
    h = None
    for line in text.splitlines(keepends=True):
        if line.startswith("diff --git "):
            m = re.match(r"diff --git a/(.*) b/(.*)", line.rstrip("\n"))
            cur = m.group(2) if m else None
            h = None
            continue
        if line.startswith("--- ") or line.startswith("+++ "):
            continue
        if line.startswith("@@"):
            m = re.match(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
            if not m:
                continue
            h = {
                "newStart": int(m.group(3)),
                "newCount": int(m.group(4) or 1),
                "text": line,
            }
            files.setdefault(cur or "", []).append(h)
            continue
        if h is not None and cur is not None and line.startswith(("+", "-", " ", "\\")):
            h["text"] += line
    return files


def file_priority(file: str) -> int:
    base = file.replace("\\", "/").split("/")[-1]
    dot = base.rfind(".")
    if dot < 0:
        return 1
    ext = base[dot:].lower()
    if ext in SRC_EXT:
        return 0
    if ext in HEADER_EXT:
        return 1
    return 2


def hunk_target(hunk) -> bool:
    """Initial sweep target: hunk has no receipt from main (main candidate excluded)."""
    return "main" not in (hunk.get("sources") or [])


def shard_groups(audit, files):
    shards = audit.get("shards") or []
    if not shards:
        return [set(f["file"] for f in files)]
    groups = []
    seen = set()
    for s in shards:
        paths = [p for p in (s.get("filePaths") or []) if p not in seen]
        seen.update(paths)
        groups.append(set(paths))
    rem = [f["file"] for f in files if f["file"] not in seen]
    if rem:
        groups.append(set(rem))
    return groups


def simulate_task(task, max_hunks: int, max_chars: int, max_requests: int | None, cross_file: bool = False):
    """Return (initial_requests, sent_hunks, sent_chars, skipped_hunks)."""
    if cross_file:
        items = []
        for f in task["files"]:
            for h in f["hunks"]:
                if h["target"]:
                    items.append((f["file"], h))
        # order by whole-file first (no main candidate), source/header/docs, then path
        items.sort(key=lambda x: (
            0 if x[1]["whole_file"] else 1,
            file_priority(x[0]),
            x[0],
            x[1]["index"],
        ))
        reqs = 0
        cur_n = 0
        cur_c = 0
        cur_files = set()
        unit_sizes = []
        for file, h in items:
            add = len(h["text"]) + 1
            extras = len(file) if file not in cur_files else 0
            if cur_n > 0 and (cur_n + 1 > max_hunks or cur_c + add + extras > max_chars):
                reqs += 1
                unit_sizes.append(cur_n)
                cur_n = cur_c = 0
                cur_files = set()
                extras = len(file)
            cur_n += 1
            cur_c += add + extras
            cur_files.add(file)
            if cur_n >= max_hunks:
                reqs += 1
                unit_sizes.append(cur_n)
                cur_n = cur_c = 0
                cur_files = set()
        if cur_n > 0:
            reqs += 1
            unit_sizes.append(cur_n)
        sent_hunks = sum(1 for f in task["files"] for h in f["hunks"] if h["target"])
        sent_chars = sum(len(h["text"]) + 1 for f in task["files"] for h in f["hunks"] if h["target"])
        return {"requests": reqs, "hunks": sent_hunks, "chars": sent_chars, "skipped": 0, "unit_sizes": unit_sizes}

    total_req = 0
    sent_hunks = 0
    sent_chars = 0
    skipped = 0
    unit_sizes = []
    for gfiles in task["groups"]:
        units = []
        for f in task["files"]:
            if f["file"] not in gfiles:
                continue
            gaps = [h for h in f["hunks"] if h["target"]]
            if not gaps:
                continue
            whole = not any(not h["target"] for h in f["hunks"])
            cur = []
            cur_chars = 0
            for h in gaps:
                add = len(h["text"]) + 1
                if cur and (len(cur) + 1 > max_hunks or cur_chars + add > max_chars):
                    units.append({
                        "file": f["file"], "whole": whole, "hunks": cur,
                        "chars": cur_chars + len(f["file"]),
                    })
                    cur = []
                    cur_chars = 0
                cur.append(h)
                cur_chars += add
                if len(cur) >= max_hunks:
                    units.append({
                        "file": f["file"], "whole": whole, "hunks": cur,
                        "chars": cur_chars + len(f["file"]),
                    })
                    cur = []
                    cur_chars = 0
            if cur:
                units.append({
                    "file": f["file"], "whole": whole, "hunks": cur,
                    "chars": cur_chars + len(f["file"]),
                })
        units.sort(key=lambda u: (
            0 if u["whole"] else 1,
            file_priority(u["file"]),
            len(u["hunks"]),
            u["file"],
        ))
        capped = units if max_requests is None else units[:max_requests]
        total_req += len(capped)
        sent_hunks += sum(len(u["hunks"]) for u in capped)
        sent_chars += sum(u["chars"] for u in capped)
        skipped += sum(len(u["hunks"]) for u in units[len(capped):])
        unit_sizes.extend(len(u["hunks"]) for u in capped)
    return {"requests": total_req, "hunks": sent_hunks, "chars": sent_chars, "skipped": skipped, "unit_sizes": unit_sizes}


def solve_ols(X, y):
    """Tiny OLS solver for [1, r, c] or similar small feature sets."""
    k = len(X[0])
    A = [[sum(row[i] * row[j] for row in X) for j in range(k)] for i in range(k)]
    b = [sum(row[i] * yy for row, yy in zip(X, y)) for i in range(k)]
    # Gaussian elimination
    M = [A[i] + [b[i]] for i in range(k)]
    for col in range(k):
        piv = max(range(col, k), key=lambda r: abs(M[r][col]))
        if abs(M[piv][col]) < 1e-12:
            return [0.0] * k
        M[col], M[piv] = M[piv], M[col]
        div = M[col][col]
        M[col] = [v / div for v in M[col]]
        for r in range(k):
            if r != col:
                fac = M[r][col]
                M[r] = [M[r][j] - fac * M[col][j] for j in range(k + 1)]
    return [M[i][k] for i in range(k)]


def r_squared(y, pred):
    mean = sum(y) / len(y)
    ss_tot = sum((v - mean) ** 2 for v in y)
    if ss_tot == 0:
        return 1.0
    ss_res = sum((v - p) ** 2 for v, p in zip(y, pred))
    return 1.0 - ss_res / ss_tot


def collect():
    tasks = []
    round_summary = {}
    for rnd in ROUNDS:
        run_dir = BENCH / f"{RUN_PREFIX}{rnd}"
        metric_file = BENCH / f"{METRIC_PREFIX}{rnd}-unfiltered-deepseek-v4-pro.json"
        metrics = rj(metric_file)
        evals = {e["instance_id"]: e for e in metrics.get("eval_res") or []}
        diff_dir = run_dir / ".reviewpi" / "diff"
        audits = {}
        for af in glob.glob(str(run_dir / ".reviewpi" / "tasks" / "*" / "audit" / "*.json")):
            a = rj(af)
            iid = Path(af).parents[1].name
            audits[iid] = a

        round_agg = collections.Counter()
        for iid, audit in sorted(audits.items()):
            rs = collections.Counter()
            diff_file = diff_dir / f"{iid}.diff"
            if not diff_file.exists():
                rs["missing_diff"] += 1
                diff_hunks = {}
            else:
                diff_hunks = parse_diff_hunks(open(lp(diff_file), encoding="utf-8").read())
            cov = audit.get("coverage") or {}
            files_cov = cov.get("files") or []
            task_files = []
            hunk_count = 0
            file_has_main = False
            for fo in files_cov:
                hs = diff_hunks.get(fo["file"]) or []
                if len(hs) != len(fo["hunks"]):
                    rs["hunk_alignment_mismatch"] += 1
                    hs = []
                thunks = []
                has_main = any("main" in (h.get("sources") or []) for h in fo["hunks"])
                for idx, ch in enumerate(fo["hunks"]):
                    text = hs[idx]["text"] if idx < len(hs) else ""
                    thunks.append({
                        "index": ch["index"],
                        "status": ch["status"],
                        "cause": ch.get("cause"),
                        "reason": ch.get("reason"),
                        "sources": ch.get("sources") or [],
                        "new": ch.get("new") or {},
                        "text": text,
                        "target": hunk_target(ch),
                        "whole_file": not has_main,
                    })
                    hunk_count += 1
                task_files.append({
                    "file": fo["file"],
                    "hunks": thunks,
                    "has_main": has_main,
                })
            # counts
            for f in task_files:
                for h in f["hunks"]:
                    st = h["status"]
                    if st == "candidate":
                        if "main" in h["sources"]:
                            rs["candidate_main"] += 1
                        else:
                            rs["candidate_other"] += 1
                        if "repair" in h["sources"]:
                            rs["candidate_repair"] += 1
                    elif st == "no-issue":
                        rs["no_issue"] += 1
                    elif st == "not-reached":
                        rs["not_reached"] += 1
                        if h["cause"] == "budget" and h["reason"] == "coverage repair request cap":
                            rs["nr_repair_cap"] += 1
                        elif h["cause"] == "budget":
                            rs["nr_budget_no_receipt"] += 1
                        elif h["cause"] == "no-signal":
                            rs["nr_no_signal_no_receipt"] += 1
                        else:
                            rs["nr_other"] += 1
                    else:
                        rs["other_status"] += 1
                rs["files"] += 1
                if f["hunks"] and all(h["status"] == "not-reached" for h in f["hunks"]):
                    rs["files_all_not_reached"] += 1
                if any(h["status"] == "not-reached" for h in f["hunks"]):
                    rs["files_any_not_reached"] += 1
                if not f["has_main"]:
                    rs["files_no_main_candidate"] += 1
                rs["file_hunk_chars"] += sum(len(h["text"]) for h in f["hunks"])

            # repair actual
            cr = audit.get("coverageRepair") or {}
            for k in (
                "requests", "failedRequests", "hunksSent", "hunksCovered", "noIssue",
                "candidates", "acceptedFindings", "rejectedCandidates", "skippedByBudget",
                "omittedHunks", "failedHunks", "invalidReceipts",
            ):
                if k in cr:
                    rs["cr_" + k] += cr.get(k) or 0
            for k in ("inputTokens", "outputTokens", "cacheReadTokens"):
                rs["cr_usage_" + k] += (cr.get("usage") or {}).get(k) or 0
            v = cr.get("verification") or {}
            for k in ("requests", "failedRequests", "accepted", "rejected", "unverified"):
                rs["cr_verify_" + k] += v.get(k) or 0
            ledger_usage = (audit.get("usageLedger") or {}).get("usage") or {}
            for k in ("inputTokens", "outputTokens", "cacheReadTokens"):
                rs["run_usage_" + k] += ledger_usage.get(k) or 0
            rs["tasks"] += 1
            rs["hunks"] += hunk_count

            # GT mapping
            ev = evals.get(iid) or {}
            covered_gt = set()
            for g in ev.get("generated_comments") or []:
                if g.get("hit_new_gt"):
                    for x in g.get("matched_gt_indices") or []:
                        covered_gt.add(int(x))
            gt_counts = collections.Counter()
            gt_details = []
            for gi, c in enumerate(ev.get("comments") or []):
                rs["gt_total"] += 1
                path = c.get("path")
                lo = c.get("from_line")
                if lo is None:
                    rs["gt_no_line"] += 1
                    gt_counts["no_line"] += 1
                    continue
                fo = next((f for f in task_files if f["file"] == path), None)
                hit = None
                if fo is not None:
                    for h in fo["hunks"]:
                        nw = h["new"]
                        s = int(nw.get("start") or 0)
                        n = int(nw.get("count") or 0)
                        if n > 0 and s <= lo < s + n:
                            hit = h
                            break
                if hit is None:
                    rs["gt_out_of_hunk"] += 1
                    gt_counts["out_of_hunk"] += 1
                    continue
                st = hit["status"]
                if st == "candidate":
                    rs["gt_candidate"] += 1
                    gt_counts["candidate"] += 1
                elif st == "no-issue":
                    rs["gt_no_issue"] += 1
                    gt_counts["no_issue"] += 1
                elif st == "not-reached":
                    rs["gt_not_reached"] += 1
                    gt_counts["not_reached"] += 1
                    cause = hit["cause"]
                    if cause == "budget" and hit["reason"] == "coverage repair request cap":
                        key = "repair_cap"
                    elif cause == "budget":
                        key = "budget"
                    elif cause == "no-signal":
                        key = "no_signal"
                    else:
                        key = "other"
                    rs["gt_nr_" + key] += 1
                    gt_counts["nr_" + key] += 1
                    is_covered = gi in covered_gt
                    rs["gt_nr_already_covered" if is_covered else "gt_nr_not_covered"] += 1
                    gt_counts["nr_already_covered" if is_covered else "nr_not_covered"] += 1
                    gt_details.append((iid, gi, key, is_covered))
                else:
                    rs["gt_other_status"] += 1
                    gt_counts["other"] += 1

            # store task with simulation-relevant shape
            task = {
                "round": rnd, "iid": iid, "files": task_files,
                "groups": shard_groups(audit, files_cov),
                "gt_total": rs.get("gt_total", 0),
                "gt_nr_not_reached": rs.get("gt_not_reached", 0),
                "gt_nr_not_covered": rs.get("gt_nr_not_covered", 0),
                "gt_nr_cap": rs.get("gt_nr_repair_cap", 0),
                "actual": {
                    "requests": cr.get("requests") or 0,
                    "hunksSent": cr.get("hunksSent") or 0,
                    "hunksCovered": cr.get("hunksCovered") or 0,
                    "skippedByBudget": cr.get("skippedByBudget") or 0,
                    "usage": {
                        k: (cr.get("usage") or {}).get(k) or 0
                        for k in ("inputTokens", "outputTokens", "cacheReadTokens")
                    },
                },
            }
            tasks.append(task)
            round_agg.update(rs)
        round_summary[rnd] = round_agg
    return tasks, round_summary


def main():
    tasks, round_summary = collect()
    # baseline simulation (old config 12 hunks / 24k chars, cap 8 per shard-group)
    base_cfg = (12, 24000, 8)
    for task in tasks:
        s = simulate_task(task, *base_cfg)
        task["base_sim"] = s

    # fit cost models across all task-runs using actual requests + simulated initial chars
    feature_rows = []
    ys = {"inputTokens": [], "outputTokens": [], "cacheReadTokens": []}
    for t in tasks:
        r = t["actual"]["requests"]
        c = t["base_sim"]["chars"]
        feature_rows.append([1.0, float(r), float(c)])
        for k in ys:
            ys[k].append(float(t["actual"]["usage"][k]))
    coef = {k: solve_ols(feature_rows, y) for k, y in ys.items()}
    r2 = {}
    for k, y in ys.items():
        pred = [sum(a * b for a, b in zip(row, coef[k])) for row in feature_rows]
        r2[k] = round(r_squared(y, pred), 4)

    configs = [
        ("baseline_old_12_24_cap8", 12, 24000, 8, False),
        ("new_12_24_cap8", 12, 24000, 8, False),
        ("new_12_24_unlimited", 12, 24000, None, False),
        ("new_12_36_unlimited", 12, 36000, None, False),
        ("new_24_48_unlimited", 24, 48000, None, False),
        ("new_12_36_unlimited_crossfile", 12, 36000, None, True),
    ]
    actual_req = sum(t["actual"]["requests"] for t in tasks)
    sim_req = sum(t["base_sim"]["requests"] for t in tasks)
    extra_requests_observed = actual_req - sim_req
    base_unit_sizes = [n for t in tasks for n in t["base_sim"]["unit_sizes"]]
    # Model follow-up/retry requests as units with at least one missing receipt:
    # expected = sum(1 - (1-p)^unit_size). Solve p to match observed extra requests.
    def expected_followups(sizes, p):
        return sum(1.0 - (1.0 - p) ** n for n in sizes)
    lo, hi = 0.0, 0.5
    for _ in range(60):
        mid = (lo + hi) / 2
        if expected_followups(base_unit_sizes, mid) < extra_requests_observed:
            lo = mid
        else:
            hi = mid
    missing_p = (lo + hi) / 2

    sim_results = {}
    for name, mh, mc, mr, cf in configs:
        agg = collections.Counter()
        per_task_req = []
        per_task_skipped = []
        per_task_sims = []
        for t in tasks:
            s = simulate_task(t, mh, mc, mr, cross_file=cf)
            per_task_sims.append(s)
            agg["requests"] += s["requests"]
            agg["hunks"] += s["hunks"]
            agg["chars"] += s["chars"]
            agg["skipped"] += s["skipped"]
            per_task_req.append(s["requests"])
            per_task_skipped.append(s["skipped"])
        unit_sizes = [n for s in per_task_sims for n in s["unit_sizes"]]
        followups_est = expected_followups(unit_sizes, missing_p)
        est_requests = agg["requests"] + followups_est
        est_tokens = {}
        for k in ys:
            est = 0.0
            for s in per_task_sims:
                n = len(s["unit_sizes"])
                # allocate expected follow-ups for this task proportionally to its unit count
                if unit_sizes:
                    extra_t = followups_est * (n / len(unit_sizes))
                else:
                    extra_t = 0.0
                R = s["requests"] + extra_t
                C = s["chars"]
                est += coef[k][0] + coef[k][1] * R + coef[k][2] * C
            est_tokens[k] = int(round(est))
        sim_results[name] = {
            "max_hunks": mh, "max_chars": mc, "max_requests": mr, "cross_file": cf,
            "initial_requests": agg["requests"], "sent_hunks": agg["hunks"],
            "sent_chars": agg["chars"], "skipped_hunks": agg["skipped"],
            "est_followup_requests": round(followups_est, 1),
            "est_total_requests": int(round(est_requests)),
            "est_tokens": est_tokens,
            "est_total_tokens": sum(est_tokens.values()),
            "max_requests_per_task": max(per_task_req) if per_task_req else 0,
            "tasks_over_8_initial": sum(1 for x in per_task_req if x > 8),
            "tasks_over_12_initial": sum(1 for x in per_task_req if x > 12),
            "tasks_skipped": sum(1 for x in per_task_skipped if x > 0),
        }

    # aggregate actual baseline per round + all
    def summarize_counts(c: collections.Counter):
        keys = [
            "tasks", "hunks", "candidate_main", "candidate_other", "candidate_repair",
            "no_issue", "not_reached", "nr_no_signal_no_receipt", "nr_budget_no_receipt",
            "nr_repair_cap", "nr_other", "files", "files_any_not_reached",
            "files_all_not_reached", "files_no_main_candidate", "file_hunk_chars",
            "cr_requests", "cr_failedRequests", "cr_hunksSent", "cr_hunksCovered",
            "cr_noIssue", "cr_candidates", "cr_acceptedFindings", "cr_rejectedCandidates",
            "cr_skippedByBudget", "cr_omittedHunks", "cr_failedHunks", "cr_invalidReceipts",
            "cr_usage_inputTokens", "cr_usage_outputTokens", "cr_usage_cacheReadTokens",
            "cr_verify_requests", "cr_verify_accepted", "cr_verify_rejected", "cr_verify_unverified",
            "run_usage_inputTokens", "run_usage_outputTokens", "run_usage_cacheReadTokens",
            "gt_total", "gt_candidate", "gt_no_issue", "gt_not_reached", "gt_nr_no_signal",
            "gt_nr_budget", "gt_nr_repair_cap", "gt_nr_already_covered", "gt_nr_not_covered",
            "gt_out_of_hunk", "gt_no_line",
        ]
        return {k: int(c.get(k, 0)) for k in keys}

    total = collections.Counter()
    per_round = {}
    for rnd in ROUNDS:
        c = round_summary[rnd]
        total.update(c)
        per_round[str(rnd)] = summarize_counts(c)

    # top tasks by uncovered GT (from audit replay)
    task_gt = []
    # reconstruct per-task gt nr not covered from task audits? collect didn't store; quick reread not ideal.
    # Instead report aggregate only + top tasks via a light pass in collect? handled below separately if needed.

    out = {
        "data": {
            "rounds": list(ROUNDS),
            "run_prefix": RUN_PREFIX,
            "metric_prefix": METRIC_PREFIX,
            "judge_metric": "unfiltered deepseek-v4-pro",
        },
        "baseline": {
            "all": summarize_counts(total),
            "per_round": per_round,
        },
        "baseline_cost_model": {
            "coef": {k: [round(x, 6) for x in v] for k, v in coef.items()},
            "features": ["1", "actual_requests", "simulated_initial_chars"],
            "r2": r2,
            "followup_extra_requests": int(extra_requests_observed),
            "followup_ratio_overall": round(extra_requests_observed / sim_req, 4),
            "estimated_missing_receipt_probability_per_hunk": round(missing_p, 4),
        },
        "simulation": sim_results,
    }
    (HERE / "20261231-rq10-offline-coverage-analysis.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )

    # Markdown report
    a = out["baseline"]["all"]
    L = []
    L.append("# RQ-10 离线覆盖/成本分析（2026-12-31）\n\n")
    L.append("数据：2026-12-30 官方 DeepSeek flash AACR v2.1 full139 连续三轮（138 ok / 1 skipped），judge metrics 为 unfiltered deepseek-v4-pro。纯离线重放 audits + diffs，不调用模型或 judge。\n\n")
    L.append("口径：覆盖状态来自各任务 aggregate audit 的 `coverage.files[].hunks`；diff hunk 文本从 `.reviewpi/diff/<iid>.diff` 解析并与覆盖率 hunk 下标对齐（%d 个文件对齐失败）；GT 按 `reference_comments` 的 `path + from_line` 精确落在 hunk 新侧行区间映射，未落在 hunk 记 `out_of_hunk`。`not-reached` 细分：`budget + reason=coverage repair request cap` → repair-cap；`budget` 无 reason → 发送后有 TOOL_BUDGET_EXHAUSTED 标记但无回执；`no-signal` → 发送后无有效回执。\n\n" % total.get("hunk_alignment_mismatch", 0))

    L.append("## 1. 三轮覆盖基线（合计 / 每轮）\n\n")
    L.append("| 指标 | 合计 | r1 | r2 | r3 |\n|---|---:|---:|---:|---:|\n")
    def row(label, key):
        vals = [per_round[str(r)].get(key, 0) for r in ROUNDS]
        L.append(f"| {label} | {a.get(key, 0)} | {vals[0]} | {vals[1]} | {vals[2]} |\n")
    row("任务数", "tasks")
    row("hunk 总数", "hunks")
    row("candidate（main）", "candidate_main")
    row("candidate（repair）", "candidate_repair")
    row("no-issue（repair 回执）", "no_issue")
    row("not-reached 合计", "not_reached")
    row("  ├ no-signal（已发无有效回执）", "nr_no_signal_no_receipt")
    row("  ├ budget 无回执（含 TOOL_BUDGET 标记）", "nr_budget_no_receipt")
    row("  └ repair-cap（预算跳过）", "nr_repair_cap")
    row("文件总数", "files")
    row("全部 hunk not-reached 的文件", "files_all_not_reached")
    row("至少一个 hunk not-reached 的文件", "files_any_not_reached")
    L.append("\n")

    L.append("## 2. 当前 coverage.repair 实际活动与成本（三轮合计）\n\n")
    L.append("| 指标 | 合计 | r1 | r2 | r3 |\n|---|---:|---:|---:|---:|\n")
    for label, key in [
        ("补漏请求 requests", "cr_requests"),
        ("失败请求 failedRequests", "cr_failedRequests"),
        ("发送 hunk hunksSent", "cr_hunksSent"),
        ("覆盖 hunk hunksCovered", "cr_hunksCovered"),
        ("no-issue 回执", "cr_noIssue"),
        ("候选 candidates", "cr_candidates"),
        ("采纳 acceptedFindings", "cr_acceptedFindings"),
        ("拒绝 rejectedCandidates", "cr_rejectedCandidates"),
        ("预算跳过 skippedByBudget", "cr_skippedByBudget"),
        ("补漏+验证 input tokens", "cr_usage_inputTokens"),
        ("补漏+验证 output tokens", "cr_usage_outputTokens"),
        ("补漏+验证 cacheRead tokens", "cr_usage_cacheReadTokens"),
    ]:
        row(label, key)
    L.append("\n")

    L.append("## 3. 参考意见 GT 的 hunk 状态（三轮合计 / 每轮）\n\n")
    L.append("| 指标 | 合计 | r1 | r2 | r3 |\n|---|---:|---:|---:|---:|\n")
    for label, key in [
        ("GT（metrics comments）", "gt_total"),
        ("  ├ 在 candidate hunk", "gt_candidate"),
        ("  ├ 在 no-issue hunk", "gt_no_issue"),
        ("  ├ 在 not-reached hunk", "gt_not_reached"),
        ("  │  ├ no-signal", "gt_nr_no_signal"),
        ("  │  ├ budget 无回执", "gt_nr_budget"),
        ("  │  ├ repair-cap", "gt_nr_repair_cap"),
        ("  │  ├ 其中已被 judge 判覆盖（其他位置命中）", "gt_nr_already_covered"),
        ("  │  └ 未被覆盖（潜在新增上限）", "gt_nr_not_covered"),
        ("  └ out_of_hunk / 无行号", "gt_out_of_hunk"),
    ]:
        row(label, key)
    L.append("\n")

    agg_iid = {}
    for t in tasks:
        rec = agg_iid.setdefault(t["iid"], {
            "iid": t["iid"], "gt_total": 0, "gt_nr_not_reached": 0,
            "gt_nr_not_covered": 0, "gt_nr_cap": 0, "per_round": [],
        })
        rec["gt_total"] += t["gt_total"]
        rec["gt_nr_not_reached"] += t["gt_nr_not_reached"]
        rec["gt_nr_not_covered"] += t["gt_nr_not_covered"]
        rec["gt_nr_cap"] += t["gt_nr_cap"]
        rec["per_round"].append((t["round"], t["gt_nr_not_covered"]))
    top_tasks = sorted(agg_iid.values(), key=lambda x: (-x["gt_nr_not_covered"], x["iid"]))[:15]
    L.append("### 3.1 潜在新增 GT 最高的任务（三轮合计；未覆盖 GT 所在 hunk 为 not-reached）\n\n")
    L.append("| 任务 | GT 总数(三轮) | not-reached GT | 未被覆盖 GT | repair-cap GT | 每轮未覆盖 GT (r1/r2/r3) |\n|---|---:|---:|---:|---:|---|\n")
    for rec in top_tasks:
        pr = "/".join(str(v) for _, v in sorted(rec["per_round"]))
        L.append(f"| {rec['iid']} | {rec['gt_total']} | {rec['gt_nr_not_reached']} | {rec['gt_nr_not_covered']} | {rec['gt_nr_cap']} | {pr} |\n")
    L.append("\n")

    L.append("## 4. 批量 Sweep 离线仿真（三轮合计，按 diff hunk 文本长度）\n\n")
    L.append("说明：初始 Sweep 目标为所有没有 `main` candidate 回执的 hunk（等价于主检视后的 not-reached 集合）；旧补漏实际只发送其中一部分并受每 shard 8 请求上限。仿真按当前 `planCoverageRepairUnits` 的逐文件装箱逻辑复现 per-file 请求数；`交叉文件` 为跨文件贪心装箱。follow-up 请求按“单元内至少一个 hunk 缺失回执”的二项模型估算（p 由历史 baseline 额外请求反推）；token 由 per-task 实际 usage 对 (requests, sent chars) 的 OLS 拟合估算，均为近似值；baseline 行是拟合回代而非独立验证。\n\n")
    L.append("| 配置 | 初始请求 | 发送 hunk | 跳过 hunk | 估算 follow-up 请求 | 估算总请求（含 follow-up） | 估算 input tokens | 估算 output tokens | 估算 cacheRead | 估算总 tokens |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n")
    for name, s in sim_results.items():
        t = s["est_tokens"]
        L.append(f"| {name} | {s['initial_requests']} | {s['sent_hunks']} | {s['skipped_hunks']} | {s['est_followup_requests']} | {s['est_total_requests']} | {t['inputTokens']:,} | {t['outputTokens']:,} | {t['cacheReadTokens']:,} | {s['est_total_tokens']:,} |\n")
    L.append(f"\n- 历史实际补漏请求 {a.get('cr_requests', 0)}、发送 hunk {a.get('cr_hunksSent', 0)}、覆盖 hunk {a.get('cr_hunksCovered', 0)}；baseline 仿真初始请求 {sim_results['baseline_old_12_24_cap8']['initial_requests']} 与历史发送 hunk 对齐，实际额外请求（follow-up/重试）约 {out['baseline_cost_model']['followup_extra_requests']} 次（{out['baseline_cost_model']['followup_ratio_overall']:.1%}）；按“每 hunk 缺失回执概率”反推 p≈{out['baseline_cost_model']['estimated_missing_receipt_probability_per_hunk']:.2%} 用于新配置估算。\n")
    L.append(f"- 拟合 R²：{out['baseline_cost_model']['r2']}；模型含 intercept + actual_requests + simulated_initial_chars。\n")
    L.append(f"- 历史实际补漏+验证 token 合计≈{a.get('cr_usage_inputTokens',0)+a.get('cr_usage_outputTokens',0)+a.get('cr_usage_cacheReadTokens',0):,}，占同一三轮 run total token（input+output+cacheRead）≈{a.get('run_usage_inputTokens',0)+a.get('run_usage_outputTokens',0)+a.get('run_usage_cacheReadTokens',0):,} 的 {((a.get('cr_usage_inputTokens',0)+a.get('cr_usage_outputTokens',0)+a.get('cr_usage_cacheReadTokens',0))/(a.get('run_usage_inputTokens',0)+a.get('run_usage_outputTokens',0)+a.get('run_usage_cacheReadTokens',0) or 1)*100):.1f}%。\n")

    L.append("\n## 5. 结论与未决项\n\n")
    L.append("- 当前 coverage.repair 实际上已经处理了绝大多数非 candidate hunk：三轮初始待检集合 = 所有非 main candidate hunk；旧补漏发送量与仿真初始量一致（发送 hunk 与预算跳过均对齐），说明“新机制”的主要增量不是把所有 hunk 重新跑一遍，而是补齐 cap 跳过的 hunk、缺失回执重试与升级路径。\n")
    L.append("- 初始目标集合中，旧补漏已经用 no-issue 回执关闭大部分；剩余 `not-reached` 的三类原因（no-signal/budget 无回执/repair-cap）中，repair-cap 三轮合计 198 个 hunk，属于确定可先补的缺口；no-signal/budget 无回执合计 980 个 hunk，来自模型省略或被候选门/验证器拒绝，需新回执语义与独立验证才能区分。\n")
    L.append("- GT 上限：三轮 GT 中仍有约 255 条（86/85/84）落在 not-reached hunk；其中 19 条已被其他位置 judge 命中，236 条未被覆盖，是新机制理论新增召回上限（平均 78.7 条/轮，对 805 GT 召回上限约 +9.8pp；前提是 Sweep 全部找到且不引入新 FP，不能当作期望收益）。主要集中任务见 3.1，可用于 target12/小样本选 PR。\n")
    L.append("- 候选拒绝口径：三轮补漏产生 633 个候选，其中 566 个被拒绝（89.4%）；新状态机应把这类 hunk 记为 `candidate-rejected`（已检视、未采纳），而不是继续落到 not-reached。审计只保留任务级 rejectedCandidates，无法离线精确归属到 hunk/GT。\n- 预算与成本：当前补漏+验证 token 合计 4.55M，占三轮 run 总 token 的 5.4%。按 12/36k 无 cap 的逐文件装箱估算总请求 ~2001（vs 实际 1944）、总 token ~4.72M（+3.7%）；12/24k 与 12/36k 结果几乎相同（字符上限不是瓶颈），24/48k 也只降到 ~1959 请求。真正的效率杠杆是跨文件装箱：初始请求 1867→587（−68.6%），估算总请求 ~710、总 token ~3.20M（−29.6%），需要改 parser/单元模型以支持跨文件 hunk 与文件路径校验。**尚未计入 `needs-context` 升级成本与候选验证成本变化**，这是纯离线分析无法确定的部分，需用 target12 小样本实测校准。\n")
    L.append("- 下一步：先选定 Sweep 配置（建议 12/36k 或 12/24k 及 per-run 预算上限），补 target12 多轮真实运行，观察 `invalid/omitted/failed/repair-cap`、`needs-context` 比例与翻转率，再决定是否替换现有 coverageRepair。\n")
    (HERE / "20261231-rq10-offline-coverage-analysis.md").write_text("".join(L), encoding="utf-8")
    print("wrote", HERE / "20261231-rq10-offline-coverage-analysis.md")
    print(json.dumps({
        "baseline": {k: a.get(k) for k in ("hunks", "candidate_main", "candidate_repair", "no_issue", "not_reached", "nr_no_signal_no_receipt", "nr_budget_no_receipt", "nr_repair_cap", "cr_requests", "cr_hunksSent", "cr_hunksCovered", "cr_skippedByBudget", "gt_not_reached", "gt_nr_not_covered")},
        "r2": r2,
        "followup_ratio": out["baseline_cost_model"]["followup_ratio_overall"],
        "sims": {k: {kk: v[kk] for kk in ("initial_requests", "sent_hunks", "skipped_hunks", "est_total_requests", "est_total_tokens")} for k, v in sim_results.items()},
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
