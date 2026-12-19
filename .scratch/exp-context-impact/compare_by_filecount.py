"""按变更文件数分桶：近几组实验 vs OCR 的 P/R/B 与成本。

臂：
  A'   : c14-a-large43 + c14-a-small65（108，六阶段单遍）
  C    : c14-c-large43 + c14-c-small65（108，4 文件/片 + lite）
  c2   : c14-c2-large43 + c14-c2-five14（5+ 文件；均衡装箱 + 行数门控）
  recall: c14-recall-small65（1–5 文件，promptMode=recall）
  OCR  : iterF91 91 + missing17

成本口径：每实例平均（input+cacheRead+output）tokens、工具调用数、时长。
P/R/B 为 3 轮判官池化；covered 为 3 轮平均覆盖的 GT 数（按实例求和）。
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
DIFFS = f"{R}/20261201-noextra-think-matched-108/.reviewpi/diff"
OCR91 = f"{EVAL}/results/iterF91/ocr/ocr-full-rejudge-20261130"
OCR17 = f"{EVAL}/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17"

ARMS = {
    "A'": [f"{R}/20261202-c14-a-large43", f"{R}/20261202-c14-a-small65"],
    "C": [f"{R}/20261202-c14-c-large43", f"{R}/20261202-c14-c-small65"],
    "c2": [f"{R}/20261202-c14-c2-large43", f"{R}/20261202-c14-c2-five14"],
    "recall": [f"{R}/20261202-c14-recall-small65"],
}
BUCKETS = [("1-4", 1, 4), ("5", 5, 5), ("6-10", 6, 10), ("11-20", 11, 20), ("21+", 21, 10**9)]


def bucket(n: int) -> str:
    for label, lo, hi in BUCKETS:
        if lo <= n <= hi:
            return label
    return "other"


def file_counts() -> dict[str, int]:
    out = {}
    for p in glob.glob(DIFFS + "/*.diff"):
        text = open(p, encoding="utf-8", errors="replace").read()
        out[os.path.basename(p)[:-5]] = len(
            {m.group(2) for m in re.finditer(r"^diff --git a/(.*?) b/(.*)$", text, re.M) if m.group(2) != "/dev/null"}
        )
    return out


def all_ids() -> set[str]:
    return {json.loads(l)["instance_id"] for l in open(f"{EVAL}/data/iterF91-108.jsonl", encoding="utf-8") if l.strip()}


def arm_rounds(dirs: list[str], ids: set[str]) -> list[dict[str, dict]]:
    by: dict[int, dict[str, dict]] = defaultdict(dict)
    for d in dirs:
        for p in glob.glob(d + "/metrics_claude_*_round_*.json"):
            rn = int(re.search(r"_round_(\d+)\.json$", p).group(1))
            for row in json.load(open(p, encoding="utf-8")).get("eval_res") or []:
                if row.get("instance_id") in ids:
                    by[rn][row["instance_id"]] = row
    return [by[k] for k in sorted(by)]


def row_metrics(row: dict) -> tuple[int, int, int, int]:
    comments = [c for c in (row.get("comments") or []) if c.get("note")]
    gen = len(row.get("generated_comments") or [])
    hits = sum(1 for g in row.get("generated_comments") or [] if g.get("hit_new_gt") is True)
    covered = sum(1 for c in comments if c.get("file_semantic_match") is True)
    return hits, gen, covered, len(comments)


def pooled(rounds: list[dict[str, dict]], ids: set[str]) -> dict:
    hits = gen = covered = expected = 0
    for r in rounds:
        for i in ids:
            row = r.get(i)
            if row:
                h, g, c, e = row_metrics(row)
                hits += h
                gen += g
                covered += c
                expected += e
    n = len(rounds) or 1
    P = hits / gen if gen else 0
    Rr = covered / expected if expected else 0
    B = 2 * P * Rr / (P + Rr) if P + Rr else 0
    return {"P": P, "R": Rr, "B": B, "gen": gen / n, "hits": hits / n, "covered": covered / n}


def our_cost(dirs: list[str], ids: set[str]) -> dict:
    tok = tools = dur = 0.0
    n = 0
    for i in ids:
        audit = None
        bridge = None
        for d in dirs:
            pats = [p for p in glob.glob(f"{d}/.reviewpi/tasks/{i}/audit/*.json") if f"{os.sep}shards{os.sep}" not in p]
            if pats:
                audit = json.load(open(sorted(pats)[-1], encoding="utf-8"))
            bp = f"{d}/{i}.json"
            if os.path.exists(bp):
                bridge = json.load(open(bp, encoding="utf-8"))
        if audit is None:
            continue
        n += 1
        u = audit.get("usage") or {}
        tok += (u.get("inputTokens") or 0) + (u.get("cacheReadTokens") or 0) + (u.get("outputTokens") or 0)
        tools += audit.get("toolCalls") or 0
        dur += (bridge or {}).get("duration_seconds") or (audit.get("durationMs") or 0) / 1000
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0, "n": n}


def ocr_data(ids: set[str]) -> list[dict[str, dict]]:
    rounds = []
    for p in sorted(glob.glob(OCR91 + "/metrics_ocr_*_round_*.json")):
        data = json.load(open(p, encoding="utf-8"))
        rounds.append({r["instance_id"]: r for r in data.get("eval_res") or [] if r.get("instance_id") in ids})
    if os.path.exists(OCR17):
        data = json.load(open(glob.glob(OCR17 + "/metrics_ocr_*.json")[0], encoding="utf-8"))
        extra = {r["instance_id"]: r for r in data.get("eval_res") or [] if r.get("instance_id") in ids}
        for r in rounds:
            r.update(extra)
    return rounds


def ocr_cost(ids: set[str]) -> dict:
    tok = tools = dur = 0.0
    n = 0
    for i in ids:
        path = f"{OCR91}/{i}.json" if os.path.exists(f"{OCR91}/{i}.json") else f"{OCR17}/{i}.json"
        if not os.path.exists(path):
            continue
        d = json.load(open(path, encoding="utf-8"))
        s = (d.get("review") or {}).get("summary") or {}
        if "total_tokens" not in s:
            continue
        n += 1
        tok += s.get("total_tokens") or 0
        tools += ((d.get("review") or {}).get("tool_calls") or {}).get("total") or 0
        dur += d.get("duration_seconds") or 0
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0, "n": n}


def fmt(x: float) -> str:
    return f"{100*x:.1f}%"


def main() -> None:
    ids = all_ids()
    fc = file_counts()
    buckets: dict[str, set[str]] = defaultdict(set)
    for i in ids:
        buckets[bucket(fc.get(i, 0))].add(i)

    data: dict[str, dict] = {}
    for name, dirs in ARMS.items():
        dirs = [d for d in dirs if os.path.isdir(d)]
        if not dirs:
            continue
        rounds = arm_rounds(dirs, ids)
        if not rounds:
            continue
        data[name] = {"rounds": rounds, "dirs": dirs}
    ocr_rounds = ocr_data(ids)

    print(f"# 按变更文件数：效果与成本（{len(ids)} 实例）\n")
    print("| bucket | arm | P | R | B | gen | covered | tok/实例 | tools/实例 | 时长/实例(s) |")
    print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for label, _, _ in BUCKETS:
        bi = buckets[label]
        if not bi:
            continue
        for name, d in data.items():
            o = pooled(d["rounds"], bi)
            c = our_cost(d["dirs"], bi)
            if c["n"] == 0:
                continue
            print(
                f"| {label} | {name} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | "
                f"{o['gen']:.1f} | {o['covered']:.1f} | {c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |"
            )
        oc = ocr_cost(bi)
        if oc["n"] == 0:
            continue
        o = pooled(ocr_rounds, bi)
        print(
            f"| {label} | OCR | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | "
            f"{o['gen']:.1f} | {o['covered']:.1f} | {oc['tok']/1000:.0f}k | {oc['tools']:.0f} | {oc['dur']:.0f} |"
        )

    print("\n## 各自可评测实例上的总量（partial 臂不可与 108 直接比）\n")
    print("| arm | n | P | R | B | gen | covered | tok/实例 | tools/实例 | 时长/实例(s) |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for name, d in data.items():
        covered_ids = {i for r in d["rounds"] for i in r}
        o = pooled(d["rounds"], covered_ids)
        c = our_cost(d["dirs"], covered_ids)
        print(
            f"| {name} | {len(covered_ids)} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['gen']:.0f} | {o['covered']:.1f} | "
            f"{c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |"
        )
    oc = ocr_cost(ids)
    o = pooled(ocr_rounds, ids)
    print(
        f"| OCR | {oc['n']} | {fmt(o['P'])} | {fmt(o['R'])} | {fmt(o['B'])} | {o['gen']:.0f} | {o['covered']:.1f} | "
        f"{oc['tok']/1000:.0f}k | {oc['tools']:.0f} | {oc['dur']:.0f} |"
    )


if __name__ == "__main__":
    main()
