"""三段式（1–10 diffOnly / 11–20 E / 21+ C）r1 vs 四段式 vs OCR。

按实例取各判官轮平均，再池化：P=Σhits/Σgen、R=Σcovered/Σexpected。
"""
from __future__ import annotations

import glob
import json
import os
import re
import subprocess
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
R = f"{EVAL}/results/iterF91-108/reviewpi"
DATASET = f"{EVAL}/data/iterF91-108.jsonl"
O91 = f"{EVAL}/results/iterF91/ocr/ocr-full-rejudge-20261130"
O17 = f"{EVAL}/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17"

CURRENT = {
    "1": [f"{R}/20261202-c14-a-small65"],
    "2-10": [f"{R}/20261201-diffonly-108"],
    "11-20": [f"{R}/20261202-c14-e-large11-20"],
    "21+": [f"{R}/20261202-c14-c-large43"],
}
THREE = {
    "1-10": [f"{R}/20261202-three-r1-small10"],
    "11-20": [f"{R}/20261202-three-r1-mid"],
    "21+": [f"{R}/20261202-three-r1-large"],
}
OCR = [O91, O17]


def file_counts() -> dict[str, int]:
    out = {}
    for line in open(DATASET, encoding="utf-8"):
        if not line.strip():
            continue
        inst = json.loads(line)
        repo = f"{EVAL}/repo/{inst['repo'].replace('/', '__')}"
        base = subprocess.run(
            ["git", "-c", "core.longpaths=true", "merge-base", inst["base_commit"], inst["head_commit"]],
            cwd=repo, capture_output=True, text=True, encoding="utf-8", errors="replace",
        ).stdout.strip()
        names = subprocess.run(
            ["git", "-c", "core.longpaths=true", "diff", "--name-only", base, inst["head_commit"]],
            cwd=repo, capture_output=True, text=True, encoding="utf-8", errors="replace",
        ).stdout.splitlines()
        out[inst["instance_id"]] = len([x for x in names if x])
    return out


def met(row: dict) -> tuple[int, int, int, int]:
    cs = [c for c in (row.get("comments") or []) if c.get("note")]
    gs = row.get("generated_comments") or []
    return (
        sum(1 for g in gs if g.get("hit_new_gt") is True),
        len(gs),
        sum(1 for c in cs if c.get("file_semantic_match") is True),
        len(cs),
    )


def load(dirs: list[str], want: set[str]) -> dict[str, tuple[float, float, float, float]]:
    by: dict[str, list[tuple[int, int, int, int]]] = defaultdict(list)
    for d in dirs:
        rounds = sorted(glob.glob(d + "/metrics_*round_*.json"))
        if rounds:
            files = rounds
        else:
            rejudged = sorted(glob.glob(d + "/metrics_*_rejudged.json"))
            if rejudged:
                files = rejudged
            else:
                files = [
                    p for p in sorted(glob.glob(d + "/metrics_*.json"))
                    if "average" not in os.path.basename(p)
                ]
        for p in files:
            data = json.load(open(p, encoding="utf-8"))
            for row in data.get("eval_res") or []:
                if row.get("instance_id") in want:
                    by[row["instance_id"]].append(met(row))
    out = {}
    for i, vs in by.items():
        n = len(vs)
        out[i] = tuple(sum(v[k] for v in vs) / n for k in range(4))
    return out


def pool(stats: dict[str, tuple[float, float, float, float]], ids: list[str]) -> dict[str, float]:
    a = [0.0, 0.0, 0.0, 0.0]
    for i in ids:
        if i in stats:
            for k in range(4):
                a[k] += stats[i][k]
    P = a[0] / a[1] if a[1] else 0
    Rr = a[2] / a[3] if a[3] else 0
    return {
        "P": P,
        "R": Rr,
        "B": 2 * P * Rr / (P + Rr) if P + Rr else 0,
        "gen": a[1],
        "hit": a[0],
        "cov": a[2],
        "exp": a[3],
    }


def cost(dirs: list[str], want: set[str]) -> dict[str, float]:
    tok = tools = dur = 0.0
    n = 0
    for d in dirs:
        for i in want:
            ap = [
                p for p in glob.glob(f"{d}/.reviewpi/tasks/{i}/audit/*.json")
                if "/shards/" not in p.replace(os.sep, "/")
            ]
            if not ap:
                continue
            a = json.load(open(ap[0], encoding="utf-8"))
            tok += sum((a.get("usage") or {}).values())
            tools += a.get("toolCalls") or 0
            n += 1
            p = f"{d}/{i}.json"
            if os.path.exists(p):
                dur += json.load(open(p, encoding="utf-8")).get("duration_seconds") or 0
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0}


