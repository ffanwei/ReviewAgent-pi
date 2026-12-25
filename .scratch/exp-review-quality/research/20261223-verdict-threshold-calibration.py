#!/usr/bin/env python3
"""Offline calibration of findingSelection thresholds from persisted Phase-6 verdicts.

Datasets:
  - CRB recall 50 PR (tier-recall-phase6-refute, official-phase6-refute-r)
  - CRB precision small12 (tier-precision-phase6-refute-small12, official-phase6-refute-small12)

Pipeline:
  1. Read audit.verification.verdicts (persisted per candidate) and map pass=true verdicts
     to exported findings (findings preserve pass=true verdict order).
  2. Map official step-2 extracted candidate texts back to findings via order-preserving
     sequence alignment (lexical similarity incl. code tokens; handles split/merged/skipped
     comments because extraction was done per-PR on concatenated comments).
  3. Attach official judge TP/FP labels (exact candidate text match) and simulate
     minSalience / confidence / reasonCode / severity / maxPerPr policies under official
     CRB profile scoring (strict/core/all, beta=2) by removing dropped findings' TP/FP
     candidates and turning lost unique golden matches into FN.
  4. Emit a JSON + Markdown summary for calibration decisions.

This is offline: no model/API calls.
"""
from __future__ import annotations

import argparse
import glob
import json
import math
import os
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

# In-tree harness location; override with REVIEW_BENCH_ROOT to point at an old/external checkout.
ROOT = Path(__file__).resolve().parents[3]
BENCH = Path(os.environ.get("REVIEW_BENCH_ROOT", str(ROOT / "bench" / "reviewAgent-bench")))
PROFILE_CATEGORIES = {
    "strict": frozenset({"bug", "security", "concurrency", "data", "api"}),
    "core": frozenset({"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect"}),
    "all": frozenset({
        "bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect",
        "style", "speculative",
    }),
}

CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
LATIN_RE = re.compile(r"[A-Za-z_$][A-Za-z0-9_$.\-]*|\d+")


def _tokens(text: str) -> tuple[set[str], set[str]]:
    s = unicodedata.normalize("NFKC", text or "")
    latin: set[str] = set()
    for word in LATIN_RE.findall(s):
        word = word.strip(".-")
        if len(word) < 2:
            continue
        latin.add(word.lower())
        for part in re.split(r"[._\-]+|(?<=[a-z0-9])(?=[A-Z])", word):
            part = part.lower()
            if len(part) >= 3:
                latin.add(part)
    cjk: set[str] = set()
    for seg in CJK_RE.findall(s):
        for i in range(len(seg) - 1):
            cjk.add(seg[i:i + 2])
    return latin, cjk


def similarity(a: str, b: str) -> float:
    la, ca = _tokens(a)
    lb, cb = _tokens(b)
    # Code identifiers are the strongest cross-lingual signal; CJK bigrams cover Chinese paraphrase.
    if la and lb:
        inter_l = len(la & lb)
        dice_l = 2 * inter_l / (len(la) + len(lb))
    else:
        dice_l = 0.0
    if ca and cb:
        inter_c = len(ca & cb)
        dice_c = 2 * inter_c / (len(ca) + len(cb))
    else:
        dice_c = 0.0
    if la and lb and ca and cb:
        return 0.65 * dice_l + 0.35 * dice_c
    if la and lb:
        return dice_l
    return dice_c


def finding_judge_text(f: dict) -> str:
    tips = (f.get("tips") or {}).get("review") if isinstance(f.get("tips"), dict) else ""
    return "\n".join(x for x in (f.get("title", ""), f.get("description", ""), tips or "") if x)


