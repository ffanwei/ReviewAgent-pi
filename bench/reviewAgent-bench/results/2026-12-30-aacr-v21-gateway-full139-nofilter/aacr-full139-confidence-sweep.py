#!/usr/bin/env python3
"""Offline confidence-filter sweep for AACR v2.1 full139 gateway nofilter 3 rounds (2026-12-31).

Uses the already-judged official metrics JSON files
(results/2026-12-30-aacr-v21-gateway-full139-nofilter/metrics-round-{1,2,3}-deepseek-v4-pro.json)
and per-PR review-pi results (with review_output[].confidence), recomputing
P/R/B without re-running the judge. Generated comments map 1:1 to review_output
by exact (note, path, line) — verified 830/835/843 matched, 0 unmatched.
"""
from __future__ import annotations

import collections
import glob
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
METRICS_DIR = BENCH / "results/2026-12-30-aacr-v21-gateway-full139-nofilter"
RESULTS_ROOT = BENCH / "work/aacr/results/v2_1/reviewpi"
ROUNDS = [1, 2, 3]
THRESHOLDS = [0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85]


def note_of(x: dict) -> str:
    return "\n".join(
        part for part in [(x.get("summary") or "").strip(), (x.get("failure_scenario") or "").strip()] if part
    ).strip()


def load_round(r: int):
    metrics_path = METRICS_DIR / f"metrics-round-{r}-deepseek-v4-pro.json"
    metrics = json.load(open(metrics_path, encoding="utf-8"))
    rd = RESULTS_ROOT / f"20261230-p-gateway-v41-full139-nofilter-r{r}"
    entries = []
    unmatched = 0
    for e in metrics["eval_res"]:
        iid = e["instance_id"]
        rp = rd / f"{iid}.json"
        if os.path.isfile(rp):
            d = json.load(open(rp, encoding="utf-8"))
            ro = d.get("review_output") or []
        else:
            ro = []
        pool = collections.defaultdict(list)
        for x in ro:
            key = (note_of(x), x.get("file"), x.get("line"))
            pool[key].append(x)
        gens = []
        for g in e.get("generated_comments") or []:
            key = (g.get("note"), g.get("path"), g.get("from_line"))
            if pool.get(key):
                x = pool[key].pop(0)
                conf = x.get("confidence")
            else:
                conf = None
                unmatched += 1
            gens.append({
                "note": g.get("note"),
                "path": g.get("path"),
                "line": g.get("from_line"),
                "hit_new_gt": g.get("hit_new_gt") is True,
                "matched_gt_indices": g.get("matched_gt_indices") or [],
                "confidence": conf,
            })
        entries.append({
            "instance_id": iid,
            "expected_gt": len(e.get("comments") or []),
            "gens": gens,
        })
    return entries, unmatched


def quality(entries, thr: float | None = None):
    findings = hits = expected = 0
    covered = set()
    for e in entries:
        expected += e["expected_gt"]
        for g in e["gens"]:
            if thr is not None and (g["confidence"] or 0) < thr:
                continue
            findings += 1
            if g["hit_new_gt"]:
                hits += 1
            for idx in g["matched_gt_indices"]:
                covered.add((e["instance_id"], int(idx)))
    p = hits / findings * 100.0 if findings else 0.0
    r = len(covered) / expected * 100.0 if expected else 0.0
    b = 2 * p * r / (p + r) if (p + r) else 0.0
    return {
        "findings": findings,
        "hits": hits,
        "covered_gt": len(covered),
        "expected_gt": expected,
        "P": round(p, 1),
        "R": round(r, 1),
        "B": round(b, 1),
    }


