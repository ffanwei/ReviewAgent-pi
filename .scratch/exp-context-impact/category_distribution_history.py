"""Category distribution across historical review-pi benchmark results.

Scans evaluation/results/** for result JSONs (not metrics/audit/session), reads
review_output/findings lists, and aggregates category counts per reviewer,
benchmark, and experiment directory.

Raw categories are preserved; canonicalization maps known English aliases to
the seven Chinese categories, keeps non-canonical Chinese as "非规范中文",
and counts missing/unknown separately.
"""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path("D:/Project/bench/aacr-bench/evaluation/results")
CANONICAL = ["可维护", "安全", "可靠性", "可测试性", "性能", "可移植", "可读性"]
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


def canon(raw: str) -> str:
    if raw in CANONICAL:
        return raw
    token = raw.strip().upper().replace(" ", "_").replace("-", "_")
    if token in ALIASES:
        return ALIASES[token]
    if any("\u4e00" <= ch <= "\u9fff" for ch in raw):
        return "非规范中文"
    return "未知/英文其他"


def findings_of(data: dict):
    for key in ("review_output", "findings", "comments"):
        value = data.get(key)
        if isinstance(value, list):
            return value
    return None


def main() -> None:
    raw = Counter()
    canonical = Counter()
    by_reviewer = defaultdict(Counter)
    by_benchmark = defaultdict(Counter)
    by_experiment = defaultdict(Counter)
    missing = Counter()
    files = 0
    experiments = set()

    for path in ROOT.rglob("*.json"):
        name = path.name
        if name.startswith(("metrics_", "summary_", "run-summary", "manifest")):
            continue
        if any(part in ("audit", "runs", "opencode", "cwd", "diff") for part in path.parts):
            continue
        try:
            if path.stat().st_size > 2_000_000:
                continue
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        items = findings_of(data)
        if items is None:
            continue
        rel = path.relative_to(ROOT)
        parts = rel.parts
        reviewer = "reviewpi" if "reviewpi" in parts else ("ocr" if "ocr" in parts else "other")
        benchmark = parts[0] if parts else "?"
        experiment = "/".join(parts[:3]) if len(parts) >= 3 else "/".join(parts[:-1])
        files += 1
        experiments.add((reviewer, experiment))
        for item in items:
            if not isinstance(item, dict):
                continue
            cat = item.get("category")
            if not isinstance(cat, str) or cat.strip() == "":
                missing[reviewer] += 1
                continue
            cat = cat.strip()
            raw[cat] += 1
            c = canon(cat)
            canonical[c] += 1
            by_reviewer[reviewer][c] += 1
            by_benchmark[benchmark][c] += 1
            by_experiment[(reviewer, experiment)][c] += 1

    result = {
        "files": files,
        "experiments": len(experiments),
        "raw": raw.most_common(),
        "canonical": canonical.most_common(),
        "by_reviewer": {k: v.most_common() for k, v in by_reviewer.items()},
        "by_benchmark": {k: v.most_common() for k, v in by_benchmark.items()},
        "by_experiment": {
            f"{reviewer}::{experiment}": v.most_common()
            for (reviewer, experiment), v in by_experiment.items()
        },
        "missing": dict(missing),
    }
    out = ROOT / "category-distribution-history.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"files={files} experiments={len(experiments)}")
    print("\n== canonical overall")
    for k, v in canonical.most_common():
        print(f"{k:12s} {v:7d} {v / max(1, sum(canonical.values())):7.2%}")
    print("\n== by reviewer")
    for r, c in by_reviewer.items():
        total = sum(c.values())
        print(r, total, c.most_common())
    print("\n== missing", dict(missing))
    print("\n== top experiments")
    tops = sorted(by_experiment.items(), key=lambda kv: sum(kv[1].values()), reverse=True)[:40]
    for (reviewer, exp), c in tops:
        print(f"{reviewer:8s} {exp:70s} {sum(c.values()):5d} {c.most_common(4)}")
    print("\n== raw categories (top 40)")
    for k, v in raw.most_common(40):
        print(f"{k:24s} {v:7d}")


if __name__ == "__main__":
    main()
