#!/usr/bin/env python3
"""Cross-benchmark offline calibration of findingSelection rules.

Combines persisted-verdict datasets:
  - CRB recall 50 PR (external historical work: official-phase6-refute-r)
  - CRB precision small12 (external historical work: official-phase6-refute-small12)
  - AACR-Bench v2 P 108 (in-tree migrated work: 20261225 calibrated run)

No model/API calls. Simulates the product selection pipeline exactly:
  1. dropReasonCodes (unconditional)
  2. minSalience (global)
  3. score descending (ADR-0157 scoring defaults) with deterministic tie-break
  4. exact findingMergeKey dedup (keep highest score)
  5. maxPerPr slice

Also evaluates conditional per-reasonCode salience thresholds as a proposed
config extension (`minSalienceByReasonCode`), plus scoring-weight sensitivity
for maxPerPr ranking.
"""
from __future__ import annotations

import glob
import importlib.util
import itertools
import json
import math
import os
import random
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]  # repo root
EXT_BENCH = Path("D:/Project/bench/reviewAgent-bench")
IN_TREE_BENCH = ROOT / "bench" / "reviewAgent-bench"

CRB_BENCH = Path(os.environ.get("CRB_BENCH_ROOT", str(EXT_BENCH)))
AACR_BENCH = Path(os.environ.get("AACR_BENCH_ROOT", str(IN_TREE_BENCH)))

# calibration module resolves its BENCH at import time
os.environ.setdefault("REVIEW_BENCH_ROOT", str(CRB_BENCH))
CAL_PATH = HERE / "20261223-verdict-threshold-calibration.py"
spec = importlib.util.spec_from_file_location("cal", CAL_PATH)
cal = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(cal)

AACR_SPLITS = {
    "main": (
        "iterF91-108-c14def.jsonl",
        "work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-calibrated-main",
    ),
    "small69": (
        "iterF91-108-small69.jsonl",
        "work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-calibrated-small69",
    ),
}

SEVERITY_ORDER = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
DEFAULT_WEIGHTS = {
    "salience": 0.4,
    "confidence": 0.2,
    "severity": 0.2,
    "coreCategory": 0.1,
    "ruleValue": 0.1,
}
DEFAULT_SEVERITY = {"P0": 1.0, "P1": 0.8, "P2": 0.2, "P3": 0.0}
DEFAULT_CATEGORY_BONUS = {
    "安全": 1.0,
    "可靠性": 1.0,
    "性能": 1.0,
    "可测试性": 0.5,
    "可移植": 0.5,
    "可维护": 0.0,
    "可读性": 0.0,
}
DEFAULT_SCORING = {
    "weights": dict(DEFAULT_WEIGHTS),
    "severity": dict(DEFAULT_SEVERITY),
    "coreCategoryBonus": dict(DEFAULT_CATEGORY_BONUS),
    "ruleValueDefault": 0.5,
    "duplicatePenalty": 0.2,
}


def _scoring(weights=None, *, duplicate_penalty=0.2, severity=None, category_bonus=None):
    s = {
        "weights": dict(DEFAULT_WEIGHTS if weights is None else weights),
        "severity": dict(DEFAULT_SEVERITY if severity is None else severity),
        "coreCategoryBonus": dict(DEFAULT_CATEGORY_BONUS if category_bonus is None else category_bonus),
        "ruleValueDefault": 0.5,
        "duplicatePenalty": duplicate_penalty,
    }
    return s


SCORING_VARIANTS = {
    "default": _scoring(),
    "salience_only": _scoring({"salience": 1.0, "confidence": 0.0, "severity": 0.0,
                               "coreCategory": 0.0, "ruleValue": 0.0}),
    "salience_heavy": _scoring({"salience": 0.60, "confidence": 0.20, "severity": 0.10,
                                "coreCategory": 0.05, "ruleValue": 0.05}),
    "salience_confidence": _scoring({"salience": 0.50, "confidence": 0.35, "severity": 0.05,
                                     "coreCategory": 0.05, "ruleValue": 0.05}),
    "confidence_heavy": _scoring({"salience": 0.25, "confidence": 0.50, "severity": 0.10,
                                  "coreCategory": 0.075, "ruleValue": 0.075}),
    "severity_heavy": _scoring({"salience": 0.30, "confidence": 0.10, "severity": 0.45,
                                "coreCategory": 0.075, "ruleValue": 0.075}),
    "dup_penalty_0": _scoring(duplicate_penalty=0.0),
    "dup_penalty_035": _scoring(duplicate_penalty=0.35),
}


def _match_findings_to_generated(findings: list[dict], generated: list[dict]) -> list[int | None]:
    used: set[int] = set()
    order: list[int | None] = []
    for f in findings:
        cand = None
        for j, g in enumerate(generated):
            if j in used:
                continue
            if (g.get("path") == f.get("file") and g.get("from_line") == f.get("line")
                    and g.get("note", "").startswith(f.get("title", ""))):
                cand = j
                break
        if cand is None:
            for j, g in enumerate(generated):
                if j in used:
                    continue
                if g.get("path") == f.get("file") and g.get("from_line") == f.get("line"):
                    cand = j
                    break
        if cand is None:
            for j, g in enumerate(generated):
                if j in used:
                    continue
                if g.get("note", "").startswith(f.get("title", "")):
                    cand = j
                    break
        if cand is not None:
            used.add(cand)
        order.append(cand)
    return order


