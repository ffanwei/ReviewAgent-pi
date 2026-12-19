"""E rep2 vs A-prime rep2 on the same 21 11-20 instances."""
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
DATASET = f"{EVAL}/data/iterF91-108-large11-20.jsonl"
ARMS = {
    "E rep1": f"{R}/20261202-c14-e-large11-20",
    "A' rep1": f"{R}/20261202-c14-a-large43",
    "E rep2": f"{R}/20261203-c14-e-11-20-rep2",
    "A' rep2": f"{R}/20261203-c14-a-11-20-rep2",
}


def ids() -> set[str]:
    return {json.loads(line)["instance_id"] for line in open(DATASET, encoding="utf-8") if line.strip()}


def rounds(directory: str, want: set[str]) -> list[dict[str, dict]]:
    by: dict[int, dict[str, dict]] = defaultdict(dict)
    for path in glob.glob(directory + "/metrics_claude_*_round_*.json"):
        rn = int(re.search(r"_round_(\d+)\.json$", path).group(1))
        for row in json.load(open(path, encoding="utf-8")).get("eval_res") or []:
            if row.get("instance_id") in want:
                by[rn][row["instance_id"]] = row
    return [by[k] for k in sorted(by) if by[k]]


def met(row: dict) -> tuple[int, int, int, int]:
    comments = [c for c in (row.get("comments") or []) if c.get("note")]
    generated = row.get("generated_comments") or []
    return (
        sum(1 for g in generated if g.get("hit_new_gt") is True),
        len(generated),
        sum(1 for c in comments if c.get("file_semantic_match") is True),
        len(comments),
    )


def pooled(rs: list[dict[str, dict]], want: set[str]) -> dict:
    a = [0, 0, 0, 0]
    for r in rs:
        for i in want:
            if i in r:
                v = met(r[i])
                for k in range(4):
                    a[k] += v[k]
    n = len(rs) or 1
    p = a[0] / a[1] if a[1] else 0
    rec = a[2] / a[3] if a[3] else 0
    return {"P": p, "R": rec, "B": 2 * p * rec / (p + rec) if p + rec else 0,
            "gen": a[1] / n, "cov": a[2] / n}


def per_inst(rs: list[dict[str, dict]], want: set[str]) -> dict[str, tuple[float, float, float]]:
    out = {}
    for i in want:
        vs = [met(r[i]) for r in rs if i in r]
        if not vs:
            continue
        g = sum(v[1] for v in vs)
        h = sum(v[0] for v in vs)
        e = sum(v[3] for v in vs)
        c = sum(v[2] for v in vs)
        p = h / g if g else 0
        rec = c / e if e else 0
        out[i] = (p, rec, 2 * p * rec / (p + rec) if p + rec else 0)
    return out


def cost(directory: str, want: set[str]) -> dict:
    tok = tools = dur = 0.0
    n = 0
    for i in want:
        pats = [p for p in glob.glob(f"{directory}/.reviewpi/tasks/{i}/audit/*.json")
                if f"{os.sep}shards{os.sep}" not in p]
        if not pats:
            continue
        audit = json.load(open(sorted(pats)[-1], encoding="utf-8"))
        n += 1
        u = audit.get("usage") or {}
        tok += (u.get("inputTokens") or 0) + (u.get("cacheReadTokens") or 0) + (u.get("outputTokens") or 0)
        tools += audit.get("toolCalls") or 0
        dur += audit.get("durationMs", 0) / 1000
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0, "n": n}


def main() -> None:
    want = ids()
    data = {}
    for name, directory in ARMS.items():
        rs = rounds(directory, want)
        if not rs:
            print(f"[skip] {name}: no metrics in {directory}")
            continue
        data[name] = {"rs": rs, "dir": directory, "cost": cost(directory, want)}

    print(f"# E/A′ rep2（{len(want)} 实例，11–20 文件）\n")
    print("| 臂 | P | R | B | gen | covered | tok/实例 | tools/实例 |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in data.items():
        o = pooled(d["rs"], want)
        c = d["cost"]
        print(f"| {name} | {100*o['P']:.1f}% | {100*o['R']:.1f}% | **{100*o['B']:.1f}%** | "
              f"{o['gen']:.1f} | {o['cov']:.1f} | {c['tok']/1000:.0f}k | {c['tools']:.0f} |")

    print("\n## 配对差（逐实例均值，pp）\n")
    print("| 对比 | ΔP | ΔR | ΔB | 胜/负/平 |")
    print("|---|---:|---:|---:|---:|")
    for a, b in [("E rep2", "A' rep2"), ("E rep2", "E rep1"), ("A' rep2", "A' rep1"),
                 ("E rep1", "A' rep1")]:
        if a not in data or b not in data:
            continue
        pa, pb = per_inst(data[a]["rs"], want), per_inst(data[b]["rs"], want)
        common = [i for i in pa if i in pb]
        dp = sum(pa[i][0] - pb[i][0] for i in common) / len(common)
        dr = sum(pa[i][1] - pb[i][1] for i in common) / len(common)
        db = sum(pa[i][2] - pb[i][2] for i in common) / len(common)
        w = sum(1 for i in common if pa[i][2] - pb[i][2] > 0.005)
        l = sum(1 for i in common if pa[i][2] - pb[i][2] < -0.005)
        print(f"| {a} vs {b} | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")

    if {"E rep2", "A' rep2"} <= set(data):
        e = per_inst(data["E rep2"]["rs"], want)
        a = per_inst(data["A' rep2"]["rs"], want)
        common = [i for i in e if i in a]
        deltas = sorted((e[i][2] - a[i][2], i) for i in common)
        print("\nE rep2 − A′ rep2 逐实例 ΔB：")
        for delta, i in deltas:
            print(f"  {i}: {100*delta:+.1f}pp")


if __name__ == "__main__":
    main()
