"""Summarize the complete 50-PR three-stage CRB baseline.

Reads judge_official_summary_<model>.json for the three judges and the result
files for cost. Scores are pooled tp/fp/fn within each file-count bucket.
"""
from __future__ import annotations

import glob
import json
import statistics
import sys

sys.stdout.reconfigure(encoding="utf-8")

BENCH = "D:/Project/ReviewAgent-pi/.scratch/code-review-bench"
MODELS = ["deepseek-v4-pro", "glm-5.3-flash", "MiniMax-M3.1-Flash"]
PROFILES = ("all", "core", "strict")
BUCKETS = ("1", "2-10", "11-20", "21+", "ALL")


def tag(model: str) -> str:
    return "".join(c if c.isalnum() or c in "_.-" else "_" for c in model)


def bucket(files: int) -> str:
    if files <= 1:
        return "1"
    if files <= 10:
        return "2-10"
    if files <= 20:
        return "11-20"
    return "21+"


def fbeta(p: float, r: float, beta: float) -> float:
    b2 = beta * beta
    den = b2 * p + r
    return (1 + b2) * p * r / den if den else 0.0


def main() -> None:
    summaries = {}
    for m in MODELS:
        p = f"{BENCH}/judge_official_summary_{tag(m)}.json"
        if not __import__("os").path.exists(p):
            print(f"missing {p}")
            return
        summaries[m] = json.load(open(p, encoding="utf-8"))

    scores = {}
    for m in MODELS:
        totals = {b: {prof: {"tp": 0, "fp": 0, "fn": 0} for prof in PROFILES} for b in BUCKETS}
        for row in summaries[m]["per_instance"]:
            b = bucket(row.get("files") or 0)
            for prof in PROFILES:
                d = row["profiles"][prof]
                for target in (b, "ALL"):
                    totals[target][prof]["tp"] += d["tp"]
                    totals[target][prof]["fp"] += d["fp"]
                    totals[target][prof]["fn"] += d["fn"]
        scores[m] = {}
        for b in BUCKETS:
            scores[m][b] = {}
            for prof in PROFILES:
                t = totals[b][prof]
                p = t["tp"] / (t["tp"] + t["fp"]) if t["tp"] + t["fp"] else 0.0
                r = t["tp"] / (t["tp"] + t["fn"]) if t["tp"] + t["fn"] else 0.0
                scores[m][b][prof] = {"P": p, "R": r, "F1": fbeta(p, r, 1), "F2": fbeta(p, r, 2), **t}

    print("== All profile by bucket ==")
    print(f"{'bucket':7} " + " ".join(f"{m[:12]:>13}" for m in MODELS))
    for b in BUCKETS:
        cells = []
        for m in MODELS:
            s = scores[m][b]["all"]
            cells.append(f"{100*s['F1']:5.1f}/{100*s['F2']:5.1f}")
        print(f"{b:7} " + " ".join(f"{c:>13}" for c in cells))
    print("(cells are F1/F2; judge order: " + ", ".join(MODELS) + ")")

    print("\n== median across judges ==")
    med = {}
    for b in BUCKETS:
        med[b] = {}
        for prof in PROFILES:
            med[b][prof] = {
                k: statistics.median(scores[m][b][prof][k] for m in MODELS)
                for k in ("P", "R", "F1", "F2")
            }
            s = med[b][prof]
            print(f"{b:7} {prof:6} P={100*s['P']:5.1f}% R={100*s['R']:5.1f}% F1={100*s['F1']:5.1f}% F2={100*s['F2']:5.1f}%")

    costs = {}
    for path in glob.glob(f"{BENCH}/results/*.json"):
        d = json.load(open(path, encoding="utf-8"))
        b = bucket(d.get("files") or 0)
        c = costs.setdefault(b, {"prs": 0, "findings": 0, "tokens": 0, "seconds": 0})
        c["prs"] += 1
        c["findings"] += len(d.get("findings") or [])
        c["tokens"] += sum((d.get("token_usage") or {}).values())
        c["seconds"] += d.get("duration_seconds") or 0
    print("\n== cost by bucket ==")
    print(f"{'bucket':7} {'PRs':>4} {'findings':>9} {'tokens':>12} {'avg s':>7}")
    total = {"prs": 0, "findings": 0, "tokens": 0, "seconds": 0}
    for b in ("1", "2-10", "11-20", "21+"):
        c = costs.get(b, {"prs": 0, "findings": 0, "tokens": 0, "seconds": 0})
        for k in total:
            total[k] += c[k]
        print(f"{b:7} {c['prs']:4d} {c['findings']:9d} {c['tokens']:12,d} {c['seconds']/max(c['prs'],1):7.0f}")
    print(f"{'ALL':7} {total['prs']:4d} {total['findings']:9d} {total['tokens']:12,d} {total['seconds']/max(total['prs'],1):7.0f}")

    out = {"judges": MODELS, "scores": scores, "median": med, "cost": costs, "total": total}
    json.dump(out, open(f"{BENCH}/crb_three_stage_summary.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"\nwrote {BENCH}/crb_three_stage_summary.json")


if __name__ == "__main__":
    main()
