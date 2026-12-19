"""C-14 arm analysis: P/R/B by file-count bucket, paired deltas, coverage, cost.

Arms are results dirs produced by aacr_reviewpi_bridge.py. A is the matched-108
default run; P/C/B are the new arms. All arms are restricted to the same 43
instances (iterF91-108-large43.jsonl).
"""
from __future__ import annotations

import glob
import json
import os
import re
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
# 用法：python analyze_c14_arms.py [large12|large43]
# 臂目录按 tag 拼：20261202-c14-a-<tag> / -c-<tag>；P 固定用 p-rep2（覆盖 43 实例）。
# 用法：python analyze_c14_arms.py [large12|large43|all108]
R = f"{EVAL}/results/iterF91-108/reviewpi"
TAG = sys.argv[1] if len(sys.argv) > 1 else "large12"
BASE = f"{R}/20261201-noextra-think-matched-108"
if TAG == "all108":
    DATASET = f"{EVAL}/data/iterF91-108.jsonl"
    A_DIRS = [f"{R}/20261202-c14-a-large43", f"{R}/20261202-c14-a-small65"]
    C_DIRS = [f"{R}/20261202-c14-c-large43", f"{R}/20261202-c14-c-small65"]
else:
    DATASET = f"{EVAL}/data/iterF91-108-{TAG}.jsonl"
    A_DIRS = [f"{R}/20261202-c14-a-{TAG}"]
    C_DIRS = [f"{R}/20261202-c14-c-{TAG}"]
ARMS = {
    "A_hist": [BASE],
    "A": A_DIRS,
    "P": [f"{R}/20261202-c14-p-rep2"],
    "C": C_DIRS,
}
O91 = f"{EVAL}/results/iterF91/ocr/ocr-full-rejudge-20261130"
O17 = f"{EVAL}/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"
BUCKETS = [("1-4", lambda n: 1 <= n <= 4), ("5", lambda n: n == 5), ("6-10", lambda n: 6 <= n <= 10), ("11-20", lambda n: 11 <= n <= 20), ("21+", lambda n: n >= 21)]


def bucket(n: int) -> str:
    for label, pred in BUCKETS:
        if pred(n):
            return label
    return "other"


def file_counts() -> dict[str, int]:
    out = {}
    for p in glob.glob(BASE + "/.reviewpi/diff/*.diff"):
        inst = os.path.basename(p)[:-5]
        text = open(p, encoding="utf-8", errors="replace").read()
        paths = set()
        for line in text.splitlines():
            m = re.match(r"^diff --git a/(.*?) b/(.*)$", line)
            if m and m.group(2) != "/dev/null":
                paths.add(m.group(2))
        out[inst] = len(paths)
    return out


def rounds(arm_dirs) -> list[str]:
    if isinstance(arm_dirs, str):
        arm_dirs = [arm_dirs]
    files = []
    for d in arm_dirs:
        files += sorted(glob.glob(d + "/metrics_claude_*_round_*.json"))
    return files


def instance_metrics(row: dict) -> dict:
    comments = [c for c in (row.get("comments") or []) if c.get("note")]
    generated = row.get("generated_comments") or []
    hits = sum(1 for g in generated if g.get("hit_new_gt") is True)
    covered = sum(1 for c in comments if c.get("file_semantic_match") is True)
    return {"hits": hits, "generated": len(generated), "covered": covered, "expected": len(comments)}


def arm_round_metrics(arm_dirs, ids: set[str]) -> list[dict[str, dict]]:
    """Merge round files across multiple results dirs by round number."""
    if isinstance(arm_dirs, str):
        arm_dirs = [arm_dirs]
    by_round: dict[int, dict[str, dict]] = defaultdict(dict)
    for path in rounds(arm_dirs):
        m = re.search(r"_round_(\d+)\.json$", path)
        if not m:
            continue
        rn = int(m.group(1))
        data = json.load(open(path, encoding="utf-8"))
        for row in data.get("eval_res") or []:
            if row.get("instance_id") in ids:
                by_round[rn][row["instance_id"]] = instance_metrics(row)
    return [by_round[k] for k in sorted(by_round) if by_round[k]]


