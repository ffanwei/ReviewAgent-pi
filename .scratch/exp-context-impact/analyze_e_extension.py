"""E 扩桶：6–10 与 21+（22 实例）的 A′/C/c2/E 对比与成本。"""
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
DATASET = f"{EVAL}/data/iterF91-108-large6-10-21plus.jsonl"
ARMS = {
    "A'": f"{R}/20261202-c14-a-large43",
    "C": f"{R}/20261202-c14-c-large43",
    "c2": f"{R}/20261202-c14-c2-large43",
    "E": f"{R}/20261202-c14-e-large6-10-21plus",
}
C2_DATASET = f"{EVAL}/data/iterF91-108-large43.jsonl"
OCR91 = f"{EVAL}/results/iterF91/ocr/ocr-full-rejudge-20261130"
OCR17 = f"{EVAL}/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17"
DIFFS = f"{R}/20261201-noextra-think-matched-108/.reviewpi/diff"


def ids() -> dict[str, set[str]]:
    rows = [json.loads(l) for l in open(DATASET, encoding="utf-8") if l.strip()]
    out = defaultdict(set)
    for r in rows:
        i = r["instance_id"]
        t = open(f"{DIFFS}/{i}.diff", encoding="utf-8", errors="replace").read()
        n = len({m.group(2) for m in re.finditer(r"^diff --git a/(.*?) b/(.*)$", t, re.M) if m.group(2) != "/dev/null"})
        out["6-10" if n <= 10 else "21+"].add(i)
    return out


def rounds(d: str, want: set[str]) -> list[dict[str, dict]]:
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
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0, "n": n}


def ocr_rounds(want):
    rs = []
    for p in sorted(glob.glob(OCR91 + "/metrics_ocr_*_round_*.json")):
        rs.append({r["instance_id"]: r for r in json.load(open(p, encoding="utf-8")).get("eval_res") or [] if r.get("instance_id") in want})
    if os.path.exists(OCR17):
        extra = {r["instance_id"]: r for r in json.load(open(glob.glob(OCR17 + "/metrics_ocr_*.json")[0], encoding="utf-8")).get("eval_res") or [] if r.get("instance_id") in want}
        for r in rs:
            r.update(extra)
    return rs


def ocr_cost(want):
    tok = tools = dur = 0.0
    n = 0
    for i in want:
        p = f"{OCR91}/{i}.json" if os.path.exists(f"{OCR91}/{i}.json") else f"{OCR17}/{i}.json"
        if not os.path.exists(p):
            continue
        d = json.load(open(p, encoding="utf-8"))
        s = (d.get("review") or {}).get("summary") or {}
        if "total_tokens" not in s:
            continue
        n += 1
        tok += s["total_tokens"]
        tools += ((d.get("review") or {}).get("tool_calls") or {}).get("total") or 0
        dur += d.get("duration_seconds") or 0
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0, "n": n}


def main() -> None:
    buckets = ids()
    all_ids = set().union(*buckets.values())
    data = {}
    for name, d in ARMS.items():
        rs = rounds(d, all_ids)
        if rs:
            data[name] = rs
    ocr = ocr_rounds(all_ids)

    print(f"# E 扩桶（{len(all_ids)} 实例：6–10 18 + 21+ 4）\n")
    print("| bucket | arm | P | R | B | gen | covered | tok/实例 | tools/实例 | 时长/实例 |")
    print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for b in ("6-10", "21+"):
        bi = buckets[b]
        for name, rs in data.items():
            o = pooled(rs, bi)
            c = cost(ARMS[name], bi)
            if c["n"] == 0:
                continue
            print(f"| {b} | {name} | {100*o['P']:.1f}% | {100*o['R']:.1f}% | {100*o['B']:.1f}% | {o['gen']:.1f} | {o['cov']:.1f} | {c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |")
        o = pooled(ocr, bi)
        c = ocr_cost(bi)
        print(f"| {b} | OCR | {100*o['P']:.1f}% | {100*o['R']:.1f}% | {100*o['B']:.1f}% | {o['gen']:.1f} | {o['cov']:.1f} | {c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |")

    print("\n## 配对差 vs A′（逐实例均值，pp）\n")
    print("| arm | ΔP | ΔR | ΔB | 胜/负/平 |")
    print("|---|---:|---:|---:|---:|")
    base = per(data["A'"], all_ids)
    for name, rs in data.items():
        if name == "A'":
            continue
        cur = per(rs, all_ids)
        common = [i for i in cur if i in base]
        dp = sum(cur[i][0] - base[i][0] for i in common) / len(common)
        dr = sum(cur[i][1] - base[i][1] for i in common) / len(common)
        db = sum(cur[i][2] - base[i][2] for i in common) / len(common)
        w = sum(1 for i in common if cur[i][2] - base[i][2] > 0.005)
        l = sum(1 for i in common if cur[i][2] - base[i][2] < -0.005)
        print(f"| {name} vs A' | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")
    if "C" in data and "E" in data:
        c = per(data["C"], all_ids)
        e = per(data["E"], all_ids)
        common = [i for i in e if i in c]
        dp = sum(e[i][0] - c[i][0] for i in common) / len(common)
        dr = sum(e[i][1] - c[i][1] for i in common) / len(common)
        db = sum(e[i][2] - c[i][2] for i in common) / len(common)
        w = sum(1 for i in common if e[i][2] - c[i][2] > 0.005)
        l = sum(1 for i in common if e[i][2] - c[i][2] < -0.005)
        print(f"| E vs C | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")


if __name__ == "__main__":
    main()
