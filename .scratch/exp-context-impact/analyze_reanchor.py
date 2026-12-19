"""reanchorDiff 对照：A′ vs full vs index（25 实例：11–20 + 21+）。

用法：python analyze_reanchor.py
读 bridge 结果目录 + 3 轮判官 metrics，输出整体/逐桶 P/R/B、配对差、重复率、成本。
口径与 analyze_c14_arms.py 一致（P=hit_new_gt/generated，R=file_semantic_match/expected）。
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
R = f"{EVAL}/results/iterF91-108/reviewpi"
DATASET = f"{EVAL}/data/iterF91-108-large25.jsonl"
BASE_DIFFS = f"{R}/20261201-noextra-think-matched-108/.reviewpi/diff"
ARMS = {
    "A'": [f"{R}/20261202-c14-a-large43"],
    "full": [f"{R}/20261202-c14-reanchor-full"],
    "index": [f"{R}/20261202-c14-reanchor-index"],
}
BUCKETS = [("11-20", 11, 20), ("21+", 21, 10**9)]


def bucket(n: int) -> str | None:
    for label, lo, hi in BUCKETS:
        if lo <= n <= hi:
            return label
    return None


def file_counts() -> dict[str, int]:
    out = {}
    for p in glob.glob(BASE_DIFFS + "/*.diff"):
        inst = os.path.basename(p)[:-5]
        text = open(p, encoding="utf-8", errors="replace").read()
        paths = {
            m.group(2)
            for m in re.finditer(r"^diff --git a/(.*?) b/(.*)$", text, re.M)
            if m.group(2) != "/dev/null"
        }
        out[inst] = len(paths)
    return out


def instance_metrics(row: dict) -> dict:
    comments = [c for c in (row.get("comments") or []) if c.get("note")]
    generated = row.get("generated_comments") or []
    hits = sum(1 for g in generated if g.get("hit_new_gt") is True)
    covered = sum(1 for c in comments if c.get("file_semantic_match") is True)
    return {"hits": hits, "generated": len(generated), "covered": covered, "expected": len(comments)}


def arm_round_metrics(dirs: list[str], ids: set[str]) -> list[dict[str, dict]]:
    by_round: dict[int, dict[str, dict]] = defaultdict(dict)
    for d in dirs:
        for path in sorted(glob.glob(d + "/metrics_claude_*_round_*.json")):
            m = re.search(r"_round_(\d+)\.json$", path)
            if not m:
                continue
            data = json.load(open(path, encoding="utf-8"))
            for row in data.get("eval_res") or []:
                if row.get("instance_id") in ids:
                    by_round[int(m.group(1))][row["instance_id"]] = instance_metrics(row)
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
        out[inst] = {"P": p, "R": r, "B": b}
    return out


def coverage_for(dirs: list[str], ids: set[str]) -> dict:
    acc = defaultdict(float)
    for inst in ids:
        pats = []
        for d in dirs:
            pats += [p for p in glob.glob(f"{d}/.reviewpi/tasks/{inst}/audit/*.json") if f"{os.sep}shards{os.sep}" not in p]
        for inst_d, d in [(inst, d) for d in dirs]:
            p = f"{d}/{inst}.json"
            if os.path.exists(p):
                acc["duration"] += json.load(open(p, encoding="utf-8")).get("duration_seconds") or 0
                break
        if not pats:
            continue
        a = json.load(open(sorted(pats)[-1], encoding="utf-8"))
        counts = (a.get("coverage") or {}).get("counts") or {}
        for k in ("hunks", "candidate", "noIssue", "notReached"):
            acc[k] += counts.get(k) or 0
        for k, v in (counts.get("byCause") or {}).items():
            acc["cause_" + k] += v or 0
        acc["toolCalls"] += a.get("toolCalls") or 0
        usage = a.get("usage") or {}
        acc["inputTokens"] += usage.get("inputTokens") or 0
        acc["outputTokens"] += usage.get("outputTokens") or 0
        acc["instances"] += 1
    return dict(acc)


def duplicate_stats(dirs: list[str], ids: set[str]) -> tuple[int, int]:
    """(重复条数, 总条数)：同一实例内 (file, line) 出现多次即重复。"""
    dup = total = 0
    for inst in ids:
        findings = None
        for d in dirs:
            p = f"{d}/{inst}.json"
            if os.path.exists(p):
                findings = json.load(open(p, encoding="utf-8")).get("review_output") or []
                break
        if findings is None:
            continue
        seen = set()
        for f in findings:
            total += 1
            key = (f.get("file"), f.get("line"))
            if key in seen:
                dup += 1
            seen.add(key)
    return dup, total


def fmt(x: float) -> str:
    return f"{100*x:.1f}%"


def main() -> None:
    ids = {json.loads(line)["instance_id"] for line in open(DATASET, encoding="utf-8") if line.strip()}
    fc = file_counts()
    buckets = defaultdict(set)
    for inst in ids:
        b = bucket(fc.get(inst, 0))
        if b:
            buckets[b].add(inst)

    data = {}
    for name, dirs in ARMS.items():
        dirs = [d for d in dirs if os.path.isdir(d)]
        per_round = arm_round_metrics(dirs, ids)
        if not per_round:
            print(f"[skip] {name}: 无判官 metrics")
            continue
        dup, total = duplicate_stats(dirs, ids)
        data[name] = {
            "rounds": len(per_round),
            "overall": pooled(per_round, ids),
            "by_bucket": {b: pooled(per_round, bi) for b, bi in buckets.items()},
            "instances": per_instance_avg(per_round, ids),
            "coverage": coverage_for(dirs, ids),
            "dup": dup,
            "total": total,
        }

    print(f"# reanchorDiff 对照（{len(ids)} 实例）\n")
    print("| arm | rounds | P | R | B | gen | hits | covered |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in data.items():
        o = d["overall"]
        print(f"| {name} | {d['rounds']} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['generated']:.0f} | {o['hits']:.0f} | {o['covered']:.0f} |")

    print("\n## 逐桶\n")
    print("| bucket | arm | P | R | B | gen | hits | covered |")
    print("|---|---|---:|---:|---:|---:|---:|---:|")
    for b in ("11-20", "21+"):
        for name, d in data.items():
            o = d["by_bucket"][b]
            print(f"| {b} | {name} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['generated']:.0f} | {o['hits']:.0f} | {o['covered']:.0f} |")

    print("\n## 配对差 vs A′（逐实例均值，pp）\n")
    print("| arm | ΔP | ΔR | ΔB | win/loss/tie (B) |")
    print("|---|---:|---:|---:|---:|")
    a_inst = data.get("A'", {}).get("instances") or {}
    for name, d in data.items():
        if name == "A'":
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
            delta = m["B"] - a_inst[inst]["B"]
            db += delta
            wins += 1 if delta > 0.005 else 0
            losses += 1 if delta < -0.005 else 0
            ties += 1 if abs(delta) <= 0.005 else 0
        if count:
            print(f"| {name} | {100*dp/count:+.1f} | {100*dr/count:+.1f} | {100*db/count:+.1f} | {wins}/{losses}/{ties} |")

    print("\n## 重复率 / 覆盖 / 成本\n")
    print("| arm | dup | total | dup% | hunks | notReached | budget | toolCalls | inputTok | dur(s) |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in data.items():
        c = d["coverage"]
        dup_pct = d["dup"] / d["total"] if d["total"] else 0
        print(
            f"| {name} | {d['dup']} | {d['total']} | {fmt(dup_pct)} | {c.get('hunks',0):.0f} | "
            f"{c.get('notReached',0):.0f} | {c.get('cause_budget',0):.0f} | {c.get('toolCalls',0):.0f} | "
            f"{c.get('inputTokens',0):.0f} | {c.get('duration',0):.0f} |"
        )


if __name__ == "__main__":
    main()