def align_candidates(cands: list[str], findings: list[dict]) -> tuple[list[int | None], list[list[float]]]:
    """Monotonic sequence alignment: every candidate may map to one finding; findings may get 0..n."""
    C, F = len(cands), len(findings)
    texts = [finding_judge_text(f) for f in findings]
    S = [[similarity(c, t) for t in texts] for c in cands]
    dp = [[0.0] * (F + 1) for _ in range(C + 1)]
    bt: list[list[tuple | None]] = [[None] * (F + 1) for _ in range(C + 1)]
    for i in range(1, C + 1):
        bt[i][0] = ("drop", i - 1, 0, 0)
    for j in range(1, F + 1):
        bt[0][j] = ("skip", 0, j - 1, 0)
    for i in range(1, C + 1):
        for j in range(1, F + 1):
            best = dp[i][j - 1]
            choice = ("skip", i, j - 1, 0)
            if dp[i - 1][j] > best:
                best = dp[i - 1][j]
                choice = ("drop", i - 1, j, 0)
            sc = dp[i - 1][j - 1] + S[i - 1][j - 1]
            if sc > best:
                best = sc
                choice = ("assign", i - 1, j - 1, j - 1)
            sc2 = dp[i - 1][j] + S[i - 1][j - 1]
            if sc2 > best:
                best = sc2
                choice = ("assign", i - 1, j - 1, j)
            dp[i][j] = best
            bt[i][j] = choice
    mapping: list[int | None] = [None] * C
    i, j = C, F
    while i > 0 or j > 0:
        if i == 0:
            j -= 1
            continue
        if j == 0:
            i -= 1
            continue
        choice = bt[i][j]
        assert choice is not None
        typ, pi, pj, nj = choice
        if typ == "assign":
            mapping[pi] = pj
            i, j = pi, nj
        elif typ == "skip":
            j = pj
        else:
            i = pi
    return mapping, S


