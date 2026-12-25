#!/usr/bin/env python3
"""Offline robustness checks for calibrated findingSelection thresholds.

Uses persisted Phase-6 verdicts + official labels via the calibration module.
No model/API calls.

Checks (core profile, beta=2):
  - PR-level paired bootstrap (resample PRs with replacement, 5000 reps) of
    precision / recall / F2 deltas vs baseline for candidate policies.
  - Leave-one-PR-out (LOO) deltas: min / max / fraction of PR removals where
    the policy still improves F2 / precision / keeps recall.
  - Threshold plateau around minSalience 0.20..0.40 (with duplicate_root_cause).
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
CAL_PATH = HERE / "20261223-verdict-threshold-calibration.py"
spec = importlib.util.spec_from_file_location("cal", CAL_PATH)
cal = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(cal)

POLICIES = {
    "baseline": dict(),
    "dup": dict(drop_codes=("duplicate_root_cause",)),
    "dup_sal025": dict(drop_codes=("duplicate_root_cause",), min_salience=0.25),
    "dup_sal030": dict(drop_codes=("duplicate_root_cause",), min_salience=0.30),
    "dup_sal035": dict(drop_codes=("duplicate_root_cause",), min_salience=0.35),
    "dup_sal040": dict(drop_codes=("duplicate_root_cause",), min_salience=0.40),
    "dup_style_sal030": dict(drop_codes=("duplicate_root_cause", "style_nit"), min_salience=0.30),
}
THRESHOLDS = [0.20, 0.25, 0.30, 0.35, 0.40]
PROFILE = "core"


def metrics_from_counts(tp: int, fp: int, fn: int, beta: float = 2.0) -> dict:
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return {
        "precision": p * 100,
        "recall": r * 100,
        "f1": cal.fbeta(p, r, 1.0) * 100,
        "f2": cal.fbeta(p, r, beta) * 100,
        "tp": tp, "fp": fp, "fn": fn,
    }


def row_counts_for_policy(dataset: dict, **kwargs) -> list[tuple[int, int, int]]:
    """Per-row (tp, fp, fn) under a policy (core profile)."""
    codes = set(kwargs.get("drop_codes", ()))
    min_sal = kwargs.get("min_salience", 0.0)
    min_conf = kwargs.get("min_confidence", 0.0)

    def keep(v: dict) -> bool:
        if (v.get("reasonCode") or "none") in codes:
            return False
        sal = v.get("salience")
        if not isinstance(sal, (int, float)):
            sal = v.get("confidence", 0)
        if sal < min_sal:
            return False
        conf = v.get("confidence")
        if isinstance(conf, (int, float)) and conf < min_conf:
            return False
        return True

    cats = cal.PROFILE_CATEGORIES[PROFILE]
    golden_cats = dataset["golden_cats"]
    per_row = []
    for row in dataset["rows"]:
        lf = row["labels_by_finding"]
        dropped_fids = {i for i, v in enumerate(row["verdicts"]) if not keep(v)}
        fp = 0
        matched: set[str] = set()
        for fid in range(len(row["verdicts"])):
            if fid in dropped_fids:
                continue
            fp += len(lf[fid]["fp"])
            for t in lf[fid]["tp"]:
                cat = t.get("category") or golden_cats.get(t.get("golden_comment", ""), "")
                if cat in cats:
                    matched.add(t.get("golden_comment", ""))
        fn = 0
        for gc in row["goldens"]:
            comment = gc.get("comment", "")
            cat = gc.get("category") or golden_cats.get(comment, "")
            if cat in cats and comment not in matched:
                fn += 1
        per_row.append((len(matched), fp, fn))
    return per_row


def aggregate(counts: list[tuple[int, int, int]], indices: list[int] | None = None) -> tuple[int, int, int]:
    tp = fp = fn = 0
    if indices is None:
        indices = list(range(len(counts)))
    for i in indices:
        a, b, c = counts[i]
        tp += a
        fp += b
        fn += c
    return tp, fp, fn


def deltas(base_m: dict, exp_m: dict) -> dict:
    return {
        "dP": round(exp_m["precision"] - base_m["precision"], 2),
        "dR": round(exp_m["recall"] - base_m["recall"], 2),
        "dF1": round(exp_m["f1"] - base_m["f1"], 2),
        "dF2": round(exp_m["f2"] - base_m["f2"], 2),
    }


def quantile(vals: list[float], q: float) -> float:
    s = sorted(vals)
    if not s:
        return 0.0
    pos = q * (len(s) - 1)
    lo = int(pos)
    hi = min(lo + 1, len(s) - 1)
    frac = pos - lo
    return s[lo] * (1 - frac) + s[hi] * frac


def analyze_dataset(name: str, ds: dict, reps: int = 5000, seed: int = 20261225) -> dict:
    n = len(ds["rows"])
    row_counts = {pname: row_counts_for_policy(ds, **kwargs) for pname, kwargs in POLICIES.items()}
    baseline_counts = row_counts["baseline"]
    base_full = metrics_from_counts(*aggregate(baseline_counts))
    rng = random.Random(seed + (1 if name == "S12" else 0))

    # Point estimates and LOO.
    out_policies = {}
    for pname, counts in row_counts.items():
        full = metrics_from_counts(*aggregate(counts))
        loo_deltas = []
        for left in range(n):
            idx = [i for i in range(n) if i != left]
            bm = metrics_from_counts(*aggregate(baseline_counts, idx))
            em = metrics_from_counts(*aggregate(counts, idx))
            loo_deltas.append(deltas(bm, em))
        out_policies[pname] = {
            "point": {k: round(v, 2) if isinstance(v, float) else v for k, v in full.items()},
            "delta": deltas(base_full, full),
            "loo": {
                "dP_min": round(min(x["dP"] for x in loo_deltas), 2),
                "dP_max": round(max(x["dP"] for x in loo_deltas), 2),
                "dF2_min": round(min(x["dF2"] for x in loo_deltas), 2),
                "dF2_max": round(max(x["dF2"] for x in loo_deltas), 2),
                "dR_min": round(min(x["dR"] for x in loo_deltas), 2),
                "dF2_positive_frac": round(sum(1 for x in loo_deltas if x["dF2"] > 0) / n, 3),
                "dP_positive_frac": round(sum(1 for x in loo_deltas if x["dP"] > 0) / n, 3),
                "dR_nonneg_frac": round(sum(1 for x in loo_deltas if x["dR"] >= -1e-9) / n, 3),
            },
            "bootstrap": {"dP": [], "dR": [], "dF1": [], "dF2": []},
        }

    # Paired PR bootstrap.
    for _ in range(reps):
        idx = [rng.randrange(n) for _ in range(n)]
        bm = metrics_from_counts(*aggregate(baseline_counts, idx))
        for pname, counts in row_counts.items():
            if pname == "baseline":
                continue
            em = metrics_from_counts(*aggregate(counts, idx))
            dd = deltas(bm, em)
            boot = out_policies[pname]["bootstrap"]
            for k in ("dP", "dR", "dF1", "dF2"):
                boot[k].append(dd[k])

    for pname, entry in out_policies.items():
        boot = entry["bootstrap"]
        if pname == "baseline":
            entry["bootstrap"] = None
            continue
        summary = {}
        for k in ("dP", "dR", "dF1", "dF2"):
            vals = boot[k]
            summary[k] = {
                "mean": round(sum(vals) / len(vals), 2),
                "lo95": round(quantile(vals, 0.025), 2),
                "hi95": round(quantile(vals, 0.975), 2),
                "prob_gt_0": round(sum(1 for v in vals if v > 0) / len(vals), 3),
            }
        entry["bootstrap"] = summary

    # Threshold plateau with duplicate_root_cause.
    plateau = []
    threshold_counts = {}
    for th in THRESHOLDS:
        threshold_counts[th] = row_counts_for_policy(ds, drop_codes=("duplicate_root_cause",), min_salience=th)
        m = metrics_from_counts(*aggregate(threshold_counts[th]))
        plateau.append({
            "minSalience": th,
            "point": {k: round(v, 2) if isinstance(v, float) else v for k, v in m.items()},
            "delta": deltas(base_full, m),
        })
    # bootstrap CI for each plateau threshold vs baseline
    for entry in plateau:
        th = entry["minSalience"]
        vals_p, vals_r, vals_f2 = [], [], []
        for _ in range(reps):
            idx = [rng.randrange(n) for _ in range(n)]
            bm = metrics_from_counts(*aggregate(baseline_counts, idx))
            em = metrics_from_counts(*aggregate(threshold_counts[th], idx))
            dd = deltas(bm, em)
            vals_p.append(dd["dP"]); vals_r.append(dd["dR"]); vals_f2.append(dd["dF2"])
        entry["bootstrap"] = {
            "dP": {"mean": round(sum(vals_p) / reps, 2), "lo95": round(quantile(vals_p, 0.025), 2),
                   "hi95": round(quantile(vals_p, 0.975), 2), "prob_gt_0": round(sum(1 for v in vals_p if v > 0) / reps, 3)},
            "dR": {"mean": round(sum(vals_r) / reps, 2), "lo95": round(quantile(vals_r, 0.025), 2),
                   "hi95": round(quantile(vals_r, 0.975), 2), "prob_gt_0": round(sum(1 for v in vals_r if v > 0) / reps, 3)},
            "dF2": {"mean": round(sum(vals_f2) / reps, 2), "lo95": round(quantile(vals_f2, 0.025), 2),
                    "hi95": round(quantile(vals_f2, 0.975), 2), "prob_gt_0": round(sum(1 for v in vals_f2 if v > 0) / reps, 3)},
        }

    return {
        "dataset": name,
        "prs": n,
        "reps": reps,
        "baseline": {k: round(v, 2) if isinstance(v, float) else v for k, v in base_full.items()},
        "policies": out_policies,
        "plateau": plateau,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="")
    ap.add_argument("--reps", type=int, default=5000)
    args = ap.parse_args()
    datasets = {
        "R": cal.load_dataset("official-phase6-refute-r", "tier-recall-phase6-refute"),
        "S12": cal.load_dataset("official-phase6-refute-small12", "tier-precision-phase6-refute-small12"),
    }
    result = {}
    for name, ds in datasets.items():
        res = analyze_dataset(name, ds, reps=args.reps)
        result[name] = res
        print(f"\n=== {name} ({res['prs']} PRs, baseline {res['baseline']}) ===")
        for pname in ("dup", "dup_sal025", "dup_sal030", "dup_sal035", "dup_sal040", "dup_style_sal030"):
            e = res["policies"][pname]
            b = e["bootstrap"]
            print(f"{pname}: point dP={e['delta']['dP']} dR={e['delta']['dR']} dF2={e['delta']['dF2']} "
                  f"| boot dP {b['dP']['mean']} [{b['dP']['lo95']},{b['dP']['hi95']}] P>0={b['dP']['prob_gt_0']} "
                  f"dR {b['dR']['mean']} [{b['dR']['lo95']},{b['dR']['hi95']}] "
                  f"dF2 {b['dF2']['mean']} [{b['dF2']['lo95']},{b['dF2']['hi95']}] P>0={b['dF2']['prob_gt_0']} "
                  f"| LOO dF2 [{e['loo']['dF2_min']},{e['loo']['dF2_max']}] pos={e['loo']['dF2_positive_frac']} "
                  f"dP pos={e['loo']['dP_positive_frac']} dR>=0={e['loo']['dR_nonneg_frac']}")
        print("plateau (duplicate_root_cause):")
        for e in res["plateau"]:
            b = e["bootstrap"]
            print(f"  th={e['minSalience']:.2f} P={e['point']['precision']} R={e['point']['recall']} F2={e['point']['f2']} "
                  f"dP={e['delta']['dP']} [{b['dP']['lo95']},{b['dP']['hi95']}] P>0={b['dP']['prob_gt_0']} "
                  f"dR={e['delta']['dR']} [{b['dR']['lo95']},{b['dR']['hi95']}] "
                  f"dF2={e['delta']['dF2']} [{b['dF2']['lo95']},{b['dF2']['hi95']}] P>0={b['dF2']['prob_gt_0']}")
    if args.out:
        Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print("\nwrote", args.out)


if __name__ == "__main__":
    main()
