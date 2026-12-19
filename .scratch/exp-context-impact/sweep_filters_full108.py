"""Offline filter sweep on full108 arms (base / p0 / pa).

Joins generated comments (metrics) to finding metadata (review_output) by
(file, line), then reports P/R/B for confidence / severity / category filters.
R uses unique matched GT indices / expected; P uses hit_new_gt / generated.
Averages over the 3 judge rounds.
"""
from __future__ import annotations

import glob
import json
from collections import defaultdict
from pathlib import Path

BASE = Path("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi")
ARMS = {
    "base": BASE / "20261201-noextra-think-matched-108",
    "p0": BASE / "20261207-p-strict-full108" / "p0",
    "pa": BASE / "20261207-p-strict-full108" / "pa",
}
SOFT = {"可维护", "可读性", "可测试性"}


def load_findings(arm_dir: Path, iid: str):
    p = arm_dir / f"{iid}.json"
    if not p.exists():
        return []
    return json.loads(p.read_text(encoding="utf-8")).get("review_output") or []


def load_rounds(arm_dir: Path):
    out = []
    for p in sorted(glob.glob(str(arm_dir / "metrics_claude_*round_*.json"))):
        out.append(json.loads(Path(p).read_text(encoding="utf-8")))
    return out


def join_meta(generated, findings):
    q = defaultdict(list)
    for f in findings:
        q[(f.get("file"), int(f.get("line") or 0))].append(f)
    rows = []
    for c in generated:
        key = (c.get("path"), int(c.get("from_line") or 0))
        meta = q[key].pop(0) if q.get(key) else None
        rows.append((c, meta))
    return rows


def evaluate(rows, expected, pred):
    kept = [(c, m) for c, m in rows if pred(c, m)]
    gen = len(kept)
    hit = sum(1 for c, _ in kept if c.get("hit_new_gt"))
    gt = set()
    for c, _ in kept:
        gt.update(c.get("matched_gt_indices") or [])
    p = hit / gen if gen else 0.0
    r = len(gt) / expected if expected else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return gen, hit, p, r, b


FILTERS = [
    ("all", lambda c, m: True),
    ("sev P0/P1", lambda c, m: (m or {}).get("severity") in ("P0", "P1")),
    ("sev P0-P2", lambda c, m: (m or {}).get("severity") in ("P0", "P1", "P2")),
    ("conf>=0.4", lambda c, m: float((m or {}).get("confidence") or 0) >= 0.4),
    ("conf>=0.5", lambda c, m: float((m or {}).get("confidence") or 0) >= 0.5),
    ("conf>=0.6", lambda c, m: float((m or {}).get("confidence") or 0) >= 0.6),
    ("conf>=0.7", lambda c, m: float((m or {}).get("confidence") or 0) >= 0.7),
    ("conf>=0.8", lambda c, m: float((m or {}).get("confidence") or 0) >= 0.8),
    ("drop soft", lambda c, m: (m or {}).get("category") not in SOFT),
    ("drop soft P3", lambda c, m: not ((m or {}).get("category") in SOFT and (m or {}).get("severity") == "P3")),
    ("drop soft P2/P3", lambda c, m: not ((m or {}).get("category") in SOFT and (m or {}).get("severity") in ("P2", "P3"))),
    ("drop testability", lambda c, m: (m or {}).get("category") != "可测试性"),
    ("drop readability", lambda c, m: (m or {}).get("category") != "可读性"),
    ("drop maintainability", lambda c, m: (m or {}).get("category") != "可维护"),
    ("drop testability", lambda c, m: (m or {}).get("category") != "可测试性"),
    ("drop testability + other soft P3", lambda c, m: (m or {}).get("category") != "可测试性" and not ((m or {}).get("category") in ("可维护", "可读性") and (m or {}).get("severity") == "P3")),
    ("P0-P2+conf>=0.5", lambda c, m: (m or {}).get("severity") in ("P0", "P1", "P2") and float((m or {}).get("confidence") or 0) >= 0.5),
    ("P0-P2+drop soft P3", lambda c, m: (m or {}).get("severity") in ("P0", "P1", "P2") and not ((m or {}).get("category") in SOFT and (m or {}).get("severity") == "P3")),
    ("conf>=0.5+drop soft P3", lambda c, m: float((m or {}).get("confidence") or 0) >= 0.5 and not ((m or {}).get("category") in SOFT and (m or {}).get("severity") == "P3")),
]


def main():
    for arm, arm_dir in ARMS.items():
        rounds = load_rounds(arm_dir)
        if not rounds:
            print(f"{arm}: no metrics")
            continue
        findings = {}
        sums = defaultdict(lambda: [0, 0, 0.0, 0.0, 0.0, 0])
        meta_missing = 0
        for data in rounds:
            for row in data.get("eval_res", []):
                iid = row["instance_id"]
                expected = len(row.get("comments") or [])
                if iid not in findings:
                    findings[iid] = load_findings(arm_dir, iid)
                joined = join_meta(row.get("generated_comments") or [], findings[iid])
                meta_missing += sum(1 for _, m in joined if m is None)
                for label, pred in FILTERS:
                    gen, hit, p, r, b = evaluate(joined, expected, pred)
                    acc = sums[label]
                    acc[0] += gen
                    acc[1] += hit
                    acc[2] += p
                    acc[3] += r
                    acc[4] += b
                    acc[5] += 1
        n = len(rounds)
        print(f"\n== {arm} rounds={n} meta_missing={meta_missing}")
        # pooled P over rounds: hit_sum/gen_sum; R/B averaged
        for label, _ in FILTERS:
            gen, hit, p_sum, r_sum, b_sum, cnt = sums[label]
            p = hit / gen if gen else 0.0
            print(f" {label:24s} gen={gen/cnt:7.1f} hit={hit/cnt:6.1f} P={p:.3f} R={r_sum/cnt:.3f} B={b_sum/cnt:.3f}")


if __name__ == "__main__":
    main()
