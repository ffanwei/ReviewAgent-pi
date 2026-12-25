#!/usr/bin/env python3
"""Offline P-tier findingSelection calibration under the reviews_eval scope.

Uses the completed AACR P 108 run (2026-12-25 phase6 calibrated) and its
deepseek-v4-pro judge labels:
  - all scope: every pass=true finding in reviews_all.json
  - eval scope: only findings that appear as tips in reviews_eval.json
    (after genericReview suppression + confidence>=0.5 + severity>=P3)

Selection is simulated before the presentation filters (same order as the
product): a finding is counted in eval scope iff it is eval-eligible AND not
dropped by the candidate selection policy.
"""
from __future__ import annotations

import collections
import glob
import itertools
import json
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench" / "reviewAgent-bench"

RUNS = {
    "main": "work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-calibrated-main",
    "small69": "work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-calibrated-small69",
}
CODES = ["duplicate_root_cause", "low_salience", "style_nit", "generic_advice", "none"]


def _match_fg(findings, generated):
    used = set()
    order = []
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


def _match_fv(findings, pass_verdicts):
    pool = list(pass_verdicts)
    out = []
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


def load_records():
    records = []
    expected = 0
    for split, rel in RUNS.items():
        rd = BENCH / rel
        mf = sorted(rd.glob("metrics_*.json"))[-1]
        metrics = json.loads(mf.read_text(encoding="utf-8"))
        assert metrics["ex_info"].get("judge_model") == "deepseek-v4-pro", metrics["ex_info"]
        for ev in metrics["eval_res"]:
            tid = ev["instance_id"]
            generated = ev.get("generated_comments", [])
            expected += len(ev.get("comments", []))
            audit_files = sorted((rd / ".reviewpi" / "tasks" / tid / "audit").glob("*.json"))
            audit = json.loads(audit_files[-1].read_text(encoding="utf-8"))
            findings = audit.get("findings", [])
            pass_verdicts = [
                v for v in (audit.get("verification") or {}).get("verdicts", []) if v.get("pass")
            ]
            verdicts = _match_fv(findings, pass_verdicts)
            order = _match_fg(findings, generated)
            eval_file = rd / ".reviewpi" / "tasks" / tid / "runs" / "reviews_eval.json"
            eval_ids: set[str] = set()
            if eval_file.exists():
                for file in json.loads(eval_file.read_text(encoding="utf-8")):
                    for tip in file.get("reviewTips", []):
                        if tip.get("id"):
                            eval_ids.add(tip["id"])
            for f, v, idx in zip(findings, verdicts, order):
                if idx is None or v is None:
                    raise RuntimeError(f"unmatched finding in {tid}: {f.get('id')}")
                g = generated[idx]
                sal = v.get("salience")
                if not isinstance(sal, (int, float)):
                    sal = f.get("confidence") or 0
                records.append({
                    "split": split,
                    "tid": tid,
                    "id": f.get("id"),
                    "file": f.get("file"),
                    "line": f.get("line"),
                    "title": f.get("title"),
                    "severity": f.get("severity"),
                    "category": f.get("category"),
                    "rule": f.get("rule"),
                    "confidence": f.get("confidence") or 0,
                    "salience": float(sal),
                    "reasonCode": v.get("reasonCode") or "none",
                    "eval_ok": f.get("id") in eval_ids,
                    "hit": bool(g.get("hit_new_gt")),
                    "gts": list(g.get("matched_gt_indices", []) or []),
                })
    return records, expected