def main() -> None:
    counts = file_counts()
    ids = list(counts)
    buckets = {
        "1": [i for i in ids if counts[i] == 1],
        "2-10": [i for i in ids if 2 <= counts[i] <= 10],
        "11-20": [i for i in ids if 11 <= counts[i] <= 20],
        "21+": [i for i in ids if counts[i] >= 21],
        "1-10": [i for i in ids if counts[i] <= 10],
    }
    ocr = load(OCR, set(ids))

    cur = {name: pool(load(d, set(buckets[name])), buckets[name]) for name, d in CURRENT.items()}
    tri = {name: pool(load(d, set(buckets[name])), buckets[name]) for name, d in THREE.items()}

    def merge(parts: list[dict[str, float]]) -> dict[str, float]:
        hit = sum(p["hit"] for p in parts)
        gen = sum(p["gen"] for p in parts)
        cov = sum(p["cov"] for p in parts)
        exp = sum(p["exp"] for p in parts)
        P = hit / gen if gen else 0
        Rr = cov / exp if exp else 0
        return {
            "P": P, "R": Rr, "B": 2 * P * Rr / (P + Rr) if P + Rr else 0,
            "gen": gen, "hit": hit, "cov": cov, "exp": exp,
        }

    cur_1_10 = merge([cur["1"], cur["2-10"]])
    tri_1_10 = tri["1-10"]
    ocr_1_10 = pool(ocr, buckets["1-10"])
    rows = [
        ("1", cur["1"], None, pool(ocr, buckets["1"])),
        ("2-10", cur["2-10"], None, pool(ocr, buckets["2-10"])),
        ("1-10", cur_1_10, tri_1_10, ocr_1_10),
        ("11-20", cur["11-20"], tri["11-20"], pool(ocr, buckets["11-20"])),
        ("21+", cur["21+"], tri["21+"], pool(ocr, buckets["21+"])),
    ]
    print("# 三段式 r1 vs 四段式 vs OCR（108 实例 / 676 GT）\n")
    print("| 桶 | 当前 P/R/B | 三段 r1 P/R/B | OCR P/R/B |")
    print("|---|---|---|---|")
    for name, c, t, o in rows:
        ttxt = "—" if t is None else f"{100*t['P']:.1f}/{100*t['R']:.1f}/{100*t['B']:.1f}"
        print(
            f"| {name} | {100*c['P']:.1f}/{100*c['R']:.1f}/{100*c['B']:.1f} | {ttxt} | "
            f"{100*o['P']:.1f}/{100*o['R']:.1f}/{100*o['B']:.1f} |"
        )
    cur_total = merge([cur["1"], cur["2-10"], cur["11-20"], cur["21+"]])
    tri_total = merge([tri["1-10"], tri["11-20"], tri["21+"]])
    ocr_total = pool(ocr, ids)
    print(
        f"| **108 总** | **{100*cur_total['P']:.1f}/{100*cur_total['R']:.1f}/{100*cur_total['B']:.1f}** | "
        f"**{100*tri_total['P']:.1f}/{100*tri_total['R']:.1f}/{100*tri_total['B']:.1f}** | "
        f"**{100*ocr_total['P']:.1f}/{100*ocr_total['R']:.1f}/{100*ocr_total['B']:.1f}** |"
    )

    print("\n## 成本（每实例平均）\n")
    print("| 桶 | 当前 token | 三段 r1 token | 当前 tools | 三段 tools |")
    print("|---|---:|---:|---:|---:|")
    cost_rows = [
        ("1", CURRENT["1"], THREE["1-10"]),
        ("2-10", CURRENT["2-10"], THREE["1-10"]),
        ("1-10", CURRENT["1"] + CURRENT["2-10"], THREE["1-10"]),
        ("11-20", CURRENT["11-20"], THREE["11-20"]),
        ("21+", CURRENT["21+"], THREE["21+"]),
    ]
    for name, cdirs, tdir in cost_rows:
        ids_b = buckets["1-10"] if name == "1-10" else buckets[name]
        cc = cost(cdirs, set(ids_b))
        tc = cost(tdir, set(ids_b))
        print(f"| {name} | {cc['tok']/1000:.0f}k | {tc['tok']/1000:.0f}k | {cc['tools']:.0f} | {tc['tools']:.0f} |")


if __name__ == "__main__":
    main()
