"""G 臂（按组深度路由）vs A′/C/E：11–20 的 21 实例。"""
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
    "A'": f"{R}/20261202-c14-a-large43",
    "C": f"{R}/20261202-c14-c-large43",
    "G": f"{R}/20261202-c14-g-large11-20",
    "E": f"{R}/20261202-c14-e-large11-20",
}


def ids() -> set[str]:
    return {json.loads(l)["instance_id"] for l in open(DATASET, encoding="utf-8") if l.strip()}


def rounds(d: str, want: set[str]):
    by = defaultdict(dict)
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


def pooled(rs, want):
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


def per(rs, want):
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


def cost(d: str, want):
    tok = tools = dur = 0.0
    n = 0
    for i in want:
        pats = [p for p in glob.glob(f"{d}/.reviewpi/tasks/{i}/audit/*.json") if f"{os.sep}shards{os.sep}" not in p]
        if not pats:
            continue
        a = json.load(open(sorted(pats)[-1], encoding="utf-8"))
        u = a.get("usage") or {}
        tok += (u.get("inputTokens") or 0) + (u.get("cacheReadTokens") or 0) + (u.get("outputTokens") or 0)
        tools += a.get("toolCalls") or 0
        n += 1
        bp = f"{d}/{i}.json"
        dur += (json.load(open(bp, encoding="utf-8")).get("duration_seconds") or 0) if os.path.exists(bp) else (a.get("durationMs") or 0) / 1000
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0}


def shard_profiles(d: str, want: set[str]) -> tuple[int, int]:
    full = lite = 0
    for p in glob.glob(f"{d}/.reviewpi/tasks/*/audit/shards/**/*.json", recursive=True):
        parts = p.replace(os.sep, "/").split("/")
        if parts[parts.index("tasks") + 1] not in want:
            continue
        a = json.load(open(p, encoding="utf-8"))
        log = {x["phase"]: x["requestCount"] for x in (a.get("phaseLog") or [])}
        if (log.get("Change Understanding") or 0) > 0:
            full += 1
        else:
            lite += 1
    return full, lite


def main() -> None:
    want = ids()
    data = {}
    for name, d in ARMS.items():
        rs = rounds(d, want)
        if rs:
            data[name] = rs
    print(f"# G 臂 vs A′/C/E（11–20，{len(want)} 实例）\n")
    print("| 臂 | P | R | B | gen | covered | tok/实例 | tools/实例 | 时长/实例 |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for name, rs in data.items():
        o = pooled(rs, want)
        c = cost(ARMS[name], want)
        print(
            f"| {name} | {100*o['P']:.1f}% | {100*o['R']:.1f}% | {100*o['B']:.1f}% | {o['gen']:.1f} | {o['cov']:.1f} | "
            f"{c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |"
        )
    if "G" in data:
        full, lite = shard_profiles(ARMS["G"], want)
        print(f"\nG 片级 profile：full {full} / lite {lite}")
    print("\n## 配对差（逐实例均值，pp）\n")
    print("| 对比 | ΔP | ΔR | ΔB | 胜/负/平 |")
    print("|---|---:|---:|---:|---:|")
    base = per(data["A'"], want) if "A'" in data else {}
    for name, rs in data.items():
        if name == "A'":
            continue
        cur = per(rs, want)
        common = [i for i in cur if i in base]
        dp = sum(cur[i][0] - base[i][0] for i in common) / len(common)
        dr = sum(cur[i][1] - base[i][1] for i in common) / len(common)
        db = sum(cur[i][2] - base[i][2] for i in common) / len(common)
        w = sum(1 for i in common if cur[i][2] - base[i][2] > 0.005)
        l = sum(1 for i in common if cur[i][2] - base[i][2] < -0.005)
        print(f"| {name} vs A' | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")
    for target in ("C", "E"):
        if "G" not in data or target not in data:
            continue
        g = per(data["G"], want)
        t = per(data[target], want)
        common = [i for i in g if i in t]
        dp = sum(g[i][0] - t[i][0] for i in common) / len(common)
        dr = sum(g[i][1] - t[i][1] for i in common) / len(common)
        db = sum(g[i][2] - t[i][2] for i in common) / len(common)
        w = sum(1 for i in common if g[i][2] - t[i][2] > 0.005)
        l = sum(1 for i in common if g[i][2] - t[i][2] < -0.005)
        print(f"| G vs {target} | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")


if __name__ == "__main__":
    main()