def pooled(per_round: list[dict[str, dict]], ids: set[str]) -> dict:
    acc = defaultdict(float)
    for per in per_round:
        for inst in ids:
            m = per.get(inst)
            if m:
                for k in ("hits", "generated", "covered", "expected"):
                    acc[k] += m[k]
    n = len(per_round) or 1
    p = acc["hits"] / acc["generated"] if acc["generated"] else 0.0
    r = acc["covered"] / acc["expected"] if acc["expected"] else 0.0
    b = 2 * p * r / (p + r) if (p + r) else 0.0
    return {"P": p, "R": r, "B": b, **{k: acc[k] / n for k in ("hits", "generated", "covered", "expected")}}


def per_instance_avg(per_round: list[dict[str, dict]], ids: set[str]) -> dict[str, dict]:
    out = {}
    for inst in ids:
        vals = [per[inst] for per in per_round if inst in per]
        if not vals:
            continue
        p = sum(v["hits"] for v in vals) / sum(v["generated"] for v in vals) if sum(v["generated"] for v in vals) else 0
        r = sum(v["covered"] for v in vals) / sum(v["expected"] for v in vals) if sum(v["expected"] for v in vals) else 0
        b = 2 * p * r / (p + r) if (p + r) else 0
        out[inst] = {"P": p, "R": r, "B": b, "hits": sum(v["hits"] for v in vals) / len(vals),
                     "generated": sum(v["generated"] for v in vals) / len(vals),
                     "covered": sum(v["covered"] for v in vals) / len(vals),
                     "expected": sum(v["expected"] for v in vals) / len(vals)}
    return out


def coverage_for(arm_dirs, ids: set[str]) -> dict:
    if isinstance(arm_dirs, str):
        arm_dirs = [arm_dirs]
    acc = defaultdict(float)
    p_files = 0
    for inst in ids:
        pats = []
        for d in arm_dirs:
            pats += [p for p in glob.glob(f"{d}/.reviewpi/tasks/{inst}/audit/*.json") if f"{os.sep}shards{os.sep}" not in p]
        if not pats:
            continue
        audit = json.load(open(sorted(pats)[-1], encoding="utf-8"))
        counts = (audit.get("coverage") or {}).get("counts") or {}
        for k in ("hunks", "candidate", "noIssue", "notReached"):
            acc[k] += counts.get(k) or 0
        for k, v in (counts.get("byCause") or {}).items():
            acc["cause_" + k] += v or 0
        acc["toolCalls"] += audit.get("toolCalls") or 0
        usage = audit.get("usage") or {}
        acc["inputTokens"] += usage.get("inputTokens") or 0
        acc["outputTokens"] += usage.get("outputTokens") or 0
        acc["cacheReadTokens"] += usage.get("cacheReadTokens") or 0
        repair = (audit.get("coverageRepair") or {}).get("usage") or {}
        acc["repairInput"] += repair.get("inputTokens") or 0
        acc["repairOutput"] += repair.get("outputTokens") or 0
        p_files += 1
    # duration from bridge result
    for inst in ids:
        for d in arm_dirs:
            p = f"{d}/{inst}.json"
            if os.path.exists(p):
                acc["duration"] += json.load(open(p, encoding="utf-8")).get("duration_seconds") or 0
                break
    return {"files": p_files, **acc}


def ocr_per_round(ids: set[str]) -> list[dict[str, dict]]:
    rounds_out = []
    for path in sorted(glob.glob(O91 + "/metrics_ocr_*_round_*.json")):
        data = json.load(open(path, encoding="utf-8"))
        per = {r["instance_id"]: instance_metrics(r) for r in data.get("eval_res") or [] if r.get("instance_id") in ids}
        rounds_out.append(per)
    # missing17 is single rejudged file; add to each round as an extra source
    if os.path.exists(O17):
        data = json.load(open(O17, encoding="utf-8"))
        per17 = {r["instance_id"]: instance_metrics(r) for r in data.get("eval_res") or [] if r.get("instance_id") in ids}
        for per in rounds_out:
            per.update(per17)
    return rounds_out


def fmt(x: float) -> str:
    return f"{100*x:.1f}%"