def _match_findings_to_verdicts(findings: list[dict], pass_verdicts: list[dict]) -> list[dict | None]:
    pool = list(pass_verdicts)
    out: list[dict | None] = []
    for f in findings:
        v = None
        for vv in pool:
            if (vv.get("title") == f.get("title") and vv.get("file") == f.get("file")
                    and vv.get("line") == f.get("line") and vv.get("severity") == f.get("severity")
                    and vv.get("rule") == f.get("rule")):
                v = vv
                pool.remove(vv)
                break
        if v is None:
            for vv in pool:
                if (vv.get("title") == f.get("title") and vv.get("file") == f.get("file")
                        and vv.get("line") == f.get("line")):
                    v = vv
                    pool.remove(vv)
                    break
        out.append(v)
    return out


def load_aacr() -> dict:
    """AACR P 108 per-finding records + per-instance expected GT count."""
    records = []
    by_tid: dict[str, list[dict]] = defaultdict(list)
    expected_by_tid: dict[str, int] = {}
    for split, (dsf, rel_dir) in AACR_SPLITS.items():
        results_dir = AACR_BENCH / rel_dir
        metric_files = sorted(results_dir.glob("metrics_*.json"))
        assert metric_files, f"missing metrics in {results_dir}"
        metrics = json.loads(metric_files[-1].read_text(encoding="utf-8"))
        eval_by_tid = {x["instance_id"]: x for x in metrics["eval_res"]}
        ds_path = IN_TREE_BENCH / "vendor" / "aacr-bench" / "evaluation" / "data" / dsf
        rows = [json.loads(line) for line in ds_path.read_text(encoding="utf-8").splitlines() if line.strip()]
        for row in rows:
            tid = row["instance_id"]
            ev = eval_by_tid[tid]
            expected_by_tid[tid] = len(ev.get("comments", []))
            generated = ev.get("generated_comments", [])
            audit_files = sorted((results_dir / ".reviewpi" / "tasks" / tid / "audit").glob("*.json"))
            assert audit_files, f"missing audit for {tid}"
            audit = json.loads(audit_files[-1].read_text(encoding="utf-8"))
            findings = audit.get("findings", [])
            order = _match_findings_to_generated(findings, generated)
            pass_verdicts = [v for v in (audit.get("verification") or {}).get("verdicts", []) if v.get("pass")]
            verdicts = _match_findings_to_verdicts(findings, pass_verdicts)
            for f, v, j in zip(findings, verdicts, order):
                if j is None or v is None:
                    continue
                g = generated[j]
                rec = {
                    "split": split,
                    "tid": tid,
                    "id": f.get("id"),
                    "title": f.get("title", ""),
                    "file": f.get("file", ""),
                    "line": f.get("line"),
                    "severity": f.get("severity"),
                    "category": f.get("category"),
                    "rule": f.get("rule"),
                    "confidence": f.get("confidence"),
                    "salience": v.get("salience"),
                    "reasonCode": v.get("reasonCode") or "none",
                    "verificationDepth": v.get("verificationDepth"),
                    "hit": bool(g.get("hit_new_gt")),
                    "gts": list(g.get("matched_gt_indices", []) or []),
                }
                records.append(rec)
                by_tid[tid].append(rec)
    # baseline unique matched GT set per instance (for accurate dropped_gt_lost)
    baseline_gts: dict[str, set[int]] = {}
    for tid, recs in by_tid.items():
        s: set[int] = set()
        for r in recs:
            if r["hit"]:
                s.update(r["gts"])
        baseline_gts[tid] = s
    return {
        "records": records,
        "by_tid": by_tid,
        "expected_by_tid": expected_by_tid,
        "expected_total": sum(expected_by_tid.values()),
        "baseline_gts_by_tid": baseline_gts,
    }


# ---------------------------------------------------------------------------
# Selection implementation (mirrors packages/review-pi/src/finding/selection.ts)
# ---------------------------------------------------------------------------

def _norm(text: object) -> str:
    return " ".join(str(text or "").split()).lower()


def finding_key(finding: dict) -> tuple[str, object, str]:
    return (_norm(finding.get("file")), finding.get("line"), _norm(finding.get("title")))


def effective_salience(finding: dict, verdict: dict) -> float:
    sal = verdict.get("salience")
    if isinstance(sal, (int, float)) and not isinstance(sal, bool):
        return float(sal)
    conf = finding.get("confidence")
    return float(conf) if isinstance(conf, (int, float)) and not isinstance(conf, bool) else 0.0


def _num(value: object, default: float = 0.0) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return default