def main():
    data = {}
    unmatched = {}
    for r in ROUNDS:
        entries, un = load_round(r)
        data[r] = entries
        unmatched[str(r)] = un
        base = quality(entries)
        print(f"r{r} unmatched={un} baseline={base}")

    rows = []
    filters = [("不过滤（现状）", None)] + [(f"conf>={t:.2f}", t) for t in THRESHOLDS]
    for name, thr in filters:
        per_round = {str(r): quality(data[r], thr) for r in ROUNDS}
        mean = {
            k: round(sum(per_round[str(r)][k] for r in ROUNDS) / len(ROUNDS), 1)
            for k in ("findings", "hits", "covered_gt", "expected_gt", "P", "R", "B")
        }
        rows.append({"name": name, "threshold": thr, "per_round": per_round, "mean": mean})
        print(
            f"| {name} | {mean['P']:.1f} | {mean['R']:.1f} | {mean['B']:.1f} | "
            + " | ".join(f"{per_round[str(r)]['P']:.1f}/{per_round[str(r)]['R']:.1f}/{per_round[str(r)]['B']:.1f}" for r in ROUNDS)
            + f" | {mean['hits']:.1f} | {mean['covered_gt']:.1f} | {mean['findings']:.1f} |"
        )

    base = rows[0]["mean"]
    lines = []
    lines.append("# AACR v2.1 full139 网关 v4.1-flash 三轮 · 不同置信度过滤离线计算（2026-12-31）\n\n")
    lines.append("> 数据：AACR v2.1 默认评测集（可运行 139 PR / 805 GT），`2026-12-30-aacr-v21-gateway-full139-nofilter` 三轮官方 judge 结果（`deepseek-v4-pro` 单轮，生成 `tencent/deepseek-v4.1-flash`，`confidence.min=0`、`testFiles.skip=true`），**不重跑 judge**。\n")
    lines.append("> 口径：官方 `generated_comments` 与 review-pi `review_output` 按 `(note, path, line)` 精确 1:1 映射（r1/r2/r3 分别 830/835/843 条全部匹配，0 未匹配），confidence 来自 `review_output[].confidence`；P/R/B 与 `report_util.quality_from_metrics` 同口径（P=hits/findings，R=covered_gt/expected_gt，B=2PR/(P+R)）。\n\n")
    lines.append("## 置信度阈值扫描（三轮均值）\n\n")
    lines.append("| 过滤条件 | P | R | B | r1 P/R/B | r2 P/R/B | r3 P/R/B | hits | covered GT | findings |\n|---|---:|---:|---:|---|---|---:|---:|---:|\n")
    for row in rows:
        m = row["mean"]
        pr = row["per_round"]
        lines.append(
            f"| {row['name']} | {m['P']:.1f} | {m['R']:.1f} | {m['B']:.1f} | "
            + " | ".join(f"{pr[str(r)]['P']:.1f}/{pr[str(r)]['R']:.1f}/{pr[str(r)]['B']:.1f}" for r in ROUNDS)
            + f" | {m['hits']:.1f} | {m['covered_gt']:.1f} | {m['findings']:.1f} |\n"
        )
    lines.append("\n## 与不过滤的差值（三轮均值，pp）\n\n")
    lines.append("| 过滤条件 | ΔP | ΔR | ΔB | Δhits | Δcovered GT | Δfindings |\n|---|---:|---:|---:|---:|---:|---:|\n")
    for row in rows[1:]:
        m = row["mean"]
        lines.append(
            f"| {row['name']} | {m['P'] - base['P']:+.1f} | {m['R'] - base['R']:+.1f} | {m['B'] - base['B']:+.1f} | "
            f"{m['hits'] - base['hits']:+.1f} | {m['covered_gt'] - base['covered_gt']:+.1f} | {m['findings'] - base['findings']:+.1f} |\n"
        )
    lines.append("\n## 结论\n\n")
    best = max(rows[1:], key=lambda x: x["mean"]["B"])
    lines.append(f"- 三轮均值下 B 最高的阈值为 **{best['name']}**（B {best['mean']['B']:.1f}，对不过滤 {best['mean']['B'] - base['B']:+.1f}pp；P {best['mean']['P']:.1f} / R {best['mean']['R']:.1f}，findings {best['mean']['findings']:.1f}）。\n")
    lines.append(f"- 不过滤基线：P/R/B {base['P']:.1f}/{base['R']:.1f}/{base['B']:.1f}（三轮 B 极差 {max(rows[0]['per_round'][str(r)]['B'] for r in ROUNDS) - min(rows[0]['per_round'][str(r)]['B'] for r in ROUNDS):.1f}pp）。\n")
    lines.append("- 离线置信度过滤只重算 judge 已给出的命中/覆盖，不重跑 judge，也不等同于真实按 `confidence.min` 过滤后重跑。\n")
    (Path(__file__).parent / "20261231-aacr-full139-noskip-confidence-sweep.md").write_text("".join(lines), encoding="utf-8")
    out = {"rounds": ROUNDS, "thresholds": THRESHOLDS, "unmatched": unmatched, "rows": rows}
    (Path(__file__).parent / "20261231-aacr-full139-noskip-confidence-sweep.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print("wrote", Path(__file__).parent / "20261231-aacr-full139-noskip-confidence-sweep.md")


if __name__ == "__main__":
    main()
