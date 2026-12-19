"""Aggregate the quick prompt-strictness run from metrics + audit files."""
from __future__ import annotations

import glob
import json
import os
import re
from pathlib import Path

BASE = Path("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi/20261207-quick-strict")
ARMS = ("baseline", "a", "b")


def load_rounds(arm: str) -> tuple[list[dict], dict]:
    files = sorted(glob.glob(str(BASE / arm / "metrics_claude_*_round_*.json")))
    by_round: dict[int, tuple[float, dict]] = {}
    for path in files:
        m = re.search(r"_round_(\d+)\.json$", path)
        if not m:
            continue
        idx = int(m.group(1))
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        mtime = os.path.getmtime(path)
        if idx not in by_round or mtime > by_round[idx][0]:
            by_round[idx] = (mtime, data)
    rounds = [by_round[k][1] for k in sorted(by_round)]
    avg_path = BASE / arm / "metrics_claude_average.json"
    avg = json.loads(avg_path.read_text(encoding="utf-8")) if avg_path.exists() else {}
    return rounds, avg


def arm_summary(arm: str) -> dict:
    rounds, avg = load_rounds(arm)
    if not rounds:
        return {"arm": arm, "error": "no metrics", "avg_file": avg}
    sums = [r["summary"] for r in rounds]
    n = len(sums)
    mean = lambda key: sum(float(s.get(key, 0)) for s in sums) / n
    expected = mean("expected_notes")
    generated = mean("generated_notes")
    matched = mean("matched_generated_notes")
    semantic = mean("matched_file_semantic_notes")
    precision = mean("file_semantic_match_rate")
    recall = mean("file_semantic_recall_rate")
    balanced = mean("balanced_score")
    return {
        "arm": arm,
        "judge_rounds": n,
        "judge_mock": [r.get("ex_info", {}).get("judge_mock") for r in rounds],
        "missing_instances": [r.get("summary", {}).get("missing_instances") for r in rounds],
        "expected": expected,
        "generated": generated,
        "matched_generated": matched,
        "matched_file_semantic": semantic,
        "P": precision,
        "R": recall,
        "B": balanced,
        "FP_per_PR": (generated - matched) / max(1.0, mean("evaluated_instances")),
        "missed_GT": expected - semantic,
        "rounds": [
            {
                "P": s.get("file_semantic_match_rate"),
                "R": s.get("file_semantic_recall_rate"),
                "B": s.get("balanced_score"),
                "generated": s.get("generated_notes"),
                "matched_generated": s.get("matched_generated_notes"),
                "matched_file_semantic": s.get("matched_file_semantic_notes"),
            }
            for s in sums
        ],
    }


def audit_stats(arm: str) -> dict:
    root = BASE / arm / ".reviewpi" / "tasks"
    if not root.exists():
        return {}
    total_findings = 0
    total_candidates = 0
    gate_rejects = 0
    other_rejects = 0
    rejection_stages: dict[str, int] = {}
    by_instance = {}
    for audit_path in root.glob("*/audit/*.json"):
        data = json.loads(audit_path.read_text(encoding="utf-8"))
        findings = data.get("findings") or []
        rejections = data.get("rejections") or []
        gate = sum(
            1 for r in rejections
            if "confirmed verification" in str(r.get("reason", ""))
        )
        total_findings += len(findings)
        total_candidates += len(findings) + len(rejections)
        gate_rejects += gate
        other_rejects += len(rejections) - gate
        for r in rejections:
            stage = str(r.get("stage"))
            rejection_stages[stage] = rejection_stages.get(stage, 0) + 1
        by_instance[data.get("caseId")] = {
            "findings": len(findings),
            "candidates": len(findings) + len(rejections),
            "gate_rejects": gate,
            "rejections": len(rejections),
        }
    return {
        "findings": total_findings,
        "candidates": total_candidates,
        "gate_rejects": gate_rejects,
        "other_rejects": other_rejects,
        "unverified_share": gate_rejects / total_candidates if total_candidates else 0.0,
        "rejection_stages": rejection_stages,
        "by_instance": by_instance,
    }


def main() -> None:
    out = {"base": str(BASE), "arms": {}}
    for arm in ARMS:
        summary = arm_summary(arm)
        summary["audit"] = audit_stats(arm)
        out["arms"][arm] = summary
    print(json.dumps(out, ensure_ascii=False, indent=2))
    (BASE / "quick-strict-analysis.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
