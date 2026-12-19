"""Offline category-specific confidence/severity policy test (full108)."""
from __future__ import annotations

import glob
import itertools
import json
from collections import defaultdict
from pathlib import Path

BASE = Path("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi")
ARMS = {
    "base": BASE / "20261201-noextra-think-matched-108",
    "p0": BASE / "20261207-p-strict-full108" / "p0",
}
CATS = ["可靠性", "安全", "性能", "可维护", "可测试性", "可读性", "可移植"]
SEV = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}


def load_findings(d: Path, iid: str):
    p = d / f"{iid}.json"
    if not p.exists():
        return []
    return json.loads(p.read_text(encoding="utf-8")).get("review_output") or []


def join(gen, fs):
    q = defaultdict(list)
    for f in fs:
        q[(f.get("file"), int(f.get("line") or 0))].append(f)
    out = []
    for c in gen:
        k = (c.get("path"), int(c.get("from_line") or 0))
        out.append((c, q[k].pop(0) if q.get(k) else None))
    return out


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


def run(arm_dir: Path, policies):
    rounds = [json.loads(Path(p).read_text(encoding="utf-8"))
              for p in sorted(glob.glob(str(arm_dir / "metrics_claude_*round_*.json")))]
    find = {}
    sums = {name: [0, 0, 0.0, 0.0, 0.0, 0] for name, _ in policies}
    for data in rounds:
        for row in data.get("eval_res", []):
            iid = row["instance_id"]
            expected = len(row.get("comments") or [])
            if iid not in find:
                find[iid] = load_findings(arm_dir, iid)
            rows = join(row.get("generated_comments") or [], find[iid])
            for name, pred in policies:
                g, h, p, r, b = evaluate(rows, expected, pred)
                a = sums[name]
                a[0] += g; a[1] += h; a[2] += p; a[3] += r; a[4] += b; a[5] += 1
    print(f"\n== {arm_dir.name}")
    for name, _ in policies:
        g, h, p_sum, r_sum, b_sum, n = sums[name]
        print(f" {name:36s} gen={g/n:6.1f} P={h/g if g else 0:.3f} R={r_sum/n:.3f} B={b_sum/n:.3f}")


def main():
    # simple policy maps
    sev_policy = {
        "可靠性": "P3", "安全": "P3", "性能": "P3", "可维护": "P2",
        "可测试性": "P2", "可读性": "P2", "可移植": "P2",
    }
    conf_policy = {
        "可靠性": 0.3, "安全": 0.3, "性能": 0.3, "可维护": 0.4,
        "可测试性": 0.5, "可读性": 0.5, "可移植": 0.4,
    }
    policies = [
        ("all", lambda c, m: True),
        ("drop testability", lambda c, m: (m or {}).get("category") != "可测试性"),
        ("drop testability+readability", lambda c, m: (m or {}).get("category") not in ("可测试性", "可读性")),
        ("sev per category", lambda c, m: SEV.get((m or {}).get("severity"), 9) <= SEV[sev_policy.get((m or {}).get("category"), "P3")]),
        ("conf per category", lambda c, m: float((m or {}).get("confidence") or 0) >= conf_policy.get((m or {}).get("category"), 0.3)),
        ("sev+conf per category", lambda c, m: (
            SEV.get((m or {}).get("severity"), 9) <= SEV[sev_policy.get((m or {}).get("category"), "P3")]
            and float((m or {}).get("confidence") or 0) >= conf_policy.get((m or {}).get("category"), 0.3)
        )),
    ]
    for arm_dir in ARMS.values():
        run(arm_dir, policies)
    print("\nsev_policy", sev_policy)
    print("conf_policy", conf_policy)


if __name__ == "__main__":
    main()
