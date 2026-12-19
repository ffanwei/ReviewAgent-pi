"""Analyze full108 first-round arms: A' baseline, A'+A, P0, P+A.

Buckets by changed-file count from the generated diff. P/R/B pooled over
instances (P=matched generated / generated, R=file-semantic matched / GT).
"""
from __future__ import annotations

import glob
import json
import re
from pathlib import Path

EVAL = Path("D:/Project/bench/aacr-bench/evaluation")
BASE = EVAL / "results/iterF91-108/reviewpi/20261207-p-strict-full108"
BASELINE = EVAL / "results/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
ARMS = {
    "base": BASELINE,
    "astrict": BASE / "astrict",
    "p0": BASE / "p0",
    "pa": BASE / "pa",
}


def load_rounds(arm_dir: Path) -> list[dict]:
    by_round = {}
    for path in glob.glob(str(arm_dir / "metrics_claude_*_round_*.json")):
        m = re.search(r"_round_(\d+)\.json$", path)
        if not m:
            continue
        by_round[int(m.group(1))] = json.loads(Path(path).read_text(encoding="utf-8"))
    return [by_round[k] for k in sorted(by_round)]


def file_count(instance_id: str) -> int | None:
    for arm_dir in (BASELINE, BASE / "astrict", BASE / "p0", BASE / "pa"):
        path = arm_dir / ".reviewpi" / "diff" / f"{instance_id}.diff"
        if path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace")
            return len(re.findall(r"(?m)^diff --git ", text))
    return None


def bucket_of(n: int | None) -> str:
    if n is None:
        return "unknown"
    if n <= 5:
        return "1-5"
    if n <= 10:
        return "6-10"
    if n <= 20:
        return "11-20"
    return "21+"


def summarize(rounds: list[dict]) -> dict[str, dict]:
    per: dict[str, dict] = {}
    for data in rounds:
        for row in data.get("eval_res", []):
            inst = row["instance_id"]
            x = per.setdefault(inst, {
                "expected": 0.0, "generated": 0.0, "hit": 0.0, "semantic": 0.0, "rounds": 0,
            })
            x["expected"] = len(row.get("comments") or [])
            x["generated"] += len(row.get("generated_comments") or [])
            x["hit"] += sum(1 for c in (row.get("generated_comments") or []) if c.get("hit_new_gt"))
            x["semantic"] += sum(1 for c in (row.get("comments") or []) if c.get("file_semantic_match"))
            x["rounds"] += 1
    return per


def aggregate(per: dict[str, dict], instances: list[str]) -> dict:
    expected = generated = hit = semantic = 0.0
    for inst in instances:
        x = per.get(inst)
        if not x:
            continue
        expected += x["expected"]
        generated += x["generated"] / max(1, x["rounds"])
        hit += x["hit"] / max(1, x["rounds"])
        semantic += x["semantic"] / max(1, x["rounds"])
    p = hit / generated if generated else 0.0
    r = semantic / expected if expected else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return {
        "instances": len(instances),
        "expected": round(expected, 2),
        "generated": round(generated, 2),
        "hit": round(hit, 2),
        "semantic": round(semantic, 2),
        "P": round(p, 4),
        "R": round(r, 4),
        "B": round(b, 4),
        "FP": round(generated - hit, 2),
        "FP_per_PR": round((generated - hit) / max(1, len(instances)), 3),
    }


def main() -> None:
    per_arm = {}
    for arm, arm_dir in ARMS.items():
        rounds = load_rounds(arm_dir)
        per_arm[arm] = summarize(rounds) if rounds else {}
        print(f"{arm}: rounds={len(rounds)} instances={len(per_arm[arm])}")

    all_instances = sorted(set().union(*(set(v) for v in per_arm.values())))
    counts = {inst: file_count(inst) for inst in all_instances}
    buckets = {}
    for inst in all_instances:
        buckets.setdefault(bucket_of(counts[inst]), []).append(inst)

    result = {"overall": {}, "buckets": {}, "per_instance": {}}
    for arm, per in per_arm.items():
        result["overall"][arm] = aggregate(per, all_instances)
        result["buckets"][arm] = {
            b: aggregate(per, insts) for b, insts in sorted(buckets.items())
        }
        result["per_instance"][arm] = per

    # paired deltas
    result["deltas"] = {}
    for left, right in (("base", "astrict"), ("p0", "pa")):
        lo = result["overall"][left]
        hi = result["overall"][right]
        result["deltas"][f"{right}-{left}"] = {
            k: round(hi[k] - lo[k], 4) for k in ("P", "R", "B", "generated", "hit", "semantic", "FP_per_PR")
        }

    print(json.dumps(result["overall"], ensure_ascii=False, indent=2))
    print(json.dumps(result["deltas"], ensure_ascii=False, indent=2))
    for b in sorted(buckets):
        print(f"\n[{b}] n={len(buckets[b])}")
        for arm in ARMS:
            row = result["buckets"][arm].get(b)
            if row:
                print(f"  {arm:8s} P={row['P']:.3f} R={row['R']:.3f} B={row['B']:.3f} "
                      f"gen={row['generated']:.1f} hit={row['hit']:.1f} sem={row['semantic']:.1f}")
    (BASE / "analysis-first-round.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
