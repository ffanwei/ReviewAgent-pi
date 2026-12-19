"""Sweep verifier retention policies over existing 108 findings.

Reads verifier/verdicts.jsonl (+ manifest for n_gt/matched_gt already in verdicts).
Computes P/R/B for: all, pass-only, pass+uncertain, and an oracle upper bound.
"""
from __future__ import annotations

import json
import os
import re
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
VERD = sys.argv[1] if len(sys.argv) > 1 else "D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/verifier/verdicts.jsonl"
ARMS_ONLY = set(sys.argv[2].split(",")) if len(sys.argv) > 2 else {"A", "C"}
DIFFS = f"{EVAL}/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108/.reviewpi/diff"


def bucket(n: int) -> str:
    return "1-4" if n <= 4 else ("5" if n == 5 else ("6-10" if n <= 10 else ("11-20" if n <= 20 else "21+")))


def file_counts() -> dict[str, int]:
    out = {}
    for p in os.listdir(DIFFS):
        if not p.endswith(".diff"):
            continue
        text = open(os.path.join(DIFFS, p), encoding="utf-8", errors="replace").read()
        paths = set()
        for line in text.splitlines():
            m = re.match(r"^diff --git a/(.*?) b/(.*)$", line)
            if m and m.group(2) != "/dev/null":
                paths.add(m.group(2))
        out[p[:-5]] = len(paths)
    return out


def gt_counts() -> dict[str, int]:
    out = {}
    for line in open(f"{EVAL}/data/iterF91-108.jsonl", encoding="utf-8"):
        if line.strip():
            r = json.loads(line)
            out[r["instance_id"]] = len(r.get("reference_comments") or [])
    return out


def load() -> dict[tuple[str, str], list[dict]]:
    """(arm, instance) -> findings"""
    out = defaultdict(list)
    for line in open(VERD, encoding="utf-8"):
        if not line.strip():
            continue
        r = json.loads(line)
        out[(r["arm"], r["instance"])].append(r)
    return out


def metrics(findings: list[dict], keep) -> tuple[float, float, float, int, float, float]:
    kept = [f for f in findings if keep(f)]
    n = len(findings)
    if n == 0:
        return 0.0, 0.0, 0.0, 0, 0.0, 0.0
    # hits: average over the 3 judge rounds
    hits = sum(sum(1 for f in kept if f["hit_labels"][i]) for i in range(3)) / 3
    gen = len(kept)
    n_gt = max((f["n_gt"] for f in findings), default=0)
    covered = 0.0
    for i in range(3):
        gt = set()
        for f in kept:
            for g in f["matched_gt"][i]:
                gt.add(g)
        covered += len(gt)
    covered /= 3
    p = hits / gen if gen else 0.0
    r = covered / n_gt if n_gt else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return p, r, b, gen, hits, covered


POLICIES = {
    "all": lambda f: True,
    "pass only": lambda f: f["status"] == "pass",
    "pass+uncertain": lambda f: f["status"] in ("pass", "uncertain"),
    "oracle (hits kept)": lambda f: any(f["hit_labels"]),
}


def main() -> None:
    data = load()
    fc = file_counts()
    gtn = gt_counts()
    all_insts = sorted(gtn)
    arms = {"A": defaultdict(list), "C": defaultdict(list)}
    for (arm, inst), fs in data.items():
        arms[arm][inst] = fs

    print(f"{'arm':3} {'policy':18} {'P':>6} {'R':>6} {'B':>6} {'gen':>5} {'hits':>5} {'cov':>5} {'kept%':>6}")
    for arm in [a for a in ("A", "C") if a in ARMS_ONLY]:
        insts = arms[arm]
        for i in all_insts:
            insts.setdefault(i, [])
        alld = [f for fs in insts.values() for f in fs]
        for name, keep in POLICIES.items():
            total = defaultdict(float)
            gen_total = 0
            kept_total = 0
            ngt = 0
            for inst, fs in insts.items():
                p, r, b, gen, hits, cov = metrics(fs, keep)
                ngt += gtn.get(inst, 0)
                gen_total += gen
                hits_sum = sum(sum(1 for f in fs if keep(f) and f["hit_labels"][i]) for i in range(3)) / 3
                cov_sum = 0.0
                for i in range(3):
                    gt = set()
                    for f in fs:
                        if keep(f):
                            gt.update(f["matched_gt"][i])
                    cov_sum += len(gt)
                cov_sum /= 3
                total["hits"] += hits_sum
                total["cov"] += cov_sum
            kept_total = gen_total
            P = total["hits"] / kept_total if kept_total else 0
            R = total["cov"] / ngt if ngt else 0
            B = 2 * P * R / (P + R) if P + R else 0
            kept_pct = len([f for f in alld if keep(f)]) / len(alld) if alld else 0
            print(f"{arm:3} {name:18} {100*P:5.1f}% {100*R:5.1f}% {100*B:5.1f}% {kept_total:5.0f} {total['hits']:5.0f} {total['cov']:5.0f} {100*kept_pct:5.0f}%")
        print()

    # per-bucket for pass-only vs all
    print("by bucket (all -> pass only):")
    print(f"{'bucket':7} {'arm':3} {'B_all':>6} {'B_pass':>6} {'R_all':>6} {'R_pass':>6} {'P_all':>6} {'P_pass':>6}")
    for b in ("1-4", "5", "6-10", "11-20", "21+"):
        for arm in [a for a in ("A", "C") if a in ARMS_ONLY]:
            insts = {i: fs for i, fs in arms[arm].items() if bucket(fc.get(i, 0)) == b}
            if not insts:
                continue
            res = {}
            for name, keep in (("all", POLICIES["all"]), ("pass", POLICIES["pass only"])):
                ngt = sum(gtn.get(i, 0) for i in insts)
                gen = sum(sum(1 for f in fs if keep(f)) for fs in insts.values())
                hits = sum(sum(sum(1 for f in fs if keep(f) and f["hit_labels"][i]) for fs in insts.values()) for i in range(3)) / 3
                cov = sum(sum(len({g for f in fs if keep(f) for g in f["matched_gt"][i]}) for fs in insts.values()) for i in range(3)) / 3
                P = hits / gen if gen else 0
                R = cov / ngt if ngt else 0
                res[name] = (P, R, 2 * P * R / (P + R) if P + R else 0)
            print(f"{b:7} {arm:3} {100*res['all'][2]:5.1f}% {100*res['pass'][2]:5.1f}% {100*res['all'][1]:5.1f}% {100*res['pass'][1]:5.1f}% {100*res['all'][0]:5.1f}% {100*res['pass'][0]:5.1f}%")


if __name__ == "__main__":
    main()