def load_golden_categories(stage_dir: Path) -> dict[str, str]:
    lookup: dict[str, str] = {}
    gdir = stage_dir / "golden_comments"
    for path in sorted(gdir.glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        for entry in data if isinstance(data, list) else []:
            for gc in entry.get("comments", []):
                comment = gc.get("comment", "")
                cat = gc.get("category", "")
                if comment and cat:
                    lookup[comment] = cat
    return lookup


def load_dataset(stage: str, arm: str) -> dict:
    stage_dir = BENCH / "work" / stage
    stage_results = stage_dir / "results" / "deepseek-v4-pro"
    candidates = json.loads((stage_results / "candidates.json").read_text(encoding="utf-8"))
    evaluations = json.loads((stage_results / "evaluations.json").read_text(encoding="utf-8"))
    benchmark = json.loads((stage_dir / "results" / "benchmark_data.json").read_text(encoding="utf-8"))
    golden_cats = load_golden_categories(stage_dir)
    runs_root = BENCH / "work" / "arms" / arm / "runs"
    result_url_by_tid: dict[str, str] = {}
    for path in glob.glob(str(BENCH / "work" / "arms" / arm / "results" / "*.json")):
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        result_url_by_tid[Path(path).stem] = payload.get("url", "")
    tid_by_url = {url: tid for tid, url in result_url_by_tid.items() if url}

    rows = []
    missing_eval = 0
    for url, ev_entry in evaluations.items():
        tid = tid_by_url.get(url)
        if tid is None:
            missing_eval += 1
            continue
        audit_files = sorted(glob.glob(str(runs_root / tid / "audit" / "*.json")))
        if not audit_files:
            missing_eval += 1
            continue
        audit = json.loads(Path(audit_files[-1]).read_text(encoding="utf-8"))
        findings = audit.get("findings", [])
        verdicts = audit.get("verification", {}).get("verdicts", [])
        pass_verdicts_raw = [v for v in verdicts if v.get("pass")]
        if len(pass_verdicts_raw) < len(findings):
            raise RuntimeError(f"{tid}: pass verdicts {len(pass_verdicts_raw)} < findings {len(findings)}")
        # Findings may be re-ordered after verification; match each finding to a pass verdict by content key.
        def _vkey(obj: dict) -> tuple:
            return (
                obj.get("title"), obj.get("file"), obj.get("line"),
                obj.get("severity"), obj.get("category"), obj.get("rule"),
                obj.get("confidence"),
            )
        pool: dict[tuple, list[dict]] = defaultdict(list)
        for v in pass_verdicts_raw:
            pool[_vkey(v)].append(v)
        pass_verdicts = []
        for f in findings:
            key = _vkey(f)
            if not pool.get(key):
                raise RuntimeError(f"{tid}: no pass verdict for finding {f.get('id')} {f.get('title')}")
            pass_verdicts.append(pool[key].pop(0))
        ctexts = [x["text"] for x in candidates.get(url, {}).get("review-pi", [])]
        mapping, scores = align_candidates(ctexts, findings)
        ev = ev_entry["review-pi"]
        tp_entries = ev.get("true_positives", [])
        fp_entries = ev.get("false_positives", [])
        text_to_cidx: dict[str, list[int]] = defaultdict(list)
        for idx, text in enumerate(ctexts):
            text_to_cidx[text].append(idx)
        labels_by_finding: dict[int, dict] = defaultdict(lambda: {"tp": [], "fp": []})
        unmapped_tp = 0
        unmapped_fp = 0
        for t in tp_entries:
            matched = False
            for idx in text_to_cidx.get(t.get("matched_candidate", ""), []):
                fid = mapping[idx]
                if fid is None:
                    continue
                labels_by_finding[fid]["tp"].append(t)
                matched = True
            if not matched:
                unmapped_tp += 1
        for p in fp_entries:
            matched = False
            for idx in text_to_cidx.get(p.get("candidate", ""), []):
                fid = mapping[idx]
                if fid is None:
                    continue
                labels_by_finding[fid]["fp"].append(p)
                matched = True
            if not matched:
                unmapped_fp += 1
        # Candidate-level labels directly from extracted candidate list (for precision denominator sanity)
        rows.append({
            "url": url,
            "tid": tid,
            "pr": url.rstrip("/").split("/")[-1] if "/pull/" not in url else url.rstrip("/").split("/")[-1],
            "findings": findings,
            "verdicts": pass_verdicts,
            "candidates": ctexts,
            "mapping": mapping,
            "similarity": scores,
            "eval": ev,
            "labels_by_finding": labels_by_finding,
            "goldens": benchmark.get(url, {}).get("golden_comments", []),
            "unmapped_tp": unmapped_tp,
            "unmapped_fp": unmapped_fp,
        })
    return {
        "stage": stage,
        "arm": arm,
        "rows": rows,
        "golden_cats": golden_cats,
        "missing_eval": missing_eval,
    }


def fbeta(p: float, r: float, beta: float) -> float:
    b2 = beta * beta
    denom = b2 * p + r
    return (1 + b2) * p * r / denom if denom > 0 else 0.0


def score_policy(dataset: dict, keep_fn, profile: str = "core", beta: float = 2.0) -> dict:
    """Simulate dropping findings where keep_fn(verdict)->False under official profile scoring."""
    cats = PROFILE_CATEGORIES[profile]
    golden_cats = dataset["golden_cats"]
    tp = fp = fn = kept_findings = dropped_findings = 0
    dropped_tp = dropped_fp = 0
    for row in dataset["rows"]:
        ev = row["eval"]
        lf = row["labels_by_finding"]
        dropped_fids = {i for i, v in enumerate(row["verdicts"]) if not keep_fn(v)}
        kept_findings += len(row["verdicts"]) - len(dropped_fids)
        dropped_findings += len(dropped_fids)
        # FP: each false_positive list item counted once; remove entries attached to dropped findings.
        kept_fp = 0
        for fid in range(len(row["verdicts"])):
            if fid in dropped_fids:
                dropped_fp += len(lf[fid]["fp"])
            else:
                kept_fp += len(lf[fid]["fp"])
        fp += kept_fp
        # TP entries unique per golden comment; drop entries attached to dropped findings.
        matched_goldens: set[str] = set()
        for fid in range(len(row["verdicts"])):
            if fid in dropped_fids:
                dropped_tp += sum(1 for t in lf[fid]["tp"]
                                  if (t.get("category") or golden_cats.get(t.get("golden_comment", ""), "")) in cats)
                continue
            for t in lf[fid]["tp"]:
                cat = t.get("category") or golden_cats.get(t.get("golden_comment", ""), "")
                if cat in cats:
                    matched_goldens.add(t.get("golden_comment", ""))
        tp += len(matched_goldens)
        # FN: all golden comments in profile not matched by any retained TP candidate.
        for gc in row["goldens"]:
            comment = gc.get("comment", "")
            cat = gc.get("category") or golden_cats.get(comment, "")
            if cat in cats and comment not in matched_goldens:
                fn += 1
        # Emit metrics keys used by official score_tools: tp/fp/fn
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return {
        "precision": round(p * 100, 1), "recall": round(r * 100, 1),
        "f1": round(fbeta(p, r, 1.0) * 100, 1), "f2": round(fbeta(p, r, beta) * 100, 1),
        "tp": tp, "fp": fp, "fn": fn, "dropped": dropped_findings,
        "dropped_tp": dropped_tp, "dropped_fp": dropped_fp, "kept": kept_findings,
    }


def summarize_dataset(dataset: dict) -> dict:
    cats = dataset["golden_cats"]
    total_findings = sum(len(r["verdicts"]) for r in dataset["rows"])
    total_cands = sum(len(r["candidates"]) for r in dataset["rows"])
    unmapped_tp = sum(r["unmapped_tp"] for r in dataset["rows"])
    unmapped_fp = sum(r["unmapped_fp"] for r in dataset["rows"])
    return {
        "stage": dataset["stage"], "arm": dataset["arm"],
        "prs": len(dataset["rows"]), "missing_eval": dataset["missing_eval"],
        "findings_pass_true": total_findings, "extracted_candidates": total_cands,
        "unmapped_tp": unmapped_tp, "unmapped_fp": unmapped_fp,
        "baseline_all": score_policy(dataset, lambda v: True, "all"),
        "baseline_core": score_policy(dataset, lambda v: True, "core"),
        "baseline_strict": score_policy(dataset, lambda v: True, "strict"),
    }


REASON_CODES = ["duplicate_root_cause", "low_salience", "style_nit", "generic_advice"]
SALIENCE_THRESHOLDS = [0.0, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6]
CONFIDENCE_THRESHOLDS = [0.0, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85]


def policy_metrics(dataset: dict, *, min_salience: float = 0.0, drop_codes: tuple[str, ...] = (),
                   min_confidence: float = 0.0, profile: str = "core", beta: float = 2.0) -> dict:
    codes = set(drop_codes)
    def keep(v: dict) -> bool:
        if (v.get("reasonCode") or "none") in codes:
            return False
        sal = v.get("salience")
        if not isinstance(sal, (int, float)):
            sal = v.get("confidence", 0)
        if sal < min_salience:
            return False
        conf = v.get("confidence")
        if isinstance(conf, (int, float)) and conf < min_confidence:
            return False
        return True
    return score_policy(dataset, keep, profile, beta)


def reason_code_table(dataset: dict) -> list[dict]:
    stats: dict[str, dict] = {}
    for row in dataset["rows"]:
        for fid, v in enumerate(row["verdicts"]):
            rc = v.get("reasonCode") or "none"
            st = stats.setdefault(rc, {"reasonCode": rc, "findings": 0, "tp_findings": 0, "fp_findings": 0,
                                       "tp_entries": 0, "fp_entries": 0, "unlabeled": 0})
            st["findings"] += 1
            lb = row["labels_by_finding"][fid]
            if lb["tp"]:
                st["tp_findings"] += 1
            if lb["fp"]:
                st["fp_findings"] += 1
            if not lb["tp"] and not lb["fp"]:
                st["unlabeled"] += 1
            st["tp_entries"] += len(lb["tp"])
            st["fp_entries"] += len(lb["fp"])
    return sorted(stats.values(), key=lambda x: -x["findings"])


def salience_bins(dataset: dict, bins: list[float]) -> list[dict]:
    out = []
    for i, lo in enumerate(bins):
        hi = bins[i + 1] if i + 1 < len(bins) else 1.01
        rec = {"lo": lo, "hi": hi, "findings": 0, "tp_findings": 0, "fp_findings": 0,
               "tp_entries": 0, "fp_entries": 0}
        for row in dataset["rows"]:
            for fid, v in enumerate(row["verdicts"]):
                sal = v.get("salience", 0)
                if lo <= sal < hi:
                    lb = row["labels_by_finding"][fid]
                    rec["findings"] += 1
                    rec["tp_findings"] += bool(lb["tp"])
                    rec["fp_findings"] += bool(lb["fp"])
                    rec["tp_entries"] += len(lb["tp"])
                    rec["fp_entries"] += len(lb["fp"])
        out.append(rec)
    return out


def confidence_bins(dataset: dict, bins: list[float]) -> list[dict]:
    out = []
    for i, lo in enumerate(bins):
        hi = bins[i + 1] if i + 1 < len(bins) else 1.01
        rec = {"lo": lo, "hi": hi, "findings": 0, "tp_entries": 0, "fp_entries": 0}
        for row in dataset["rows"]:
            for fid, v in enumerate(row["verdicts"]):
                conf = v.get("confidence", 0)
                if lo <= conf < hi:
                    lb = row["labels_by_finding"][fid]
                    rec["findings"] += 1
                    rec["tp_entries"] += len(lb["tp"])
                    rec["fp_entries"] += len(lb["fp"])
        out.append(rec)
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="")
    args = parser.parse_args()
    datasets = {
        "R": load_dataset("official-phase6-refute-r", "tier-recall-phase6-refute"),
        "S12": load_dataset("official-phase6-refute-small12", "tier-precision-phase6-refute-small12"),
    }
    out: dict = {"datasets": {}, "grids": {}}
    for name, ds in datasets.items():
        summary = summarize_dataset(ds)
        ds_out = {
            **summary,
            "reasonCodes": reason_code_table(ds),
            "salienceBins": salience_bins(ds, [0.0, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7, 1.0]),
            "confidenceBins": confidence_bins(ds, [0.0, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 1.0]),
        }
        out["datasets"][name] = ds_out

    # Grid: reasonCode subsets x salience thresholds (core profile).
    from itertools import combinations
    code_combos: list[tuple[str, ...]] = [()]
    for k in range(1, len(REASON_CODES) + 1):
        code_combos.extend(combinations(REASON_CODES, k))
    grid_rows = []
    for combo in code_combos:
        for th in SALIENCE_THRESHOLDS:
            row = {"codes": list(combo), "minSalience": th}
            for name, ds in datasets.items():
                row[name] = policy_metrics(ds, min_salience=th, drop_codes=combo, profile="core")
            grid_rows.append(row)
    out["grids"]["core_reason_salience"] = grid_rows

    # Individual reason code unconditional drops vs baseline.
    rc_rows = []
    for combo in code_combos:
        row = {"codes": list(combo)}
        for name, ds in datasets.items():
            row[name] = policy_metrics(ds, drop_codes=combo, profile="core")
        rc_rows.append(row)
    out["grids"]["reason_codes_only"] = rc_rows

    # Confidence threshold scans alone and combined with salience/reason codes.
    conf_rows = []
    for th in CONFIDENCE_THRESHOLDS:
        row = {"minConfidence": th}
        for name, ds in datasets.items():
            row[name] = policy_metrics(ds, min_confidence=th, profile="core")
        conf_rows.append(row)
    out["grids"]["confidence_only"] = conf_rows

    # Selected policies across profiles.
    candidates = {
        "baseline": dict(),
        "dup": dict(drop_codes=("duplicate_root_cause",)),
        "dup_sal030": dict(drop_codes=("duplicate_root_cause",), min_salience=0.30),
        "dup_sal035": dict(drop_codes=("duplicate_root_cause",), min_salience=0.35),
        "sal030": dict(min_salience=0.30),
        "sal035": dict(min_salience=0.35),
        "dup_low_sal030": dict(drop_codes=("duplicate_root_cause", "low_salience"), min_salience=0.30),
        "dup_low_sal035": dict(drop_codes=("duplicate_root_cause", "low_salience"), min_salience=0.35),
        "dup_style_sal030": dict(drop_codes=("duplicate_root_cause", "style_nit"), min_salience=0.30),
        "dup_generic_sal030": dict(drop_codes=("duplicate_root_cause", "generic_advice"), min_salience=0.30),
        "old_default_style_generic": dict(drop_codes=("generic_advice", "style_nit")),
    }
    profiles = {}
    for cname, kwargs in candidates.items():
        entry = {}
        for name, ds in datasets.items():
            entry[name] = {p: policy_metrics(ds, profile=p, **kwargs) for p in ("strict", "core", "all")}
        profiles[cname] = entry
    out["policies"] = profiles

    # Best policies under core profile: max F2 per dataset and robust across both.
    def best_by(ds_name: str, key: str, top: int = 10):
        return sorted(grid_rows, key=lambda r: (r[ds_name][key], r[ds_name]["precision"]), reverse=True)[:top]
    out["best_f2_R"] = best_by("R", "f2")
    out["best_f2_S12"] = best_by("S12", "f2")
    out["best_precision_R"] = sorted(grid_rows, key=lambda r: (r["R"]["precision"], r["R"]["f2"]), reverse=True)[:10]
    out["best_precision_S12"] = sorted(grid_rows, key=lambda r: (r["S12"]["precision"], r["S12"]["f2"]), reverse=True)[:10]
    # Pareto on R: maximize F2 subject to dropped_tp <= 5/8/10 etc
    for limit in (3, 5, 8, 10, 12):
        out[f"R_best_f2_dropped_tp_le_{limit}"] = sorted(
            [r for r in grid_rows if r["R"]["dropped_tp"] <= limit],
            key=lambda r: r["R"]["f2"], reverse=True)[:5]
        out[f"S12_best_f2_dropped_tp_le_{limit}"] = sorted(
            [r for r in grid_rows if r["S12"]["dropped_tp"] <= limit],
            key=lambda r: r["S12"]["f2"], reverse=True)[:5]

    if args.out:
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    # Console highlights
    print("== baseline ==")
    for name in datasets:
        print(name, out["datasets"][name]["baseline_core"])
    print("== selected policies (core) ==")
    for cname, entry in profiles.items():
        print(cname)
        for name in datasets:
            m = entry[name]["core"]
            print(f"  {name}: P={m['precision']} R={m['recall']} F1={m['f1']} F2={m['f2']} TP={m['tp']} FP={m['fp']} drop={m['dropped']} dTP={m['dropped_tp']} dFP={m['dropped_fp']}")
    print("== reason codes only ==")
    for row in rc_rows:
        if len(row["codes"]) <= 1:
            print(row["codes"], "R", {k: row["R"][k] for k in ("precision","recall","f2","tp","fp","dropped","dropped_tp")},
                  "S12", {k: row["S12"][k] for k in ("precision","recall","f2","tp","fp","dropped","dropped_tp")})
    print("== best R F2 ==")
    for r in out["best_f2_R"][:8]:
        print(r["codes"], r["minSalience"], "R", {k:r["R"][k] for k in ("precision","recall","f2","dropped_tp","dropped_fp")}, "S12", {k:r["S12"][k] for k in ("precision","recall","f2","dropped_tp","dropped_fp")})
    print("== best S12 F2 ==")
    for r in out["best_f2_S12"][:8]:
        print(r["codes"], r["minSalience"], "R", {k:r["R"][k] for k in ("precision","recall","f2","dropped_tp","dropped_fp")}, "S12", {k:r["S12"][k] for k in ("precision","recall","f2","dropped_tp","dropped_fp")})
    print("== confidence only ==")
    for row in conf_rows:
        print(row["minConfidence"], "R", {k:row["R"][k] for k in ("precision","recall","f2","dropped_tp","dropped_fp")}, "S12", {k:row["S12"][k] for k in ("precision","recall","f2","dropped_tp","dropped_fp")})


if __name__ == "__main__":
    main()