def score_item(finding: dict, verdict: dict, scoring: dict) -> float:
    weights = scoring["weights"]
    sal = effective_salience(finding, verdict)
    conf = _num(finding.get("confidence"))
    sev = scoring["severity"].get(finding.get("severity"), 0.0)
    cat = scoring["coreCategoryBonus"].get(finding.get("category"), 0.0)
    rc = verdict.get("reasonCode") or "none"
    penalty = scoring["duplicatePenalty"] if rc == "duplicate_root_cause" else 0.0
    return (
        weights["salience"] * sal
        + weights["confidence"] * conf
        + weights["severity"] * sev
        + weights["coreCategory"] * cat
        + weights["ruleValue"] * scoring["ruleValueDefault"]
        - penalty
    )


def _make_policy(*, drop_codes=(), min_salience=0.0, sal_by_reason=None, max_per_pr=None):
    return {
        "drop_codes": tuple(drop_codes),
        "min_salience": float(min_salience),
        "sal_by_reason": dict(sal_by_reason or {}),
        "max_per_pr": max_per_pr,
    }


def select_items(items: list[dict], policy: dict, scoring: dict) -> tuple[list[dict], dict]:
    """Apply filters, score sort, exact key dedup and maxPerPr to one PR/instance."""
    drop_codes = set(policy.get("drop_codes", ()))
    min_sal = float(policy.get("min_salience", 0.0))
    by_rc = policy.get("sal_by_reason", {}) or {}
    scored: list[tuple[float, dict]] = []
    counts = {"drop_reason": 0, "min_salience": 0, "conditional": 0, "duplicate_key": 0, "max_per_pr": 0}
    for it in items:
        f = it["finding"]
        v = it["verdict"]
        rc = v.get("reasonCode") or "none"
        sal = effective_salience(f, v)
        if rc in drop_codes:
            counts["drop_reason"] += 1
            continue
        if sal < min_sal:
            counts["min_salience"] += 1
            continue
        if rc in by_rc and sal < float(by_rc[rc]):
            counts["conditional"] += 1
            continue
        scored.append((score_item(f, v, scoring), it))

    def sort_key(entry: tuple[float, dict]):
        s, it = entry
        f = it["finding"]
        v = it["verdict"]
        return (
            -s,
            SEVERITY_ORDER.get(f.get("severity"), 9),
            -_num(f.get("confidence")),
            str(f.get("file") or ""),
            f.get("line") if isinstance(f.get("line"), (int, float)) else 0,
            str(it.get("id") or ""),
        )

    scored.sort(key=sort_key)

    unique: list[dict] = []
    seen: set[tuple] = set()
    for _, it in scored:
        k = finding_key(it["finding"])
        if k in seen:
            counts["duplicate_key"] += 1
            continue
        seen.add(k)
        unique.append(it)

    max_per_pr = policy.get("max_per_pr")
    if max_per_pr is None:
        kept = unique
    else:
        n = max(0, int(max_per_pr))
        kept = unique[:n]
        counts["max_per_pr"] = max(0, len(unique) - n)
    return kept, counts


def crb_items(row: dict, *, with_fid: bool = True) -> list[dict]:
    out = []
    for fid, (f, v) in enumerate(zip(row["findings"], row["verdicts"])):
        out.append({
            "finding": f,
            "verdict": v,
            "id": f.get("id") or f"F{fid + 1}",
            "fid": fid,
            "idx": fid,
        })
    return out


def aacr_items(recs: list[dict]) -> list[dict]:
    out = []
    for idx, r in enumerate(recs):
        f = {
            "file": r.get("file", ""),
            "line": r.get("line"),
            "title": r.get("title", ""),
            "severity": r.get("severity"),
            "category": r.get("category"),
            "rule": r.get("rule"),
            "confidence": r.get("confidence"),
        }
        v = {"salience": r.get("salience"), "reasonCode": r.get("reasonCode") or "none", "pass": True}
        out.append({"finding": f, "verdict": v, "id": r.get("id") or f"F{idx + 1}", "idx": idx})
    return out


def _fbeta(p: float, r: float, beta: float) -> float:
    b2 = beta * beta
    denom = b2 * p + r
    return (1 + b2) * p * r / denom if denom > 0 else 0.0


