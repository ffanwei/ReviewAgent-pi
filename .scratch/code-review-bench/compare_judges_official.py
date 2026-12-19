"""Compare the three official-step3 judge runs and report agreement.

Official CRB practice: run the same matching with three judge models and report
each judge's score separately; no averaging. This script also reports pairwise
agreement / Cohen's kappa and (as a clearly-labelled extra) a 2-of-3 majority
ensemble.
"""
from __future__ import annotations

import glob
import json
import os
import statistics
import sys

sys.stdout.reconfigure(encoding="utf-8")

BENCH = "D:/Project/ReviewAgent-pi/.scratch/code-review-bench"
GOLDEN = "D:/Project/bench/code-review-benchmark/offline/golden_comments"
MODELS = ["deepseek-v4-pro", "glm-5.3-flash", "MiniMax-M3.1-Flash"]
PROFILES = ("all", "core", "strict")
PROFILE_CATS = {
    "strict": {"bug", "security", "concurrency", "data", "api"},
    "core": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect"},
    "all": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect", "style", "speculative"},
}


def fbeta(p: float, r: float, beta: float) -> float:
    b2 = beta * beta
    den = b2 * p + r
    return (1 + b2) * p * r / den if den else 0.0


def load_golden() -> dict:
    out = {}
    for p in glob.glob(GOLDEN + "/*.json"):
        for e in json.load(open(p, encoding="utf-8")):
            out[e.get("original_url") or e.get("url")] = e.get("comments") or []
    return out


def tag(model: str) -> str:
    return "".join(c if c.isalnum() or c in "_.-" else "_" for c in model)


def load_cache(model: str) -> dict:
    path = f"{BENCH}/judge_official_cache_{tag(model)}.json"
    return json.load(open(path, encoding="utf-8"))


def kappa(a: list[bool], b: list[bool]) -> float:
    n = len(a)
    if n == 0:
        return 0.0
    po = sum(x == y for x, y in zip(a, b)) / n
    pa1 = sum(a) / n
    pb1 = sum(b) / n
    pe = pa1 * pb1 + (1 - pa1) * (1 - pb1)
    return (po - pe) / (1 - pe) if pe < 1 else 0.0


