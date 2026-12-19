"""E/B 2x2：11–20 桶（21 实例）的分片 × 阶段集实验。

臂：
  A' : 不分片 + 六阶段（c14-a-large43 过滤 11–20）
  B  : 不分片 + lite（c14-b-large11-20）
  C  : 4 文件/片 + lite（c14-c-large43 过滤 11–20）
  E  : 4 文件/片 + 六阶段（c14-e-large11-20）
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
DATASET = f"{EVAL}/data/iterF91-108-large11-20.jsonl"
ARMS = {
    "A'": ("不分片", "六阶段", f"{R}/20261202-c14-a-large43"),
    "B": ("不分片", "lite", f"{R}/20261202-c14-b-large11-20"),
    "C": ("4 文件/片", "lite", f"{R}/20261202-c14-c-large43"),
    "E": ("4 文件/片", "六阶段", f"{R}/20261202-c14-e-large11-20"),
}


def ids() -> set[str]:
    return {json.loads(l)["instance_id"] for l in open(DATASET, encoding="utf-8") if l.strip()}


def rounds(d: str, want: set[str]) -> list[dict[str, dict]]:
    by: dict[int, dict[str, dict]] = defaultdict(dict)
    for p in glob.glob(d + "/metrics_claude_*_round_*.json"):
        rn = int(re.search(r"_round_(\d+)\.json$", p).group(1))
        for row in json.load(open(p, encoding="utf-8")).get("eval_res") or []:
            if row.get("instance_id") in want:
                by[rn][row["instance_id"]] = row
    return [by[k] for k in sorted(by) if by[k]]


def met(row: dict) -> tuple[int, int, int, int]:
    cs = [c for c in (row.get("comments") or []) if c.get("note")]
    gs = row.get("generated_comments") or []
    return (
        sum(1 for g in gs if g.get("hit_new_gt") is True),
        len(gs),
        sum(1 for c in cs if c.get("file_semantic_match") is True),
        len(cs),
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
    P = a[0] / a[1] if a[1] else 0
    Rr = a[2] / a[3] if a[3] else 0
    return {"P": P, "R": Rr, "B": 2 * P * Rr / (P + Rr) if P + Rr else 0, "gen": a[1] / n, "cov": a[2] / n}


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
        P = h / g if g else 0
        Rr = c / e if e else 0
        out[i] = (P, Rr, 2 * P * Rr / (P + Rr) if P + Rr else 0)
    return out


def cost(d: str, want: set[str]) -> dict:
    tok = tools = dur = 0.0
    n = 0
    for i in want:
        pats = [p for p in glob.glob(f"{d}/.reviewpi/tasks/{i}/audit/*.json") if f"{os.sep}shards{os.sep}" not in p]
        if not pats:
            continue
        a = json.load(open(sorted(pats)[-1], encoding="utf-8"))
        n += 1
        u = a.get("usage") or {}
        tok += (u.get("inputTokens") or 0) + (u.get("cacheReadTokens") or 0) + (u.get("outputTokens") or 0)
        tools += a.get("toolCalls") or 0
        bp = f"{d}/{i}.json"
        if os.path.exists(bp):
            dur += json.load(open(bp, encoding="utf-8")).get("duration_seconds") or 0
        else:
            dur += (a.get("durationMs") or 0) / 1000
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0, "n": n}


def main() -> None:
    want = ids()
    data = {}
    for name, (shard, phase, d) in ARMS.items():
        rs = rounds(d, want)
        if not rs:
            print(f"[skip] {name}（{phase}）无评测")
            continue
        data[name] = {"rs": rs, "shard": shard, "phase": phase, "cost": cost(d, want), "dir": d}

    print(f"# E/B 2x2（{len(want)} 实例，11–20 文件）\n")
    print("| 臂 | 分片 | 阶段 | P | R | B | gen | covered | tok/实例 | tools/实例 | 时长/实例(s) |")
    print("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in data.items():
        o = pooled(d["rs"], want)
        c = d["cost"]
        print(
            f"| {name} | {d['shard']} | {d['phase']} | {100*o['P']:.1f}% | {100*o['R']:.1f}% | "
            f"{100*o['B']:.1f}% | {o['gen']:.1f} | {o['cov']:.1f} | {c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |"
        )

    print("\n## 配对差（逐实例均值，pp）\n")
    print("| 对比 | ΔP | ΔR | ΔB | 胜/负/平 |")
    print("|---|---:|---:|---:|---:|")
    base = per_inst(data["A'"]["rs"], want) if "A'" in data else {}
    for name, d in data.items():
        if name == "A'":
            continue
        cur = per_inst(d["rs"], want)
        common = [i for i in cur if i in base]
        dp = sum(cur[i][0] - base[i][0] for i in common) / len(common)
        dr = sum(cur[i][1] - base[i][1] for i in common) / len(common)
        db = sum(cur[i][2] - base[i][2] for i in common) / len(common)
        w = sum(1 for i in common if cur[i][2] - base[i][2] > 0.005)
        l = sum(1 for i in common if cur[i][2] - base[i][2] < -0.005)
        print(f"| {name} vs A' | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")
    if {"C", "E"} <= set(data):
        c = per_inst(data["C"]["rs"], want)
        e = per_inst(data["E"]["rs"], want)
        common = [i for i in e if i in c]
        dp = sum(e[i][0] - c[i][0] for i in common) / len(common)
        dr = sum(e[i][1] - c[i][1] for i in common) / len(common)
        db = sum(e[i][2] - c[i][2] for i in common) / len(common)
        w = sum(1 for i in common if e[i][2] - c[i][2] > 0.005)
        l = sum(1 for i in common if e[i][2] - c[i][2] < -0.005)
        print(f"| E vs C | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")
    if {"B", "C"} <= set(data):
        b = per_inst(data["B"]["rs"], want)
        c = per_inst(data["C"]["rs"], want)
        common = [i for i in c if i in b]
        db = sum(c[i][2] - b[i][2] for i in common) / len(common)
        print(f"\nB vs C 配对 ΔB：{100*db:+.1f}pp（分片在 lite 下的净效应）")


if __name__ == "__main__":
    main()
