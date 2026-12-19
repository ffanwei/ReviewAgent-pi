"""21+ semantic-grouping arm (S) vs C / E / A-prime / OCR."""
from __future__ import annotations

import glob
import json
import re
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
DATASET = f"{EVAL}/data/iterF91-108-three-21plus.jsonl"
ARMS = {
    "A'": (f"{EVAL}/results/iterF91-108/reviewpi/20261202-c14-a-large43", "claude"),
    "C": (f"{EVAL}/results/iterF91-108/reviewpi/20261202-c14-c-large43", "claude"),
    "E": (f"{EVAL}/results/iterF91-108/reviewpi/20261202-c14-e-large6-10-21plus", "claude"),
    "S": (f"{EVAL}/results/iterF91-108/reviewpi/20261204-c14-s-semantic-21plus", "claude"),
    "S1": (f"{EVAL}/results/iterF91-108/reviewpi/20261204-c14-s1-semantic-21plus", "claude"),
    "OCR": (f"{EVAL}/results/iterF91/ocr/ocr-full-rejudge-20261130", "ocr"),
}


def ids() -> set[str]:
    return {json.loads(line)["instance_id"] for line in open(DATASET, encoding="utf-8") if line.strip()}


def rounds(directory: str, reviewer: str, want: set[str]) -> list[dict[str, dict]]:
    by: dict[int, dict[str, dict]] = defaultdict(dict)
    pattern = f"{directory}/metrics_{reviewer}_*_round_*.json"
    for path in glob.glob(pattern):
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


def main() -> None:
    want = ids()
    data = {}
    for name, (directory, reviewer) in ARMS.items():
        rs = rounds(directory, reviewer, want)
        data[name] = {"rs": rs, "dir": directory}

    print(f"# 21+ 语义分组（{len(want)} 实例）\n")
    print("| 臂 | P | R | B | gen | covered | 评测轮数 |")
    print("|---|---:|---:|---:|---:|---:|---:|")
    for name, d in data.items():
        if not d["rs"]:
            print(f"| {name} | — | — | — | — | — | 无评测 |")
            continue
        o = pooled(d["rs"], want)
        print(f"| {name} | {100*o['P']:.1f}% | {100*o['R']:.1f}% | **{100*o['B']:.1f}%** | "
              f"{o['gen']:.1f} | {o['cov']:.1f} | {len(d['rs'])} |")

    if "S" in data and data["S"]["rs"]:
        print("\n## S 与其它臂的配对差（逐实例均值，pp）\n")
        print("| 对比 | ΔP | ΔR | ΔB | 胜/负/平 |")
        print("|---|---:|---:|---:|---:|")
        s = per_inst(data["S"]["rs"], want)
        for name, d in data.items():
            if name == "S" or not d["rs"]:
                continue
            other = per_inst(d["rs"], want)
            common = [i for i in s if i in other]
            dp = sum(s[i][0] - other[i][0] for i in common) / len(common)
            dr = sum(s[i][1] - other[i][1] for i in common) / len(common)
            db = sum(s[i][2] - other[i][2] for i in common) / len(common)
            w = sum(1 for i in common if s[i][2] - other[i][2] > 0.005)
            l = sum(1 for i in common if s[i][2] - other[i][2] < -0.005)
            print(f"| S vs {name} | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")

    if "S" in data and data["S"]["rs"]:
        print("\nS 逐实例：")
        for i in sorted(want):
            row = next((r[i] for r in data["S"]["rs"] if i in r), None)
            if row:
                print(f"  {i}: P/R/B = {100*met(row)[0]/max(met(row)[1],1):.1f}/"
                      f"{100*met(row)[2]/max(met(row)[3],1):.1f}/"
                      f"{100*per_inst(data['S']['rs'], {i})[i][2]:.1f}")


if __name__ == "__main__":
    main()