def metrics_for(records, expected, rules=None, *, global_min=0.0, drop_codes=(), scope="eval"):
    rules = rules or {}
    drop = set(drop_codes)
    gen = hit = 0
    gts_by_tid = collections.defaultdict(set)
    for r in records:
        if scope == "eval" and not r["eval_ok"]:
            continue
        rc = r["reasonCode"]
        if rc in drop:
            continue
        if r["salience"] < max(global_min, rules.get(rc, 0.0)):
            continue
        gen += 1
        hit += int(r["hit"])
        if r["hit"]:
            gts_by_tid[r["tid"]].update(r["gts"])
    gt = sum(len(s) for s in gts_by_tid.values())
    p = hit / gen if gen else 0.0
    rec = gt / expected if expected else 0.0
    bal = 2 * p * rec / (p + rec) if p + rec else 0.0
    return {
        "gen": gen, "hit": hit, "gt": gt, "expected": expected,
        "precision": round(p * 100, 2), "recall": round(rec * 100, 2),
        "balanced": round(bal * 100, 2),
    }


def main():
    records, expected = load_records()
    eval_recs = [r for r in records if r["eval_ok"]]
    print("records", len(records), "eval_ok", len(eval_recs), "expected", expected)
    base_eval = metrics_for(records, expected, scope="eval")
    base_all = metrics_for(records, expected, scope="all")
    print("EVAL BASELINE", base_eval)
    print("ALL BASELINE", base_all)

    # Existing knobs: unconditional dropReasonCodes subset + global minSalience
    thresholds = [0.0] + [round(i / 100, 2) for i in range(1, 101)]
    existing = []
    for k in range(0, len(CODES) + 1):
        for combo in itertools.combinations(CODES, k):
            for th in thresholds:
                m = metrics_for(records, expected, global_min=th, drop_codes=combo, scope="eval")
                existing.append((m["balanced"], m["precision"], m, combo, th))
    existing.sort(key=lambda z: (z[0], z[1]), reverse=True)
    print("\nTOP EXISTING (eval scope):")
    for b, p, m, combo, th in existing[:12]:
        print(f" B{m['balanced']:.2f} P{m['precision']:.1f} R{m['recall']:.1f} gen{m['gen']} hit{m['hit']} gt{m['gt']} codes={combo} minSal={th}")
    zero = [z for z in existing if z[2]["hit"] == sum(1 for r in eval_recs if r["hit"])]
    # true zero hit loss = eval hit baseline
    base_eval_hit = base_eval["hit"]
    zero = [z for z in existing if z[2]["hit"] == base_eval_hit]
    print("TOP EXISTING ZERO-HIT-LOSS (eval scope):")
    seen = set()
    for b, p, m, combo, th in zero[:10]:
        key = (m["gen"], m["bal" if False else "gt"], tuple(combo), th)
        print(f" B{m['balanced']:.2f} P{m['precision']:.1f} R{m['recall']:.1f} gen{m['gen']} hit{m['hit']} gt{m['gt']} codes={combo} minSal={th}")

    # Conditional per-reason thresholds, exhaustive over eval-eligible findings
    # Build compact bitmask evaluator.
    gt_ids = {}
    for r in eval_recs:
        if r["hit"]:
            for g in r["gts"]:
                gt_ids.setdefault((r["tid"], g), len(gt_ids))
    eval_hit_n = sum(1 for r in eval_recs if r["hit"])
    eval_gen_n = len(eval_recs)
    eval_base_mask = 0
    for key in gt_ids:
        eval_base_mask |= 1 << gt_ids[key]
    # baseline matched gt from eval
    opts = {}
    for code in CODES:
        inds = [i for i, r in enumerate(eval_recs) if r["reasonCode"] == code]
        if not inds:
            opts[code] = [{"th": 0.0, "drop": 0, "dhit": 0, "mask": eval_base_mask if code == "none" else 0}]
            # careful: if code absent, it contributes no hit gts; mask 0 is fine (union across all codes)
            opts[code] = [{"th": 0.0, "drop": 0, "dhit": 0, "mask": 0}]
            continue
        vals = sorted({round(eval_recs[i]["salience"], 4) for i in inds})
        ts = [0.0] + vals + [round(v + 0.0001, 4) for v in vals] + [1.01]
        by_drop = {}
        for th in ts:
            drop = frozenset(i for i in inds if eval_recs[i]["salience"] < th)
            if drop in by_drop:
                continue
            dhit = sum(1 for i in drop if eval_recs[i]["hit"])
            mask = 0
            for i in inds:
                if i in drop or not eval_recs[i]["hit"]:
                    continue
                for g in eval_recs[i]["gts"]:
                    mask |= 1 << gt_ids[(eval_recs[i]["tid"], g)]
            by_drop[drop] = {"th": th, "drop": len(drop), "dhit": dhit, "mask": mask}
        opts[code] = list(by_drop.values())
        print(code, "n", len(inds), "opts", len(opts[code]))
    # sum kept masks: compute all-code baseline mask = union of all kept hits across all codes at baseline
    # iterate all combos
    t0 = time.time()
    best = []
    best_zero = None
    ncombo = 0
    for combo in itertools.product(*[opts[c] for c in CODES]):
        ncombo += 1
        drop = sum(o["drop"] for o in combo)
        dhit = sum(o["dhit"] for o in combo)
        gen = eval_gen_n - drop
        if gen == 0:
            continue
        hit = eval_hit_n - dhit
        mask = 0
        for o in combo:
            mask |= o["mask"]
        gt = mask.bit_count()
        p = hit / gen
        r = gt / expected
        b = 2 * p * r / (p + r) * 100 if p + r else 0.0
        rules = tuple((c, o["th"]) for c, o in zip(CODES, combo))
        item = (b, p * 100, r * 100, gen, hit, gt, dhit, len(gt_ids) - gt, rules)
        if len(best) < 20 or item > best[-1]:
            best.append(item)
            best.sort(reverse=True)
            best = best[:20]
        if dhit == 0 or len(gt_ids) - gt == 0:
            if best_zero is None or item > best_zero:
                best_zero = item
    print("conditional combos", ncombo, "time", round(time.time() - t0, 2))
    print("\nTOP CONDITIONAL (eval scope):")
    for it in best[:20]:
        print(f" B{it[0]:.2f} P{it[1]:.1f} R{it[2]:.1f} gen{it[3]} hit{it[4]} gt{it[5]} dHit{it[6]} dGT{it[7]} {dict(it[8])}")
    print("\nBEST CONDITIONAL ZERO-HIT/GT (eval scope):", best_zero)

    # Also show top candidate(s) under all scope
    top_rules = dict(best[0][8])
    top_rules = {k: v for k, v in top_rules.items() if v > 0}
    print("\nTop rules clean:", top_rules)
    print("Top rules ALL scope:", metrics_for(records, expected, rules=top_rules, scope="all"))
    print("Top rules EVAL scope:", metrics_for(records, expected, rules=top_rules, scope="eval"))
    if best_zero:
        zr = {k: v for k, v in dict(best_zero[8]).items() if v > 0}
        print("Best zero rules clean:", zr)
        print("Best zero ALL scope:", metrics_for(records, expected, rules=zr, scope="all"))
        print("Best zero EVAL scope:", metrics_for(records, expected, rules=zr, scope="eval"))

    out = {
        "baseline_eval": base_eval,
        "baseline_all": base_all,
        "top_existing_eval": [
            {"balanced": z[0], "precision": z[1], "metrics": z[2], "codes": list(z[3]), "minSalience": z[4]}
            for z in existing[:50]
        ],
        "top_conditional_eval": [
            {"balanced": it[0], "precision": it[1], "metrics": {"gen": it[3], "hit": it[4], "gt": it[5],
             "precision": round(it[1], 2), "recall": round(it[2], 2), "balanced": round(it[0], 2)},
             "dropped_hit": it[6], "dropped_gt": it[7], "rules": dict(it[8])}
            for it in best
        ],
        "best_zero_eval": {
            "balanced": best_zero[0], "precision": best_zero[1], "recall": best_zero[2],
            "gen": best_zero[3], "hit": best_zero[4], "gt": best_zero[5],
            "dropped_hit": best_zero[6], "dropped_gt": best_zero[7], "rules": dict(best_zero[8]),
        } if best_zero else None,
    }
    (HERE / "20261225-aacr-p-eval-calibration.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