def eval_crb(ds: dict, policy: dict, scoring: dict | None = None, profile: str = "core") -> dict:
    scoring = scoring or DEFAULT_SCORING
    cats = cal.PROFILE_CATEGORIES[profile]
    golden_cats = ds["golden_cats"]
    tp = fp = fn = 0
    kept_findings = dropped_findings = 0
    dropped_tp = dropped_fp = 0
    dedup_dropped = 0
    for row in ds["rows"]:
        items = crb_items(row)
        kept, cnts = select_items(items, policy, scoring)
        dedup_dropped += cnts["duplicate_key"]
        kept_fids = {it["fid"] for it in kept}
        lf = row["labels_by_finding"]
        matched_goldens: set[str] = set()
        for fid in range(len(row["verdicts"])):
            if fid in kept_fids:
                kept_findings += 1
                fp += len(lf[fid]["fp"])
                for t in lf[fid]["tp"]:
                    cat = t.get("category") or golden_cats.get(t.get("golden_comment", ""), "")
                    if cat in cats:
                        matched_goldens.add(t.get("golden_comment", ""))
            else:
                dropped_findings += 1
                dropped_fp += len(lf[fid]["fp"])
                dropped_tp += sum(
                    1 for t in lf[fid]["tp"]
                    if (t.get("category") or golden_cats.get(t.get("golden_comment", ""), "")) in cats
                )
        for gc in row["goldens"]:
            comment = gc.get("comment", "")
            cat = gc.get("category") or golden_cats.get(comment, "")
            if cat in cats and comment not in matched_goldens:
                fn += 1
        tp += len(matched_goldens)
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return {
        "precision": round(p * 100, 2),
        "recall": round(r * 100, 2),
        "f1": round(_fbeta(p, r, 1.0) * 100, 2),
        "f2": round(_fbeta(p, r, 2.0) * 100, 2),
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "kept": kept_findings,
        "dropped": dropped_findings,
        "dropped_tp": dropped_tp,
        "dropped_fp": dropped_fp,
        "dedup_dropped": dedup_dropped,
    }


def eval_aacr(ds: dict, policy: dict, scoring: dict | None = None) -> dict:
    scoring = scoring or DEFAULT_SCORING
    generated = hit = 0
    kept_gt_total = 0
    baseline_gt_total = 0
    dropped = dropped_hit = 0
    dedup_dropped = 0
    for tid, recs in ds["by_tid"].items():
        items = aacr_items(recs)
        kept, cnts = select_items(items, policy, scoring)
        dedup_dropped += cnts["duplicate_key"]
        kept_idx = {it["idx"] for it in kept}
        kept_gts: set[int] = set()
        for idx, rec in enumerate(recs):
            if idx in kept_idx:
                generated += 1
                hit += int(rec["hit"])
                if rec["hit"]:
                    kept_gts.update(rec["gts"])
            else:
                dropped += 1
                dropped_hit += int(rec["hit"])
        kept_gt_total += len(kept_gts)
        baseline_gt_total += len(ds.get("baseline_gts_by_tid", {}).get(tid, set()))
    matched_gt = kept_gt_total
    exp = ds["expected_total"]
    p = hit / generated if generated else 0.0
    r = matched_gt / exp if exp else 0.0
    bal = 2 * p * r / (p + r) if p + r else 0.0
    return {
        "precision": round(p * 100, 2),
        "recall": round(r * 100, 2),
        "balanced": round(bal * 100, 2),
        "generated": generated,
        "hit": hit,
        "matched_gt": matched_gt,
        "expected_gt": exp,
        "dropped": dropped,
        "dropped_hit": dropped_hit,
        "dropped_gt_lost": baseline_gt_total - kept_gt_total,
        "baseline_matched_gt": baseline_gt_total,
        "dedup_dropped": dedup_dropped,
    }


def eval_all(datasets: dict, policy: dict, scoring: dict | None = None) -> dict:
    return {
        "R": eval_crb(datasets["R"], policy, scoring),
        "S12": eval_crb(datasets["S12"], policy, scoring),
        "AACR": eval_aacr(datasets["AACR"], policy, scoring),
    }


def _delta_score(base: dict, m: dict) -> float:
    return (
        (m["R"]["f2"] - base["R"]["f2"])
        + (m["S12"]["f2"] - base["S12"]["f2"])
        + (m["AACR"]["balanced"] - base["AACR"]["balanced"])
    )


def _zero_loss(m: dict) -> bool:
    return (
        m["R"]["dropped_tp"] == 0 and m["S12"]["dropped_tp"] == 0
        and m["AACR"]["dropped_hit"] == 0
    )


def _policy_label(policy: dict) -> str:
    parts = []
    if policy.get("drop_codes"):
        parts.append(f"dropCodes={list(policy['drop_codes'])}")
    if policy.get("min_salience", 0.0) > 0:
        parts.append(f"minSalience={policy['min_salience']:g}")
    if policy.get("sal_by_reason"):
        for rc, th in sorted(policy["sal_by_reason"].items()):
            parts.append(f"{rc}<{th:g}")
    if policy.get("max_per_pr") is not None:
        parts.append(f"maxPerPr={policy['max_per_pr']}")
    return " | ".join(parts) if parts else "baseline"


def _fmt_metrics(m: dict) -> str:
    return (
        f"R P{m['R']['precision']:.1f}/R{m['R']['recall']:.1f}/F2 {m['R']['f2']:.1f} "
        f"(TP{m['R']['tp']} FP{m['R']['fp']} dTP{m['R']['dropped_tp']} dFP{m['R']['dropped_fp']}) | "
        f"S12 P{m['S12']['precision']:.1f}/R{m['S12']['recall']:.1f}/F2 {m['S12']['f2']:.1f} "
        f"(dTP{m['S12']['dropped_tp']} dFP{m['S12']['dropped_fp']}) | "
        f"AACR P{m['AACR']['precision']:.1f}/R{m['AACR']['recall']:.1f}/B{m['AACR']['balanced']:.1f} "
        f"(dHit{m['AACR']['dropped_hit']} dGT{m['AACR']['dropped_gt_lost']} gen{m['AACR']['generated']})"
    )


