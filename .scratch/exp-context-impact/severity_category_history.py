"""Accumulate severity x category P/R/B over all reviewpi arms with judge metrics.

Scans evaluation/results/**/metrics_*_round_*.json, picks the latest file per
round number per arm, deduplicates arms with identical finding sets, joins
generated comments to review_output metadata by (file,line), and pools across
all selected arms.

R is the cell's unique matched GT count / total expected GT across the pooled
instances; cells can overlap. B = harmonic mean of cell P and cell R.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path("D:/Project/bench/aacr-bench/evaluation/results")
SEVS = ["P0", "P1", "P2", "P3"]
CATS = ["可靠性", "可维护", "可测试性", "安全", "性能", "可读性", "可移植"]
ALIASES = {
    "MAINTAINABILITY": "可维护", "MAINTENANCE": "可维护", "DESIGN": "可维护",
    "COMPLEXITY": "可维护", "DUPLICATION": "可维护", "API": "可维护",
    "SECURITY": "安全", "SECRETS": "安全", "PRIVACY": "安全", "INJECTION": "安全",
    "VULNERABILITY": "安全", "XSS": "安全", "SSRF": "安全", "INPUT_VALIDATION": "安全",
    "CORRECTNESS": "可靠性", "BUG": "可靠性", "RELIABILITY": "可靠性", "LOGIC": "可靠性",
    "ERROR_HANDLING": "可靠性", "RESOURCE": "可靠性", "RESOURCE_MANAGEMENT": "可靠性",
    "CONCURRENCY": "可靠性", "RACE_CONDITION": "可靠性", "NULL_SAFETY": "可靠性",
    "NPE": "可靠性", "MEMORY": "可靠性",
    "PERFORMANCE": "性能", "PERF": "性能", "EFFICIENCY": "性能",
    "TESTABILITY": "可测试性", "TEST": "可测试性", "TESTING": "可测试性",
    "PORTABILITY": "可移植", "PORTABLE": "可移植", "COMPATIBILITY": "可移植",
    "READABILITY": "可读性", "STYLE": "可读性", "NAMING": "可读性", "CLARITY": "可读性",
}


def canon_cat(raw: str) -> str:
    if raw in CATS:
        return raw
    token = raw.strip().upper().replace(" ", "_").replace("-", "_")
    return ALIASES.get(token, "")


def load_findings(arm_dir: Path, iid: str):
    p = arm_dir / f"{iid}.json"
    if not p.exists():
        return []
    try:
        return json.loads(p.read_text(encoding="utf-8")).get("review_output") or []
    except Exception:
        return []


def join(gen, fs):
    q = defaultdict(list)
    for f in fs:
        q[(f.get("file"), int(f.get("line") or 0))].append(f)
    out = []
    for c in gen:
        key = (c.get("path"), int(c.get("from_line") or 0))
        out.append((c, q[key].pop(0) if q.get(key) else None))
    return out


def main() -> None:
    arm_files: dict[Path, dict[int, Path]] = defaultdict(dict)
    for p in ROOT.rglob("metrics_*_round_*.json"):
        if "ocr" in p.parts or "reviewpi" not in p.parts:
            continue
        m = re.search(r"_round_(\d+)\.json$", p.name)
        if not m:
            continue
        r = int(m.group(1))
        old = arm_files[p.parent].get(r)
        if old is None or p.stat().st_mtime > old.stat().st_mtime:
            arm_files[p.parent][r] = p

    gen = defaultdict(int)
    hit = defaultdict(int)
    gt_sum = defaultdict(int)
    expected_total = 0.0
    rounds_total = 0
    selected_arms = 0
    skipped_duplicate_arms = 0
    seen_arm_sigs = set()
    meta_missing = 0
    noncanonical = 0
    mock_arms = 0

    for arm_dir, round_map in sorted(arm_files.items()):
        rounds = [round_map[k] for k in sorted(round_map)][:3]
        if not rounds:
            continue
        # arm-level finding signature for dedupe
        findings_cache = {}
        sig_parts = []
        instance_ids = set()
        for p in rounds:
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                data = {}
            for row in data.get("eval_res", []):
                instance_ids.add(row.get("instance_id"))
        for iid in sorted(x for x in instance_ids if isinstance(x, str)):
            fs = load_findings(arm_dir, iid)
            findings_cache[iid] = fs
            sig_parts.append(iid + ":" + json.dumps(fs, ensure_ascii=False, sort_keys=True))
        arm_sig = hashlib.sha1("\n".join(sig_parts).encode("utf-8")).hexdigest()
        if arm_sig in seen_arm_sigs:
            skipped_duplicate_arms += 1
            continue
        seen_arm_sigs.add(arm_sig)

        # skip mock judge
        first = json.loads(rounds[0].read_text(encoding="utf-8"))
        if first.get("ex_info", {}).get("judge_mock") is True:
            mock_arms += 1
            continue
        selected_arms += 1

        for p in rounds:
            data = json.loads(p.read_text(encoding="utf-8"))
            for row in data.get("eval_res", []):
                iid = row.get("instance_id")
                if not isinstance(iid, str):
                    continue
                expected = len(row.get("comments") or [])
                expected_total += expected
                joined = join(row.get("generated_comments") or [], findings_cache.get(iid, []))
                cells = defaultdict(set)
                for c, m in joined:
                    if not isinstance(m, dict):
                        meta_missing += 1
                        continue
                    s = m.get("severity")
                    raw_cat = m.get("category")
                    if s not in SEVS or not isinstance(raw_cat, str):
                        continue
                    cat = canon_cat(raw_cat.strip())
                    if cat == "":
                        noncanonical += 1
                        continue
                    gen[(s, cat)] += 1
                    if c.get("hit_new_gt"):
                        hit[(s, cat)] += 1
                    cells[(s, cat)].update(c.get("matched_gt_indices") or [])
                for k, v in cells.items():
                    gt_sum[k] += len(v)
            rounds_total += 1

    # rounds_total is per arm-round, so per-arm average requires dividing each
    # arm by its round count. We instead stored sums across rounds; normalize by
    # the total number of rounds to get per-round average. This is exact for
    # pooled P and R because every round contributes the same instances.
    n = max(1, rounds_total)
    overall_expected = expected_total / n
    result = {
        "selected_arms": selected_arms,
        "skipped_duplicate_arms": skipped_duplicate_arms,
        "mock_arms": mock_arms,
        "rounds": rounds_total,
        "expected_gt_per_round": round(overall_expected, 2),
        "meta_missing": meta_missing,
        "noncanonical": noncanonical,
        "cells": {},
    }
    for s in SEVS:
        for cat in CATS:
            g = gen[(s, cat)] / n
            h = hit[(s, cat)] / n
            gtm = gt_sum[(s, cat)] / n
            if g <= 0:
                continue
            p = h / g
            r = gtm / overall_expected if overall_expected else 0.0
            b = 2 * p * r / (p + r) if p + r else 0.0
            result["cells"][f"{s}|{cat}"] = {
                "gen": round(g, 2), "hit": round(h, 2), "P": round(p, 4),
                "R": round(r, 4), "B": round(b, 4),
            }
    out = Path("D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/severity-category-history.json")
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in result.items() if k != "cells"}, ensure_ascii=False, indent=2))
    for s in SEVS:
        print(f"\n== {s}")
        for cat in CATS:
            c = result["cells"].get(f"{s}|{cat}")
            if not c:
                print(f" {cat:6s} —")
                continue
            print(f" {cat:6s} n={c['gen']:6.1f} P={c['P']:.1%} R={c['R']:.2%} B={c['B']:.2%}")


if __name__ == "__main__":
    main()
