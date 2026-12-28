#!/usr/bin/env python3
"""AACR v2.1 C++ subset (24 PR / 180 GT): compare prompt ablation rounds.

Offline from existing judge metrics (deepseek-v4-pro, 1 round) and result JSONs.
Runs:
  - 12-27 default (precision)
  - 12-28 repair (precision + coverage repair)
  - round1 broad  (precision-broad-scope: positive category list + OCR C++ checklist)
  - round2 neutral (precision-neutral-scope: remove prohibitions only + OCR C++ checklist)
  - OCR (v1.15.x)
"""
from __future__ import annotations

import collections
import glob
import json
import os
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench/reviewAgent-bench"
CPP_DS = BENCH / "work/aacr/datasets/aacr_bench_v2_1_cpp.jsonl"
RP = BENCH / "work/aacr/results/v2_1/reviewpi"
OCR_DIR = BENCH / "work/aacr/results/v2_1/ocr/20261227-ocr-v1.14.13"

RUNS = {
    "12-27 默认": RP / "20261227-p-default",
    "12-28 补漏": RP / "20261228-p-crepair",
    "round1 broad": RP / "20261228-p-cpp-prompt",
    "round2 neutral": RP / "20261228-p-cpp-prompt-neutral",
    "OCR": OCR_DIR,
}

SUGGESTION_KW = re.compile(
    r"建议|考虑|应该|应当|可以|最好|优先使用|改用|替换为|重构|命名|注释|拼写|文档|格式|未使用|未引用|"
    r"const|auto|STL|可读性|风格|简化|显式|标注|补充",
    re.I,
)


def rj(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def cpp_ids() -> list[str]:
    return [json.loads(l)["instance_id"] for l in CPP_DS.read_text(encoding="utf-8").splitlines() if l.strip()]


def metrics_path(run_dir: Path) -> Path | None:
    files = sorted(glob.glob(str(run_dir / "metrics_*.json")))
    return Path(files[-1]) if files else None


def load_eval(path: Path) -> dict[str, dict]:
    out = {}
    for x in rj(path).get("eval_res", []):
        g = x.get("generated_comments") or []
        out[x["instance_id"]] = {
            "gen": len(g),
            "hit": sum(1 for y in g if y.get("hit_new_gt")),
            "cov": len({m for y in g for m in (y.get("matched_gt_indices") or [])}),
            "gt": len(x.get("comments") or []),
        }
    return out


def score(keys, d: dict[str, dict]) -> dict:
    keys = [k for k in keys if k in d]
    g = sum(d[k]["gen"] for k in keys)
    h = sum(d[k]["hit"] for k in keys)
    c = sum(d[k]["cov"] for k in keys)
    t = sum(d[k]["gt"] for k in keys)
    p = h / g if g else 0.0
    r = c / t if t else 0.0
    bal = 2 * p * r / (p + r) if p + r else 0.0
    return {"n": len(keys), "gen": g, "hit": h, "cov": c, "gt": t,
            "P": round(p * 100, 1), "R": round(r * 100, 1), "B": round(bal * 100, 1)}


def load_results(run_dir: Path, ids: list[str]) -> dict[str, list[dict]]:
    out = {}
    for iid in ids:
        p = run_dir / f"{iid}.json"
        if not p.exists():
            continue
        j = rj(p)
        out[iid] = j.get("review_output") or []
    return out


def type_stats(findings_by_iid: dict[str, list[dict]]) -> dict:
    sev = collections.Counter()
    cat = collections.Counter()
    sugg = total = 0
    for items in findings_by_iid.values():
        for x in items:
            total += 1
            sev[str(x.get("severity") or "?")] += 1
            cat[str(x.get("category") or "?")] += 1
            text = f"{x.get('summary') or ''} {x.get('failure_scenario') or ''}"
            if SUGGESTION_KW.search(text):
                sugg += 1
    return {"total": total, "severity": dict(sev), "category": dict(cat),
            "suggestion_keyword": sugg}


def main() -> None:
    ids = cpp_ids()
    evals = {}
    for label, run_dir in RUNS.items():
        mp = metrics_path(run_dir)
        if mp is not None:
            evals[label] = load_eval(mp)

    out = {"ids": len(ids), "runs": {}, "per_pr": []}
    print(f"C++ subset: {len(ids)} PR")
    print("| 运行 | PR | 生成 | 命中 | 覆盖/GT | P | R | B |")
    print("|---|---:|---:|---:|---|---:|---:|---:|")
    for label, d in evals.items():
        s = score(ids, d)
        out["runs"][label] = s
        print(f"| {label} | {s['n']} | {s['gen']} | {s['hit']} | {s['cov']}/{s['gt']} | {s['P']:.1f} | {s['R']:.1f} | {s['B']:.1f} |")

    print("\nPer-PR (gen/hit/cov):")
    header = "| PR | GT | " + " | ".join(f"{lb} 生/命/覆" for lb in evals) + " |"
    print(header)
    print("|---|---:|" + "---|" * len(evals))
    for iid in ids:
        gt = next((d[iid]["gt"] for d in evals.values() if iid in d), 0)
        cells = []
        for lb, d in evals.items():
            x = d.get(iid)
            cells.append("-" if not x else f"{x['gen']}/{x['hit']}/{x['cov']}")
        out["per_pr"].append({"iid": iid, "gt": gt, "runs": {lb: (evals[lb].get(iid)) for lb in evals}})
        print(f"| {iid} | {gt} | " + " | ".join(cells) + " |")

    # finding type distribution from result JSONs (may include unjudged current rounds)
    for label in ("12-28 补漏", "round1 broad", "round2 neutral", "OCR"):
        run_dir = RUNS[label]
        if not run_dir.is_dir():
            continue
        if label == "OCR":
            continue
        fb = load_results(run_dir, ids)
        if not fb:
            continue
        ts = type_stats(fb)
        out.setdefault("types", {})[label] = ts
        print(f"\n{label} findings={ts['total']} severity={ts['severity']} category={ts['category']} suggestion_kw={ts['suggestion_keyword']}")

    (HERE / "20261228-aacr-v21-cpp-prompt-ablation.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