def exact_duplicate_counts(datasets: dict) -> dict:
    out = {}

    for name in ("R", "S12"):
        keys = Counter()
        total = 0
        for row in datasets[name]["rows"]:
            for f in row["findings"]:
                keys[finding_key(f)] += 1
                total += 1
        out[name] = {"findings": total, "duplicate_extra": sum(v - 1 for v in keys.values() if v > 1)}

    keys = Counter()
    for rec in datasets["AACR"]["records"]:
        keys[finding_key(rec)] += 1
    out["AACR"] = {
        "findings": len(datasets["AACR"]["records"]),
        "duplicate_extra": sum(v - 1 for v in keys.values() if v > 1),
    }
    return out


def per_reason_code_stats(datasets: dict, datasets_for_stats: dict | None = None) -> list[dict]:
    """Findings / positive / negative / salience ranges by reasonCode across all three."""
    codes = sorted({
        "none", "duplicate_root_cause", "low_salience", "style_nit", "generic_advice", "out_of_hunk",
    })
    stats: dict[str, dict] = {c: {"reasonCode": c, "findings": 0, "positive": 0, "negative": 0,
                                  "positive_salience": [], "negative_salience": []} for c in codes}

    def add(rc: str, is_positive: bool, sal: float):
        st = stats.setdefault(rc, {"reasonCode": rc, "findings": 0, "positive": 0, "negative": 0,
                                   "positive_salience": [], "negative_salience": []})
        st["findings"] += 1
        if is_positive:
            st["positive"] += 1
            st["positive_salience"].append(round(sal, 4))
        else:
            st["negative"] += 1
            st["negative_salience"].append(round(sal, 4))

    for name in ("R", "S12"):
        for row in datasets[name]["rows"]:
            for fid, (f, v) in enumerate(zip(row["findings"], row["verdicts"])):
                rc = v.get("reasonCode") or "none"
                add(rc, bool(row["labels_by_finding"][fid]["tp"]), effective_salience(f, v))
    for rec in datasets["AACR"]["records"]:
        add(rec["reasonCode"], bool(rec["hit"]),
            rec["salience"] if isinstance(rec["salience"], (int, float)) else _num(rec["confidence"]))
    for st in stats.values():
        st["positive_salience"].sort()
        st["negative_salience"].sort()
    return [stats[c] for c in sorted(stats)]


def bootstrap_delta(datasets: dict, policy: dict, scoring: dict | None = None,
                    reps: int = 2000, seed: int = 20261225) -> dict:
    """Unit-bootstrap (PR/instance) 95% CI for each dataset's primary metric delta."""
    scoring = scoring or DEFAULT_SCORING
    rng = random.Random(seed)

    def crb_rows(ds: dict):
        base_rows, pol_rows = [], []
        cats = cal.PROFILE_CATEGORIES["core"]
        gc = ds["golden_cats"]
        for row in ds["rows"]:
            lf = row["labels_by_finding"]
            items = crb_items(row)
            kept, _ = select_items(items, policy, scoring)
            kept_fids = {it["fid"] for it in kept}

            def row_metrics(fids: set[int]):
                tp = fp = fn = 0
                matched = set()
                for fid in fids:
                    fp += len(lf[fid]["fp"])
                    for t in lf[fid]["tp"]:
                        cat = t.get("category") or gc.get(t.get("golden_comment", ""), "")
                        if cat in cats:
                            matched.add(t.get("golden_comment", ""))
                for g in row["goldens"]:
                    comment = g.get("comment", "")
                    cat = g.get("category") or gc.get(comment, "")
                    if cat in cats and comment not in matched:
                        fn += 1
                return tp + len(matched), fp, fn

            base_rows.append(row_metrics(set(range(len(row["verdicts"])))))
            pol_rows.append(row_metrics(kept_fids))
        return base_rows, pol_rows

    def f2(tp, fp, fn):
        p = tp / (tp + fp) if tp + fp else 0.0
        r = tp / (tp + fn) if tp + fn else 0.0
        return _fbeta(p, r, 2.0) * 100

    out = {}
    for name in ("R", "S12"):
        base_rows, pol_rows = crb_rows(datasets[name])
        deltas = []
        n = len(base_rows)
        for _ in range(reps):
            idxs = [rng.randrange(n) for _ in range(n)]
            bt = sum(base_rows[i][0] for i in idxs)
            bf = sum(base_rows[i][1] for i in idxs)
            bn = sum(base_rows[i][2] for i in idxs)
            pt = sum(pol_rows[i][0] for i in idxs)
            pf_ = sum(pol_rows[i][1] for i in idxs)
            pn = sum(pol_rows[i][2] for i in idxs)
            deltas.append(f2(pt, pf_, pn) - f2(bt, bf, bn))
        deltas.sort()
        out[name] = {
            "metric": "F2",
            "delta_mean": round(sum(deltas) / len(deltas), 2),
            "ci95": [round(deltas[int(0.025 * reps)], 2), round(deltas[int(0.975 * reps) - 1], 2)],
            "p_positive": round(sum(1 for d in deltas if d > 0) / reps, 3),
            "p_negative": round(sum(1 for d in deltas if d < 0) / reps, 3),
        }

    # AACR per-instance bootstrap
    base_units, pol_units = [], []
    for tid, recs in datasets["AACR"]["by_tid"].items():
        exp = datasets["AACR"]["expected_by_tid"][tid]
        items = aacr_items(recs)
        kept, _ = select_items(items, policy, scoring)
        kept_idx = {it["idx"] for it in kept}

        def unit_metrics(idxs):
            gen = hit = 0
            gts: set[int] = set()
            for i in idxs:
                rec = recs[i]
                gen += 1
                hit += int(rec["hit"])
                if rec["hit"]:
                    gts.update(rec["gts"])
            return gen, hit, len(gts), exp

        base_units.append(unit_metrics(range(len(recs))))
        pol_units.append(unit_metrics(kept_idx))

    def bal(gen, hit, gt, exp):
        p = hit / gen if gen else 0.0
        r = gt / exp if exp else 0.0
        return 2 * p * r / (p + r) * 100 if p + r else 0.0

    deltas = []
    n = len(base_units)
    for _ in range(reps):
        idxs = [rng.randrange(n) for _ in range(n)]
        b = [sum(base_units[i][k] for i in idxs) for k in range(4)]
        q = [sum(pol_units[i][k] for i in idxs) for k in range(4)]
        deltas.append(bal(*q) - bal(*b))
    deltas.sort()
    out["AACR"] = {
        "metric": "Balanced",
        "delta_mean": round(sum(deltas) / len(deltas), 2),
        "ci95": [round(deltas[int(0.025 * reps)], 2), round(deltas[int(0.975 * reps) - 1], 2)],
        "p_positive": round(sum(1 for d in deltas if d > 0) / reps, 3),
        "p_negative": round(sum(1 for d in deltas if d < 0) / reps, 3),
    }
    return out


