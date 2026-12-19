"""Historical category distribution across all review-pi result roots.

Scans:
  D:/Project/bench/aacr-bench/evaluation/results/**
  D:/Project/ReviewAgent-pi/bench/experiments/**

Deduplicates exact result files by finding signature (so copied/rejudge dirs
do not double count). OCR results without a category field are skipped.
"""
from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

ROOTS = {
    "evaluation": Path("D:/Project/bench/aacr-bench/evaluation/results"),
    "bench": Path("D:/Project/ReviewAgent-pi/bench/experiments"),
}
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


def exp_key(root_name: str, rel: Path) -> str:
    parts = list(rel.parts)
    if root_name == "bench" and "results" in parts:
        parts = parts[: parts.index("results")]
    else:
        parts = parts[:3] if len(parts) >= 3 else parts[:-1]
    return "/".join(parts)


def main() -> None:
    raw = Counter()
    canonical = Counter()
    by_source = defaultdict(Counter)
    by_benchmark = defaultdict(Counter)
    by_experiment = defaultdict(Counter)
    raw_noncanonical = Counter()
    seen = set()
    stats = defaultdict(Counter)

    for source, root in ROOTS.items():
        for path in root.rglob("*.json"):
            name = path.name
            if name.startswith(("metrics_", "summary_", "run-summary", "manifest")):
                continue
            if any(part in ("audit", "runs", "opencode", "cwd", "diff", "logs") for part in path.parts):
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
            if items is None or len(items) == 0:
                continue
            stats[source]["valid_files"] += 1
            sig = tuple(
                sorted(
                    json.dumps(item, ensure_ascii=False, sort_keys=True)
                    for item in items
                    if isinstance(item, dict)
                )
            )
            digest = hashlib.sha1(repr(sig).encode("utf-8")).hexdigest()
            if digest in seen:
                stats[source]["duplicate_files"] += 1
                continue
            seen.add(digest)
            stats[source]["unique_files"] += 1
            rel = path.relative_to(root)
            exp = exp_key(source, rel)
            benchmark = rel.parts[0] if rel.parts else "?"
            for item in items:
                if not isinstance(item, dict):
                    continue
                cat = item.get("category")
                if not isinstance(cat, str) or cat.strip() == "":
                    stats[source]["missing_category"] += 1
                    continue
                cat = cat.strip()
                raw[cat] += 1
                c = canon(cat)
                canonical[c] += 1
                by_source[source][c] += 1
                by_benchmark[benchmark][c] += 1
                by_experiment[(source, exp)][c] += 1
                if c == "非规范中文":
                    raw_noncanonical[cat] += 1
                stats[source]["findings"] += 1

    total = sum(canonical.values())
    result = {
        "scope": {source: dict(counter) for source, counter in stats.items()},
        "total_unique_findings": total,
        "canonical": canonical.most_common(),
        "raw": raw.most_common(),
        "raw_noncanonical": raw_noncanonical.most_common(),
        "by_source": {k: v.most_common() for k, v in by_source.items()},
        "by_benchmark": {k: v.most_common() for k, v in by_benchmark.items()},
        "by_experiment": {
            f"{source}::{exp}": counter.most_common()
            for (source, exp), counter in by_experiment.items()
        },
    }
    out_json = Path("D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/category-distribution-history-all.json")
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = []
    lines.append("# 历史实验 category 分布\n")
    lines.append("## 范围与去重\n")
    for source, counter in stats.items():
        lines.append(
            f"- {source}: 有效结果文件 {counter['valid_files']}，精确重复 {counter['duplicate_files']}，"
            f"唯一结果文件 {counter['unique_files']}，唯一 finding {counter['findings']}，"
            f"缺 category {counter['missing_category']}"
        )
    lines.append(f"- 合计唯一 finding：{total}\n")
    lines.append("## 总体分布（按七类归一）\n")
    lines.append("| 类别 | 数量 | 占比 |")
    lines.append("|---|---:|---:|")
    for k, v in canonical.most_common():
        lines.append(f"| {k} | {v} | {v / max(1, total):.2%} |")
    lines.append("\n## 非规范中文原始值\n")
    lines.append("| 原始 category | 数量 |")
    lines.append("|---|---:|")
    for k, v in raw_noncanonical.most_common():
        lines.append(f"| {k} | {v} |")
    lines.append("\n## Top 20 实验\n")
    lines.append("| 来源 | 实验 | findings | Top 类别 |")
    lines.append("|---|---|---:|---|")
    for (source, exp), counter in sorted(
        by_experiment.items(), key=lambda kv: sum(kv[1].values()), reverse=True
    )[:20]:
        top = " / ".join(f"{k}:{v}" for k, v in counter.most_common(3))
        lines.append(f"| {source} | {exp} | {sum(counter.values())} | {top} |")
    out_md = Path("D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/category-distribution-history.md")
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(out_md)
    print("\n".join(lines))


if __name__ == "__main__":
    main()