def main() -> None:
    ids = {json.loads(line)["instance_id"] for line in open(DATASET, encoding="utf-8") if line.strip()}
    fc = file_counts()
    buckets = defaultdict(set)
    for inst in ids:
        buckets[bucket(fc.get(inst, 0))].add(inst)

    arm_data = {}
    for name, dirs in ARMS.items():
        dirs = dirs if isinstance(dirs, list) else [dirs]
        dirs = [d for d in dirs if os.path.isdir(d)]
        if not dirs or not rounds(dirs):
            continue
        per_round = arm_round_metrics(dirs, ids)
        arm_data[name] = {
            "overall": pooled(per_round, ids),
            "by_bucket": {b: pooled(per_round, bucket_ids) for b, bucket_ids in buckets.items()},
            "instances": per_instance_avg(per_round, ids),
            "coverage": coverage_for(dirs, ids),
            "rounds": len(per_round),
        }

    ocr_rounds = ocr_per_round(ids)
    ocr = {
        "overall": pooled(ocr_rounds, ids),
        "by_bucket": {b: pooled(ocr_rounds, bucket_ids) for b, bucket_ids in buckets.items()},
        "instances": per_instance_avg(ocr_rounds, ids),
        "rounds": len(ocr_rounds),
    }

    print(f"# C-14 arm metrics ({len(ids)} instances / {sum(len(json.loads(line).get('reference_comments') or []) for line in open(DATASET, encoding='utf-8') if line.strip())} GT)\n")
    print("| arm | rounds | P | R | B | gen | hits | covered |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in arm_data.items():
        o = d["overall"]
        print(f"| {name} | {d['rounds']} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['generated']:.0f} | {o['hits']:.0f} | {o['covered']:.0f} |")
    o = ocr["overall"]
    print(f"| OCR | {ocr['rounds']} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['generated']:.0f} | {o['hits']:.0f} | {o['covered']:.0f} |")

    print("\n## By file-count bucket\n")
    print("| bucket | arm | P | R | B | gen | hits | covered |")
    print("|---|---|---:|---:|---:|---:|---:|---:|")
    for b in ("1-4", "5", "6-10", "11-20", "21+"):
        for name, d in arm_data.items():
            o = d["by_bucket"][b]
            print(f"| {b} | {name} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['generated']:.0f} | {o['hits']:.0f} | {o['covered']:.0f} |")
        o = ocr["by_bucket"][b]
        print(f"| {b} | OCR | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['generated']:.0f} | {o['hits']:.0f} | {o['covered']:.0f} |")

    print("\n## Paired deltas vs A (per-instance average over rounds)\n")
    print("| arm | ΔP | ΔR | ΔB | win/loss/tie (B) |")
    print("|---|---:|---:|---:|---:|")
    a_inst = arm_data.get("A", {}).get("instances") or {}
    for name, d in arm_data.items():
        if name == "A":
            continue
        wins = losses = ties = 0
        dp = dr = db = 0.0
        count = 0
        for inst, m in d["instances"].items():
            if inst not in a_inst:
                continue
            count += 1
            dp += m["P"] - a_inst[inst]["P"]
            dr += m["R"] - a_inst[inst]["R"]
            db += m["B"] - a_inst[inst]["B"]
            delta = m["B"] - a_inst[inst]["B"]
            wins += 1 if delta > 0.005 else 0
            losses += 1 if delta < -0.005 else 0
            ties += 1 if abs(delta) <= 0.005 else 0
        if count:
            print(f"| {name} | {100*dp/count:+.1f}pp | {100*dr/count:+.1f}pp | {100*db/count:+.1f}pp | {wins}/{losses}/{ties} |")

    print("\n## Coverage / cost\n")
    print("| arm | files | hunks | candidate | noIssue | notReached | budget | no-signal | toolCalls | dur(s) |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in arm_data.items():
        c = d["coverage"]
        print(f"| {name} | {c['files']:.0f} | {c['hunks']:.0f} | {c['candidate']:.0f} | {c['noIssue']:.0f} | {c['notReached']:.0f} | {c['cause_budget']:.0f} | {c['cause_no-signal']:.0f} | {c['toolCalls']:.0f} | {c['duration']:.0f} |")


if __name__ == "__main__":
    main()