def main() -> None:
    crb_r = cal.load_dataset("official-phase6-refute-r", "tier-recall-phase6-refute")
    crb_s12 = cal.load_dataset("official-phase6-refute-small12", "tier-precision-phase6-refute-small12")
    aacr = load_aacr()
    datasets = {"R": crb_r, "S12": crb_s12, "AACR": aacr}
    print("counts", {
        "R_PRs": len(crb_r["rows"]), "R_findings": sum(len(r["findings"]) for r in crb_r["rows"]),
        "S12_PRs": len(crb_s12["rows"]), "S12_findings": sum(len(r["findings"]) for r in crb_s12["rows"]),
        "AACR_instances": len(aacr["expected_by_tid"]),
        "AACR_instances_with_findings": len(aacr["by_tid"]),
        "AACR_findings": len(aacr["records"]),
    })

    base_policy = _make_policy()
    base = eval_all(datasets, base_policy)
    print("\nBASELINE")
    print(" ", _fmt_metrics(base))
    # sanity-check against calibration module's score_policy
    for name, ds in (("R", crb_r), ("S12", crb_s12)):
        official = cal.score_policy(ds, lambda v: True, "core", 2.0)
        assert base[name]["tp"] == official["tp"] and base[name]["fp"] == official["fp"] \
            and base[name]["fn"] == official["fn"], (name, base[name], official)

    dup_counts = exact_duplicate_counts(datasets)
    print("\nEXACT DEDUP (findingMergeKey = normalized file + line + normalized title)")
    print(" ", dup_counts)

    # Per-reason stats / safe conditional thresholds
    rc_stats = per_reason_code_stats(datasets)
    print("\nPER-REASON SALIENCE STATS")
    for st in rc_stats:
        ps = st["positive_salience"]
        ns = st["negative_salience"]
        print(f"  {st['reasonCode']}: n={st['findings']} pos={st['positive']} neg={st['negative']} "
              f"pos_min={ps[0] if ps else None} neg_range={(ns[0], ns[-1]) if ns else None}")

    safe_by_reason: dict[str, float] = {}
    for st in rc_stats:
        if st["positive_salience"]:
            safe_by_reason[st["reasonCode"]] = st["positive_salience"][0]
        elif st["findings"] > 0:
            # no positive anywhere: unconditional drop is lossless for this code
            safe_by_reason[st["reasonCode"]] = 1.01
    # Drop codes that cannot filter anything when kept at safe threshold
    candidate_safe_by_reason = {}
    for rc, th in safe_by_reason.items():
        pol = _make_policy(sal_by_reason={rc: th})
        m = eval_all(datasets, pol)
        dropped = sum(m[k]["dropped"] for k in ("R", "S12", "AACR"))
        if dropped > 0 and _zero_loss(m):
            candidate_safe_by_reason[rc] = th
    all_safe_policy = _make_policy(sal_by_reason=candidate_safe_by_reason)
    all_safe_metrics = eval_all(datasets, all_safe_policy)
    print("\nSAFE CONDITIONAL BY REASON (min positive salience per code)")
    print("  candidates:", candidate_safe_by_reason)
    print("  combined zero-loss policy:", _policy_label(all_safe_policy))
    print("  ", _fmt_metrics(all_safe_metrics))

    # Pure minSalience sweep
    min_sal_rows = []
    for th in [0.0, 0.15, 0.18, 0.20, 0.21, 0.22, 0.25, 0.28, 0.30, 0.32, 0.35, 0.40]:
        pol = _make_policy(min_salience=th)
        m = eval_all(datasets, pol)
        min_sal_rows.append({"kind": "min_salience", "minSalience": th, "policy": pol,
                             "metrics": m, "score": _delta_score(base, m),
                             "zero_loss": _zero_loss(m)})

    # Unconditional dropReasonCodes sweep (single and all subsets up to 3)
    codes_to_scan = ["duplicate_root_cause", "low_salience", "style_nit", "generic_advice", "out_of_hunk"]
    code_rows = []
    for r in range(0, 4):
        for combo in itertools.combinations(codes_to_scan, r):
            for th in [0.0, 0.15, 0.18, 0.20, 0.22, 0.25, 0.28, 0.30, 0.35, 0.40]:
                pol = _make_policy(drop_codes=combo, min_salience=th)
                m = eval_all(datasets, pol)
                code_rows.append({"kind": "code_min_salience", "policy": pol, "metrics": m,
                                  "score": _delta_score(base, m), "zero_loss": _zero_loss(m)})

    # Conditional rule grid: each code threshold, plus combos of up to 2 codes
    cond_rows = []
    cond_thresholds = [0.0, 0.15, 0.18, 0.20, 0.22, 0.25, 0.28, 0.30, 0.32, 0.35, 0.40, 0.50, 1.01]
    for code in codes_to_scan:
        for th in cond_thresholds:
            pol = _make_policy(sal_by_reason={code: th})
            m = eval_all(datasets, pol)
            cond_rows.append({"kind": "cond_code", "code": code, "salBelow": th,
                              "policy": pol, "metrics": m, "score": _delta_score(base, m),
                              "zero_loss": _zero_loss(m)})
    for code1, code2 in itertools.combinations(codes_to_scan, 2):
        # coarse thresholds per code; skips grid duplicates from .0 and 1.01
        for th1 in [0.20, 0.22, 0.25, 0.30, 0.35]:
            for th2 in [0.20, 0.22, 0.25, 0.30, 0.35]:
                pol = _make_policy(sal_by_reason={code1: th1, code2: th2})
                m = eval_all(datasets, pol)
                cond_rows.append({"kind": "cond_two", "rules": {code1: th1, code2: th2},
                                  "policy": pol, "metrics": m, "score": _delta_score(base, m),
                                  "zero_loss": _zero_loss(m)})

    # maxPerPr grid with baseline, safe conditional, old calibrated, and pure minSal .20/.28
    old_calibrated = _make_policy(drop_codes=("duplicate_root_cause",), min_salience=0.30)
    combos_for_max = {
        "baseline": _make_policy(),
        "safe_by_reason": all_safe_policy,
        "old_calibrated": old_calibrated,
        "min_salience_0.20": _make_policy(min_salience=0.20),
        "min_salience_0.28": _make_policy(min_salience=0.28),
    }
    max_rows = []
    for combo_name, base_pol in combos_for_max.items():
        for n in [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, None]:
            pol = dict(base_pol)
            pol["max_per_pr"] = n
            m = eval_all(datasets, pol)
            max_rows.append({"base": combo_name, "maxPerPr": n, "policy": pol, "metrics": m,
                             "score": _delta_score(base, m), "zero_loss": _zero_loss(m)})

    # Scoring-weight sensitivity under maxPerPr (default no max baseline stays same)
    scoring_rows = []
    for sname, scoring in SCORING_VARIANTS.items():
        for n in [3, 5, 8, 10, 15, None]:
            pol = _make_policy(max_per_pr=n)
            m = eval_all(datasets, pol, scoring)
            scoring_rows.append({"scoring": sname, "maxPerPr": n, "metrics": m,
                                 "score": _delta_score(base, m)})

    # Aggregate rankings for existing config knobs only (drop_codes + minSalience)
    all_existing = min_sal_rows + code_rows
    all_existing.sort(key=lambda r: r["score"], reverse=True)
    zero_loss_existing = sorted([r for r in all_existing if r["zero_loss"]],
                                key=lambda r: r["metrics"]["R"]["dropped_fp"]
                                + r["metrics"]["S12"]["dropped_fp"]
                                + r["metrics"]["AACR"]["dropped"], reverse=True)
    cond_sorted = sorted(cond_rows, key=lambda r: r["score"], reverse=True)
    zero_loss_cond = sorted([r for r in cond_rows if r["zero_loss"]],
                            key=lambda r: r["metrics"]["R"]["dropped_fp"]
                            + r["metrics"]["S12"]["dropped_fp"]
                            + r["metrics"]["AACR"]["dropped"], reverse=True)

    # Candidate policies of interest for report / bootstrap
    candidates = {
        "min_salience_0.20": _make_policy(min_salience=0.20),
        "min_salience_0.22": _make_policy(min_salience=0.22),
        "min_salience_0.25": _make_policy(min_salience=0.25),
        "min_salience_0.28": _make_policy(min_salience=0.28),
        "drop_duplicate": _make_policy(drop_codes=("duplicate_root_cause",)),
        "old_calibrated": old_calibrated,
        "conditional_style_0.25": _make_policy(sal_by_reason={"style_nit": 0.25}),
        "conditional_duplicate_0.30": _make_policy(sal_by_reason={"duplicate_root_cause": 0.30}),
        "safe_by_reason": all_safe_policy,
        "safe_by_reason_plus_max3": {**all_safe_policy, "max_per_pr": 3},
        "safe_by_reason_plus_max5": {**all_safe_policy, "max_per_pr": 5},
    }
    cand_results = {}
    for name, pol in candidates.items():
        m = eval_all(datasets, pol)
        cand_results[name] = {
            "policy": pol,
            "label": _policy_label(pol),
            "metrics": m,
            "score": _delta_score(base, m),
            "zero_loss": _zero_loss(m),
            "bootstrap": bootstrap_delta(datasets, pol, reps=2000),
        }

    # Console summary
    print("\nPURE minSalience")
    for r in min_sal_rows:
        print(f"  minSalience={r['minSalience']:.2f} zeroLoss={r['zero_loss']} {_fmt_metrics(r['metrics'])}")

    print("\nTOP EXISTING KNOBS (dropReasonCodes + minSalience) by sum delta")
    for r in all_existing[:15]:
        print(f"  {r['score']:+.2f} {_policy_label(r['policy'])}: {_fmt_metrics(r['metrics'])}")

    print("\nZERO-LOSS EXISTING KNOBS (dropReasonCodes + minSalience)")
    for r in zero_loss_existing[:10]:
        print(f"  {r['score']:+.2f} {_policy_label(r['policy'])}: {_fmt_metrics(r['metrics'])}")

    print("\nTOP CONDITIONAL RULES")
    for r in cond_sorted[:15]:
        print(f"  {r['score']:+.2f} {_policy_label(r['policy'])}: {_fmt_metrics(r['metrics'])}")

    print("\nZERO-LOSS CONDITIONAL RULES (sorted by findings/FP dropped)")
    for r in zero_loss_cond[:15]:
        print(f"  {r['score']:+.2f} {_policy_label(r['policy'])}: {_fmt_metrics(r['metrics'])}")

    print("\nmaxPerPr (baseline; default scoring)")
    for r in max_rows:
        if r["base"] == "baseline":
            print(f"  N={r['maxPerPr']}: {_fmt_metrics(r['metrics'])}")
    print("\nmaxPerPr (safe_by_reason; default scoring)")
    for r in max_rows:
        if r["base"] == "safe_by_reason":
            print(f"  N={r['maxPerPr']}: {_fmt_metrics(r['metrics'])}")

    print("\nSCORING VARIANTS (maxPerPr=5,8,None)")
    for r in scoring_rows:
        if r["maxPerPr"] in (5, 8, None):
            print(f"  {r['scoring']:20s} N={str(r['maxPerPr']):>4}: {_fmt_metrics(r['metrics'])} score={r['score']:+.2f}")

    print("\nCANDIDATES + BOOTSTRAP")
    for name, cr in cand_results.items():
        bs = cr["bootstrap"]
        print(f"  {name}: zeroLoss={cr['zero_loss']} {_fmt_metrics(cr['metrics'])}")
        print("    boot:", {k: v["delta_mean"] for k, v in bs.items()},
              {k: v["ci95"] for k, v in bs.items()})

    out = {
        "baseline": base,
        "exact_duplicates": dup_counts,
        "reason_code_stats": rc_stats,
        "safe_by_reason_candidates": candidate_safe_by_reason,
        "all_safe_policy": {"label": _policy_label(all_safe_policy), "policy": all_safe_policy,
                            "metrics": all_safe_metrics},
        "top_existing": all_existing[:50],
        "zero_loss_existing": zero_loss_existing,
        "min_salience_grid": min_sal_rows,
        "conditional_grid": cond_rows,
        "top_conditional": cond_sorted[:50],
        "zero_loss_conditional": zero_loss_cond,
        "max_per_pr_grid": max_rows,
        "scoring_variants": scoring_rows,
        "candidates": cand_results,
    }
    out_path = HERE / "20261225-cross-benchmark-selection-calibration.json"
    out_path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\nwrote", out_path)


if __name__ == "__main__":
    main()
