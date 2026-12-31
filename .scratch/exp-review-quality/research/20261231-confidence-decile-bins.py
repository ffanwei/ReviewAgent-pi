#!/usr/bin/env python3
"""Confidence decile-bin analysis for AACR full139 (3 rounds) and CRB noskip (3 rounds).

Divides [0, 1] into 10 bins and, for each bin, keeps only findings whose
confidence falls in that bin, then recomputes:
- AACR: P / R / B (B = harmonic mean of P and R)
- CRB: P / R / F1 (core profile, official profiles; F2 also stored)

Offline only: reuses official judge outputs, no judge rerun.
Outputs mean over 3 rounds plus per-round detail; also includes a cumulative
threshold table (>= bin lower bound) for reference.
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RES = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / ".scratch/exp-review-quality/research"))

def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

aacr = load_mod("aacr_sweep", RES / "20261231-aacr-full139-noskip-confidence-sweep.py")
crb = load_mod("crb_sweep", RES / "20261231-crb-noskip-confidence-sweep.py")

ROUNDS = [1, 2, 3]
BINS = [(round(i / 10, 1), round((i + 1) / 10, 1)) for i in range(10)]


def bin_label(lo, hi, last=False):
    return f"[{lo:.1f}, {hi:.1f}{']' if last else ')'}"


def in_bin(v, lo, hi, last=False):
    v = 0.0 if v is None else float(v)
    if last:
        return lo <= v <= hi
    return lo <= v < hi


def main():
    # AACR
    aacr_data = {}
    for r in ROUNDS:
        entries, un = aacr.load_round(r)
        assert un == 0, (r, un)
        aacr_data[r] = entries

    def aacr_quality(entries, lo, hi, last):
        # filter generated comments by confidence in [lo,hi)
        class Wrapper:
            pass
        # emulate engine.quality by pre-filtering gens
        w = []
        for e in entries:
            w.append({
                "instance_id": e["instance_id"],
                "expected_gt": e["expected_gt"],
                "gens": [g for g in e["gens"] if in_bin(g["confidence"], lo, hi, last)],
            })
        return aacr.quality(w, None)

    aacr_rows = []
    # total row
    aacr_total_rounds = {str(r): aacr.quality(aacr_data[r], None) for r in ROUNDS}
    def avg_rounds(d, keys):
        return {k: round(sum(d[str(r)][k] for r in ROUNDS) / len(ROUNDS), 1) for k in keys}

    aacr_rows.append({
        "bin": "总计（不过滤）", "lo": None, "hi": None,
        "per_round": {str(r): aacr_total_rounds[str(r)] for r in ROUNDS},
        "mean": avg_rounds(aacr_total_rounds, ("findings", "hits", "covered_gt", "expected_gt", "P", "R", "B")),
    })
    for i, (lo, hi) in enumerate(BINS):
        last = i == 9
        per = {str(r): aacr_quality(aacr_data[r], lo, hi, last) for r in ROUNDS}
        aacr_rows.append({
            "bin": bin_label(lo, hi, last), "lo": lo, "hi": hi,
            "per_round": per,
            "mean": avg_rounds(per, ("findings", "hits", "covered_gt", "expected_gt", "P", "R", "B")),
        })
    # cumulative AACR thresholds
    aacr_cum = []
    for th in [round(i / 10, 1) for i in range(11)]:
        per = {str(r): aacr.quality(aacr_data[r], th) for r in ROUNDS}
        aacr_cum.append({
            "threshold": th, "bin": f"conf>={th:.1f}", "per_round": per,
            "mean": avg_rounds(per, ("findings", "hits", "covered_gt", "expected_gt", "P", "R", "B")),
        })

    # CRB
    crb_data = {}
    for r in ROUNDS:
        records, st = crb.load_round(r)
        crb_data[r] = records

    def crb_quality(records, lo, hi, last, profile):
        # exclusive-bin scoring: only candidates mapped to a finding whose confidence is in the bin
        tp = fp = fn = 0
        for url, r in records.items():
            e = r["eval"]
            if e.get("skipped"):
                continue
            kept = {
                i for i in range(len(r["cands"]))
                if r["mapping"][i] is not None
                and in_bin(r["findings"][r["mapping"][i]].get("confidence"), lo, hi, last)
            }
            groups_kept = {r["gid"][i] for i in kept}
            for t in e.get("true_positives", []):
                idxs = r["text_idx"].get(t.get("matched_candidate"), [])
                alive = any(r["gid"][i] in groups_kept for i in idxs)
                cat = t.get("category") or ""
                if cat in crb.PROFILES[profile]:
                    if alive:
                        tp += 1
                    else:
                        fn += 1
            for f in e.get("false_negatives", []):
                if (f.get("category") or "") in crb.PROFILES[profile]:
                    fn += 1
            fp_texts = {x["candidate"] for x in e.get("false_positives", [])}
            for t in fp_texts:
                if any(i in kept for i in r["text_idx"].get(t, [])):
                    fp += 1
        p = tp / (tp + fp) if tp + fp else 0
        rr = tp / (tp + fn) if tp + fn else 0
        f1 = 2 * p * rr / (p + rr) if p + rr else 0
        f2 = 5 * p * rr / (4 * p + rr) if 4 * p + rr else 0
        return {
            "TP": tp, "FP": fp, "FN": fn,
            "P": round(p * 100, 1), "R": round(rr * 100, 1),
            "F1": round(f1 * 100, 1), "F2": round(f2 * 100, 1),
        }

    def crb_findings_count(records, lo, hi, last):
        # direct count on findings (results files) is cleaner; use records findings
        return sum(
            1 for r in records.values() for f in r["findings"]
            if in_bin(f.get("confidence"), lo, hi, last)
        )

    def crb_findings_total(records):
        return sum(1 for r in records.values() for f in r["findings"])

    PROFILES = ("strict", "core", "all")
    crb_rows = []
    # baseline total
    base_per = {
        str(r): {p: crb.score(crb_data[r], lambda x, *_: True, p) for p in PROFILES}
        for r in ROUNDS
    }
    crb_rows.append({
        "bin": "总计（不过滤）", "lo": None, "hi": None,
        "per_round": base_per,
        "mean": {p: {k: round(sum(base_per[str(r)][p][k] for r in ROUNDS) / 3, 1) for k in ("P", "R", "F1", "F2")} for p in PROFILES},
        "mean_findings": round(sum(crb_findings_total(crb_data[r]) for r in ROUNDS) / 3, 1),
    })
    for i, (lo, hi) in enumerate(BINS):
        last = i == 9
        per = {}
        per_f = {}
        for r in ROUNDS:
            per[str(r)] = {p: crb_quality(crb_data[r], lo, hi, last, p) for p in PROFILES}
            per_f[str(r)] = crb_findings_count(crb_data[r], lo, hi, last)
        crb_rows.append({
            "bin": bin_label(lo, hi, last), "lo": lo, "hi": hi,
            "per_round": per,
            "per_round_findings": per_f,
            "mean": {p: {k: round(sum(per[str(r)][p][k] for r in ROUNDS) / 3, 1) for k in ("P", "R", "F1", "F2")} for p in PROFILES},
            "mean_findings": round(sum(per_f.values()) / 3, 1),
        })
    crb_cum = []
    for th in [round(i / 10, 1) for i in range(11)]:
        per = {str(r): {p: crb.score(crb_data[r], (lambda t: lambda x, *_: (x.get("confidence") or 0) >= t)(th), p) for p in PROFILES} for r in ROUNDS}
        per_f = {str(r): sum(1 for rec in crb_data[r].values() for f in rec["findings"] if (f.get("confidence") or 0) >= th) for r in ROUNDS}
        crb_cum.append({
            "threshold": th, "bin": f"conf>={th:.1f}", "per_round": per, "per_round_findings": per_f,
            "mean": {p: {k: round(sum(per[str(r)][p][k] for r in ROUNDS) / 3, 1) for k in ("P", "R", "F1", "F2")} for p in PROFILES},
            "mean_findings": round(sum(per_f.values()) / 3, 1),
        })

    # Markdown
    L = []
    L.append("# AACR / CRB 置信度 0–1 十分位区间离线过滤（2026-12-31）\n\n")
    L.append("> 口径：每个区间只保留 `confidence ∈ [lo, hi)` 的意见（最后一档 `[0.9,1.0]` 含 1.0），不重跑 judge；三轮均值。\n")
    L.append("> AACR：full139 网关 v4.1-flash 三轮，generated_comments 与 review_output 精确 1:1 映射，B=2PR/(P+R)。\n")
    L.append("> CRB：noskip 三轮，candidate→finding 近似映射（未映射低相似 candidate 仅计入“总计”，不入各区间）；F1=2PR/(P+R)。\n\n")

    L.append("## AACR full139（三轮均值）\n\n")
    L.append("| 区间 | P | R | B | r1 P/R/B | r2 P/R/B | r3 P/R/B | findings | hits | covered GT |\n|---|---:|---:|---:|---|---|---:|---:|---:|\n")
    for row in aacr_rows:
        m = row["mean"]; pr = row["per_round"]
        L.append(
            f"| {row['bin']} | {m['P']:.1f} | {m['R']:.1f} | {m['B']:.1f} | "
            + " | ".join(f"{pr[str(r)]['P']:.1f}/{pr[str(r)]['R']:.1f}/{pr[str(r)]['B']:.1f}" for r in ROUNDS)
            + f" | {m['findings']:.1f} | {m['hits']:.1f} | {m['covered_gt']:.1f} |\n"
        )

    L.append("\n## CRB noskip（三轮均值，core profile）\n\n")
    L.append("| 区间 | P | R | F1 | F2 | r1 P/R/F1 | r2 P/R/F1 | r3 P/R/F1 | findings |\n|---|---:|---:|---:|---:|---|---|---|---:|\n")
    for row in crb_rows:
        m = row["mean"]["core"]; pr = row["per_round"]; mf = row["mean_findings"]
        L.append(
            f"| {row['bin']} | {m['P']:.1f} | {m['R']:.1f} | {m['F1']:.1f} | {m['F2']:.1f} | "
            + " | ".join(f"{pr[str(r)]['core']['P']:.1f}/{pr[str(r)]['core']['R']:.1f}/{pr[str(r)]['core']['F1']:.1f}" for r in ROUNDS)
            + f" | {mf:.1f} |\n"
        )

    L.append("\n## CRB noskip（三轮均值，strict / all profile F1）\n\n")
    L.append("| 区间 | strict P/R/F1 | all P/R/F1 |\n|---|---|---|\n")
    for row in crb_rows:
        L.append(
            f"| {row['bin']} | {row['mean']['strict']['P']:.1f}/{row['mean']['strict']['R']:.1f}/{row['mean']['strict']['F1']:.1f} | "
            f"{row['mean']['all']['P']:.1f}/{row['mean']['all']['R']:.1f}/{row['mean']['all']['F1']:.1f} |\n"
        )

    L.append("\n## 累积阈值参考（conf >= 下界，三轮均值）\n\n")
    L.append("| 阈值 | AACR P/R/B | CRB core P/R/F1/F2 | AACR findings | CRB findings |\n|---|---|---|---:|---:|\n")
    for a, c in zip(aacr_cum, crb_cum):
        L.append(
            f"| {a['bin']} | {a['mean']['P']:.1f}/{a['mean']['R']:.1f}/{a['mean']['B']:.1f} | "
            f"{c['mean']['core']['P']:.1f}/{c['mean']['core']['R']:.1f}/{c['mean']['core']['F1']:.1f}/{c['mean']['core']['F2']:.1f} | "
            f"{a['mean']['findings']:.1f} | {c['mean_findings']:.1f} |\n"
        )

    (RES / "20261231-confidence-decile-bins.md").write_text("".join(L), encoding="utf-8")
    out = {
        "bins": BINS,
        "aacr": {"rows": aacr_rows, "cumulative": aacr_cum},
        "crb": {"rows": crb_rows, "cumulative": crb_cum},
    }
    (RES / "20261231-confidence-decile-bins.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    print("AACR:")
    for row in aacr_rows:
        m=row["mean"]
        print(f"| {row['bin']} | {m['P']:.1f} | {m['R']:.1f} | {m['B']:.1f} | findings {m['findings']:.1f} hits {m['hits']:.1f} cov {m['covered_gt']:.1f} |")
    print("CRB core:")
    for row in crb_rows:
        m=row["mean"]["core"]
        print(f"| {row['bin']} | {m['P']:.1f} | {m['R']:.1f} | {m['F1']:.1f} | F2 {m['F2']:.1f} | findings {row['mean_findings']:.1f} |")
    print("wrote", RES / "20261231-confidence-decile-bins.md")


if __name__ == "__main__":
    main()
