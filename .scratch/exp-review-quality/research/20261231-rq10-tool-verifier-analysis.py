#!/usr/bin/env python3
"""Compare RQ-10 target12 rounds: no-tool repair verifier vs tool-enabled verifier."""
from __future__ import annotations
import glob, json, collections, sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
BENCH = Path(__file__).resolve().parents[3] / "bench/reviewAgent-bench"
ROUNDS = [
    ("base-r1", "work/aacr/results/v2_1/reviewpi/20261231-rq10-target12-gateway-r1"),
    ("base-r2", "work/aacr/results/v2_1/reviewpi/20261231-rq10-target12-gateway-r2"),
    ("base-r3", "work/aacr/results/v2_1/reviewpi/20261231-rq10-target12-gateway-r3"),
    ("tool-r1", "work/aacr/results/v2_1/reviewpi/20261231-rq10-toolverify-target12-gateway-r1"),
]

def summarize(root):
    s = collections.Counter()
    per_task = {}
    for af in glob.glob(str(BENCH / root / ".reviewpi/tasks/*/audit/*.json")):
        a = json.load(open(af, encoding="utf-8"))
        iid = a.get("caseId") or Path(af).parents[1].name
        cr = a.get("coverageRepair") or {}
        cov = a.get("coverage") or {}
        counts = cov.get("counts") or {}
        rv = cr.get("verification") or {}
        for k in ("requests", "failedRequests", "hunksSent", "hunksCovered", "noIssue", "needsContextHunks", "candidateRejectedHunks", "candidates", "acceptedFindings", "rejectedCandidates", "skippedByBudget"):
            s["cr_" + k] += cr.get(k) or 0
        for k in ("requests", "failedRequests", "accepted", "rejected", "unverified"):
            s["rv_" + k] += rv.get(k) or 0
        for k in ("hunks", "candidate", "noIssue", "candidateRejected", "unresolved", "notReached"):
            s["cov_" + k] += counts.get(k) or 0
        for k, v in (cr.get("usage") or {}).items():
            if isinstance(v, (int, float)):
                s["cr_usage_" + k] += v
        lu = (a.get("usageLedger") or {}).get("usage") or {}
        for k, v in lu.items():
            if isinstance(v, (int, float)):
                s["run_" + k] += v
        per_task[iid] = {
            "repair_accepted": cr.get("acceptedFindings") or 0,
            "repair_rejected": cr.get("rejectedCandidates") or 0,
            "needs_ctx": cr.get("needsContextHunks") or 0,
            "cand_rej": cr.get("candidateRejectedHunks") or 0,
            "not_reached": counts.get("notReached") or 0,
            "rv_accepted": rv.get("accepted") or 0,
            "rv_rejected": rv.get("rejected") or 0,
            "rv_unverified": rv.get("unverified") or 0,
            "findings": len(a.get("findings") or []),
        }
    return s, per_task

results = {}
for name, root in ROUNDS:
    p = BENCH / root
    if not p.exists():
        print(name, "missing")
        continue
    s, pt = summarize(root)
    results[name] = {"summary": dict(s), "per_task": pt}
    print(f"\n=== {name} ===")
    print("coverage:", {k: s["cov_" + k] for k in ("hunks", "candidate", "noIssue", "candidateRejected", "unresolved", "notReached")})
    print("repair:", {k: s["cr_" + k] for k in ("requests", "hunksSent", "hunksCovered", "noIssue", "needsContextHunks", "candidateRejectedHunks", "candidates", "acceptedFindings", "rejectedCandidates")})
    print("verification:", {k: s["rv_" + k] for k in ("requests", "accepted", "rejected", "unverified")})
    print("usage:", {k: s["run_" + k] for k in ("inputTokens", "outputTokens", "cacheReadTokens")})
    print("repair usage:", {k: s["cr_usage_" + k] for k in ("inputTokens", "outputTokens", "cacheReadTokens")})

# metrics if available
for name, root in ROUNDS:
    mf = sorted(glob.glob(str(BENCH / root / "metrics_claude_*.json")))
    if not mf:
        continue
    m = json.load(open(mf[-1], encoding="utf-8"))
    tp = cov = gen = exp = 0
    for e in m.get("eval_res") or []:
        gen += len(e.get("generated_comments") or [])
        exp += len(e.get("comments") or [])
        covered = set()
        for g in e.get("generated_comments") or []:
            if g.get("hit_new_gt"):
                tp += 1
                for x in g.get("matched_gt_indices") or []:
                    covered.add(int(x))
        cov += len(covered)
    p = tp / gen if gen else 0
    r = cov / exp if exp else 0
    b = 2 * p * r / (p + r) if p + r else 0
    print(f"\n{name} judge: P={p*100:.1f} R={r*100:.1f} B={b*100:.1f} findings={gen} hit={tp} covered={cov}/{exp}")

out = Path(__file__).with_suffix(".json")
out.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
print("\nwrote", out)