def main() -> None:
    summaries = {}
    caches = {}
    for m in MODELS:
        sp = f"{BENCH}/judge_official_summary_{tag(m)}.json"
        cp = f"{BENCH}/judge_official_cache_{tag(m)}.json"
        if not (os.path.exists(sp) and os.path.exists(cp)):
            print(f"missing {m}; skip")
            return
        summaries[m] = json.load(open(sp, encoding="utf-8"))
        caches[m] = load_cache(m)

    keys = sorted(set.intersection(*(set(c) for c in caches.values())))
    print(f"judges={len(MODELS)} pairs={len(keys)}")

    decisions = {m: [bool(caches[m][k]["match"]) for k in keys] for m in MODELS}
    idx = {k: i for i, k in enumerate(keys)}

    print("\n== pair-level agreement (n=%d) ==" % len(keys))
    pair_stats = {}
    for i, a in enumerate(MODELS):
        for b in MODELS[i + 1:]:
            da, db = decisions[a], decisions[b]
            agree = sum(x == y for x, y in zip(da, db)) / len(da)
            pair_stats[f"{a} vs {b}"] = {"agreement": agree, "kappa": kappa(da, db)}
            print(f"{a:22} vs {b:22} agree={100*agree:5.1f}% kappa={kappa(da,db):.3f}")
    all_agree = sum(len({decisions[m][i] for m in MODELS}) == 1 for i in range(len(keys))) / len(keys)
    print(f"all three agree: {100*all_agree:.1f}%")

    # Golden-level coverage agreement (81 items): does any candidate cover it?
    golden_decisions = {m: {} for m in MODELS}
    for k in keys:
        iid, gi, _fi = k.split("||")
        gkey = f"{iid}||{gi}"
        for m in MODELS:
            golden_decisions[m][gkey] = golden_decisions[m].get(gkey, False) or bool(caches[m][k]["match"])
    gkeys = sorted(set.intersection(*(set(g) for g in golden_decisions.values())))
    gdec = {m: [golden_decisions[m][k] for k in gkeys] for m in MODELS}
    print("\n== golden-level coverage agreement (n=%d) ==" % len(gkeys))
    golden_stats = {}
    for i, a in enumerate(MODELS):
        for b in MODELS[i + 1:]:
            agree = sum(x == y for x, y in zip(gdec[a], gdec[b])) / len(gdec[a])
            golden_stats[f"{a} vs {b}"] = {"agreement": agree, "kappa": kappa(gdec[a], gdec[b])}
            print(f"{a:22} vs {b:22} agree={100*agree:5.1f}% kappa={kappa(gdec[a],gdec[b]):.3f}")
    gall = sum(len({gdec[m][i] for m in MODELS}) == 1 for i in range(len(gkeys))) / len(gkeys)
    print(f"all three agree: {100*gall:.1f}%")

    print("\n== per-judge scores (official step3 semantics) ==")
    print(f"{'judge':22} {'profile':7} {'P':>6} {'R':>6} {'F1':>6} {'F2':>6} {'TP':>4} {'FP':>4} {'FN':>4}")
    score_rows = {}
    for m in MODELS:
        for prof in PROFILES:
            s = summaries[m]["profiles"][prof]
            score_rows[(m, prof)] = s
            print(f"{m:22} {prof:7} {100*s['P']:5.1f}% {100*s['R']:5.1f}% {100*s['F1']:5.1f}% {100*s['F2']:5.1f}% {s['tp']:4d} {s['fp']:4d} {s['fn']:4d}")

    print("\n== median across judges ==")
    med = {}
    for prof in PROFILES:
        med[prof] = {
            key: statistics.median(score_rows[(m, prof)][key] for m in MODELS)
            for key in ("P", "R", "F1", "F2", "tp", "fp", "fn")
        }
        s = med[prof]
        print(f"{prof:7} P={100*s['P']:.1f}% R={100*s['R']:.1f}% F1={100*s['F1']:.1f}% F2={100*s['F2']:.1f}%")

    # 2-of-3 majority, clearly non-official. Score it with the same official
    # aggregation so the extra row is at least comparable to the judge rows.
    golden_map = load_golden()
    maj_totals = {prof: {"tp": 0, "fp": 0, "fn": 0} for prof in PROFILES}
    for path in glob.glob(f"{BENCH}/results/*.json"):
        payload = json.load(open(path, encoding="utf-8"))
        iid = payload["instance_id"]
        findings = payload.get("findings") or []
        gcs = golden_map.get(payload.get("url")) or []
        cand_matched = [False] * len(findings)
        golden_matched = [False] * len(gcs)
        for gi in range(len(gcs)):
            for fi in range(len(findings)):
                k = f"{iid}||{gi}||{fi}"
                if k in idx and sum(decisions[m][idx[k]] for m in MODELS) >= 2:
                    cand_matched[fi] = True
                    golden_matched[gi] = True
        fp = sum(1 for x in cand_matched if not x)
        for prof, cats in PROFILE_CATS.items():
            tp_in = sum(1 for gi, gc in enumerate(gcs) if golden_matched[gi] and gc.get("category") in cats)
            fn_in = sum(1 for gi, gc in enumerate(gcs) if gc.get("category") in cats and not golden_matched[gi])
            maj_totals[prof]["tp"] += tp_in
            maj_totals[prof]["fp"] += fp
            maj_totals[prof]["fn"] += fn_in
    maj_scores = {}
    print("\n== extra: 2-of-3 majority (non-official) ==")
    for prof in PROFILES:
        t = maj_totals[prof]
        p = t["tp"] / (t["tp"] + t["fp"]) if t["tp"] + t["fp"] else 0.0
        r = t["tp"] / (t["tp"] + t["fn"]) if t["tp"] + t["fn"] else 0.0
        maj_scores[prof] = {"P": p, "R": r, "F1": fbeta(p, r, 1), "F2": fbeta(p, r, 2), **t}
        print(f"{prof:7} P={100*p:.1f}% R={100*r:.1f}% F1={100*fbeta(p,r,1):.1f}% F2={100*fbeta(p,r,2):.1f}%")

    out = {
        "judges": MODELS,
        "pairs": len(keys),
        "pair_level": {"pairwise": pair_stats, "all_three_agree": all_agree},
        "golden_level": {"n": len(gkeys), "pairwise": golden_stats, "all_three_agree": gall},
        "scores": {m: summaries[m]["profiles"] for m in MODELS},
        "median": med,
        "majority_ensemble": maj_scores,
    }
    json.dump(out, open(f"{BENCH}/judge_official_compare.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"\nwrote {BENCH}/judge_official_compare.json")


if __name__ == "__main__":
    main()
