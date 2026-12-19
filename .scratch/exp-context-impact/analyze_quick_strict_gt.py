"""GT-level comparison for the quick prompt-strictness run."""
from __future__ import annotations

import glob
import json
import re
from pathlib import Path

BASE = Path("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi/20261207-quick-strict")
ARMS = ("baseline", "a", "b")


def load_rounds(arm: str):
    by_round = {}
    for path in glob.glob(str(BASE / arm / "metrics_claude_*_round_*.json")):
        m = re.search(r"_round_(\d+)\.json$", path)
        if not m:
            continue
        by_round[int(m.group(1))] = json.loads(Path(path).read_text(encoding="utf-8"))
    return [by_round[k] for k in sorted(by_round)]


def matched_by_instance(rounds):
    """instance -> set of GT indices matched in at least ceil(n/2) rounds."""
    per_instance = {}
    for data in rounds:
        for row in data.get("eval_res", []):
            inst = row["instance_id"]
            hits = set()
            for comment in row.get("generated_comments", []):
                if comment.get("hit_new_gt"):
                    hits.update(comment.get("matched_gt_indices") or [])
            per_instance.setdefault(inst, []).append(hits)
    out = {}
    for inst, sets in per_instance.items():
        need = (len(sets) + 1) // 2
        counts = {}
        for s in sets:
            for idx in s:
                counts[idx] = counts.get(idx, 0) + 1
        out[inst] = {idx for idx, n in counts.items() if n >= need}
    return out


def main():
    arms = {arm: matched_by_instance(load_rounds(arm)) for arm in ARMS}
    instances = sorted(set().union(*(set(v) for v in arms.values())))
    rows = []
    for inst in instances:
        base = arms["baseline"].get(inst, set())
        a = arms["a"].get(inst, set())
        b = arms["b"].get(inst, set())
        rows.append({
            "instance": inst,
            "baseline_gt": sorted(base),
            "a_gt": sorted(a),
            "b_gt": sorted(b),
            "baseline_only": sorted(base - a - b),
            "a_only": sorted(a - base - b),
            "b_only": sorted(b - base - a),
            "a_missed_vs_baseline": sorted(base - a),
            "b_missed_vs_baseline": sorted(base - b),
        })
    summary = {
        "instances": len(instances),
        "baseline_gt_total": sum(len(r["baseline_gt"]) for r in rows),
        "a_gt_total": sum(len(r["a_gt"]) for r in rows),
        "b_gt_total": sum(len(r["b_gt"]) for r in rows),
        "baseline_only_total": sum(len(r["baseline_only"]) for r in rows),
        "a_only_total": sum(len(r["a_only"]) for r in rows),
        "b_only_total": sum(len(r["b_only"]) for r in rows),
        "a_missed_vs_baseline_total": sum(len(r["a_missed_vs_baseline"]) for r in rows),
        "b_missed_vs_baseline_total": sum(len(r["b_missed_vs_baseline"]) for r in rows),
    }
    print(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2))
    (BASE / "quick-strict-gt-analysis.json").write_text(
        json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
