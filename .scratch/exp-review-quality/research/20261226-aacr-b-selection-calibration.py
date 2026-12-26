#!/usr/bin/env python3
"""Offline findingSelection calibration for the AACR balanced (B) tier.

Two completed B-tier runs with persisted Phase 6 verdicts and deepseek-v4-pro
judge labels are used:
  - 2026-12-26: product defaults (phase6-refute-ranked + selection enforce with
    empty thresholds, confidence.min=0, no genericReview suppression)
  - 2026-12-25: phase6-refute-ranked + shadow selection (official reviews_all is
    identical to "no selection thresholds")
Both runs' reviews_all equal the set of pass=true findings, so every selection
knob that acts after Phase 6 (minSalience, minSalienceByReasonCode,
dropReasonCodes, maxPerPr, confidence gate) can be replayed offline against the
existing judge labels. Candidates refuted by Phase 6 carry no label and are out
of scope for this analysis. No model or judge calls are made.
"""
from __future__ import annotations

import collections
import itertools
import json
import os
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench" / "reviewAgent-bench"

RUNS = {
    "b1226": {
        "main": "work/aacr/results/iterF91-108/reviewpi/20261226-tier-b-main",
        "small69": "work/aacr/results/iterF91-108/reviewpi/20261226-tier-b-small69",
    },
    "b1225": {
        "main": "work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-balanced-aacrcal-main",
        "small69": "work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-balanced-aacrcal-small69",
    },
}
CODES = ["none", "duplicate_root_cause", "low_salience", "style_nit", "generic_advice"]
EXPECTED_GT = 676


def _lp(path: Path) -> str:
    text = str(path.resolve())
    prefix = "\\\\?\\"
    return text if os.name != "nt" or text.startswith(prefix) else prefix + text


def read_json(path: Path):
    return json.loads(open(_lp(path), encoding="utf-8").read())


def _match_fg(findings, generated):
    used, order = set(), []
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
    pool, out = list(pass_verdicts), []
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


def load_run(runs):
    records, expected = [], 0
    for rel in runs.values():
        rd = BENCH / rel
        metrics = read_json(sorted(rd.glob("metrics_*.json"))[-1])
        assert metrics["ex_info"].get("judge_model") == "deepseek-v4-pro", metrics["ex_info"]
        for ev in metrics["eval_res"]:
            tid = ev["instance_id"]
            res = read_json(rd / f"{tid.replace('/', '__')}.json")
            assert res.get("status") == "ok", tid
            audit = read_json(Path(res["audit_path"]))
            findings = audit.get("findings", [])
            pass_verdicts = [v for v in (audit.get("verification") or {}).get("verdicts", []) if v.get("pass")]
            expected += len(ev.get("comments", []))
            verdicts = _match_fv(findings, pass_verdicts)
            order = _match_fg(findings, ev.get("generated_comments", []))
            for f, v, idx in zip(findings, verdicts, order):
                if idx is None or v is None:
                    raise RuntimeError(f"unmatched finding in {tid}: {f.get('id')}")
                sal = v.get("salience")
                if not isinstance(sal, (int, float)):
                    sal = f.get("confidence") or 0
                g = ev["generated_comments"][idx]
                records.append({
                    "tid": tid,
                    "id": f.get("id"),
                    "conf": float(f.get("confidence") or 0),
                    "sal": float(sal),
                    "rc": v.get("reasonCode") or "none",
                    "hit": bool(g.get("hit_new_gt")),
                    "gts": list(g.get("matched_gt_indices", []) or []),
                })
    return records, expected


def metrics(records, keep):
    gen = hit = 0
    gts = set()
    for r in records:
        if not keep(r):
            continue
        gen += 1
        if r["hit"]:
            hit += 1
            for g in r["gts"]:
                gts.add((r["tid"], g))
    gt = len(gts)
    p, rec = (hit / gen if gen else 0.0), gt / EXPECTED_GT
    return {"gen": gen, "hit": hit, "gt": gt, "P": round(p * 100, 2), "R": round(rec * 100, 2),
            "B": round((2 * p * rec / (p + rec) if p + rec else 0.0) * 100, 2)}


def fmt(m):
    return f"P{m['P']:.2f} R{m['R']:.2f} B{m['B']:.2f} gen{m['gen']} hit{m['hit']} gt{m['gt']}"


def code_stats(records):
    out = {}
    for code in sorted({r["rc"] for r in records}):
        rs = [r for r in records if r["rc"] == code]
        hits = sorted(r["sal"] for r in rs if r["hit"])
        out[code] = {"n": len(rs), "hit": sum(r["hit"] for r in rs),
                     "min_hit_salience": (hits[0] if hits else None),
                     "non_hit_below_min_hit": (sum(1 for r in rs if not r["hit"] and hits and r["sal"] < hits[0])
                                               if hits else None)}
    return out


def prep(records):
    """Bitmask view: gt index per run, hit mask per record."""
    gt_index, hm, hf = {}, [], []
    for r in records:
        if r["hit"]:
            m = 0
            for g in r["gts"]:
                key = (r["tid"], g)
                if key not in gt_index:
                    gt_index[key] = len(gt_index)
                m |= 1 << gt_index[key]
            hm.append(m)
            hf.append(True)
        else:
            hm.append(0)
            hf.append(False)
    return hm, hf, len(gt_index)


def per_code_options(records, hm, hf, thresholds):
    """For each code and threshold: (kept, hits kept, gt mask kept) for that code's records."""
    idx = {c: [i for i, r in enumerate(records) if r["rc"] == c] for c in CODES}
    other = [i for i, r in enumerate(records) if r["rc"] not in CODES]
    out = {}
    for c in CODES:
        arr = []
        for t in thresholds[c]:
            keep = [i for i in idx[c] if records[i]["sal"] >= t]
            m = 0
            for i in keep:
                m |= hm[i]
            arr.append((t, len(keep), sum(hf[i] for i in keep), m))
        out[c] = arr
    base_gen, base_hit, base_mask = len(other), sum(hf[i] for i in other), 0
    for i in other:
        base_mask |= hm[i]
    return out, base_gen, base_hit, base_mask


def joint_search(data):
    """Enumerate per-code thresholds; score both runs at once."""
    prepped, all_th = {}, {c: {0.0} for c in CODES}
    for name, (recs, _exp) in data.items():
        for c in CODES:
            all_th[c] |= {r["sal"] for r in recs if r["rc"] == c}
    thresholds = {c: sorted(all_th[c]) for c in CODES}
    for name, (recs, _exp) in data.items():
        hm, hf, gt_n = prep(recs)
        opts, bg, bh, bm = per_code_options(recs, hm, hf, thresholds)
        prepped[name] = (opts, bg, bh, bm, sum(hf), gt_n)
    # Keep the smallest threshold per distinct effect (both runs) so the product stays small.
    for c in CODES:
        seen, kept = set(), []
        for t in thresholds[c]:
            sig = tuple(prepped[name][0][c][t] for name in data) if False else tuple(
                next(o for o in prepped[name][0][c] if o[0] == t) for name in data)
            if sig in seen:
                continue
            seen.add(sig)
            kept.append(t)
        thresholds[c] = kept
    lookup = {name: {c: {o[0]: o for o in prepped[name][0][c]} for c in CODES} for name in data}
    results = []
    t0 = time.time()
    for combo in itertools.product(*[thresholds[c] for c in CODES]):
        loss, vals = 0, {}
        for name in data:
            _, bg, bh, bm, base_hit, base_gt = prepped[name]
            gen, hit, m = bg, bh, bm
            for c, t in zip(CODES, combo):
                o = lookup[name][c][t]
                gen += o[1]
                hit += o[2]
                m |= o[3]
            gt = m.bit_count()
            loss = max(loss, base_hit - hit, base_gt - gt)
            p, rec = (hit / gen if gen else 0.0), gt / EXPECTED_GT
            vals[name] = {"gen": gen, "hit": hit, "gt": gt, "P": round(p * 100, 2),
                          "R": round(rec * 100, 2), "B": round((2 * p * rec / (p + rec) if p + rec else 0.0) * 100, 2)}
        avg = sum(v["B"] for v in vals.values()) / len(vals)
        results.append((loss, round(avg, 3), dict(zip(CODES, combo)), vals))
    results.sort(key=lambda z: (-z[1], z[0]))
    return results, thresholds, round(time.time() - t0, 1)


def main():
    data = {}
    for name, runs in RUNS.items():
        recs, exp = load_run(runs)
        assert exp == EXPECTED_GT, exp
        data[name] = (recs, exp)
    report = {"runs": {}, "codes": {}}
    for name, (recs, _exp) in data.items():
        base = metrics(recs, lambda r: True)
        report["runs"][name] = {"baseline": base}
        report["codes"][name] = code_stats(recs)
        print(f"== {name}: baseline {fmt(base)}")
        for code, st in report["codes"][name].items():
            print(f"   {code:22} n={st['n']:3} hit={st['hit']:3} minHitSal={st['min_hit_salience']} "
                  f"nonHitBelowMinHit={st['non_hit_below_min_hit']}")

    # A. global minSalience
    print("\n== A. global minSalience (per run)")
    report["min_salience"] = {}
    for name, (recs, _exp) in data.items():
        base = metrics(recs, lambda r: True)
        rows = []
        for t in [round(i / 100, 2) for i in range(0, 61)]:
            rows.append((t, metrics(recs, lambda r, t=t: r["sal"] >= t)))
        best = max(rows, key=lambda z: (z[1]["B"], z[1]["P"]))
        zero = [z for z in rows if z[1]["hit"] == base["hit"] and z[1]["gt"] == base["gt"]]
        best_zero = max(zero, key=lambda z: (z[1]["B"], z[1]["P"]))
        report["min_salience"][name] = {"best": {"t": best[0], **best[1]}, "best_zero_loss": {"t": best_zero[0], **best_zero[1]}}
        print(f"   {name}: best t={best[0]} {fmt(best[1])} | zero-loss best t={best_zero[0]} {fmt(best_zero[1])}")

    # B. dropReasonCodes subsets
    print("\n== B. dropReasonCodes (per run)")
    report["drop_reason_codes"] = {}
    present = sorted({r["rc"] for recs, _ in data.values() for r in recs if r["rc"] in CODES})
    for name, (recs, _exp) in data.items():
        base = metrics(recs, lambda r: True)
        rows = []
        for k in range(len(present) + 1):
            for combo in itertools.combinations(present, k):
                rows.append((combo, metrics(recs, lambda r, c=set(combo): r["rc"] not in c)))
        best = max(rows, key=lambda z: (z[1]["B"], z[1]["P"]))
        zero = [z for z in rows if z[1]["hit"] == base["hit"] and z[1]["gt"] == base["gt"]]
        best_zero = max(zero, key=lambda z: (z[1]["B"], z[1]["P"]))
        report["drop_reason_codes"][name] = {"best": {"codes": best[0], **best[1]}, "best_zero_loss": {"codes": best_zero[0], **best_zero[1]}}
        print(f"   {name}: best {best[0]} {fmt(best[1])} | zero-loss best {best_zero[0]} {fmt(best_zero[1])}")

    # C. per-code thresholds, joint over both runs
    print("\n== C. minSalienceByReasonCode (joint over both runs)")
    results, thresholds, secs = joint_search(data)
    report["per_code"] = {"combos": len(results), "seconds": secs}
    print(f"   combos={len(results)} ({secs}s) thresholds per code={ {c: len(v) for c, v in thresholds.items()} }")
    for label, cond in (("best overall", lambda z: True),
                        ("zero hit/GT loss on both runs", lambda z: z[0] == 0),
                        ("max loss 1 per run", lambda z: z[0] <= 1),
                        ("max loss 3 per run", lambda z: z[0] <= 3)):
        top = [z for z in results if cond(z)][:5]
        report["per_code"][label] = [{"avgB": z[1], "thresholds": z[2], "runs": z[3]} for z in top]
        print(f"   -- {label}")
        for loss, avg, th, vals in top:
            print(f"      loss={loss} avgB={avg} {th} | " + " | ".join(f"{n}: {fmt(v)}" for n, v in vals.items()))

    # D. maxPerPr with default scoring (salience desc, then confidence, severity)
    print("\n== D. maxPerPr (default score order, per run)")
    report["max_per_pr"] = {}
    for name, (recs, _exp) in data.items():
        sev = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
        rows = []
        for n in (5, 8, 10, 12, 15, 20, 30, 40):
            count, kept = collections.Counter(), []
            ranked = sorted(recs, key=lambda r: (-(0.4 * r["sal"] + 0.2 * r["conf"]),))
            for r in ranked:
                if count[r["tid"]] < n:
                    count[r["tid"]] += 1
                    kept.append(r)
            rows.append((n, metrics(kept, lambda r: True)))
        report["max_per_pr"][name] = [{"n": n, **m} for n, m in rows]
        print(f"   {name}: " + " | ".join(f"N={n} {fmt(m)}" for n, m in rows))

    # E. confidence gate (now executed by the selection layer)
    print("\n== E. confidence.min (per run)")
    report["confidence_min"] = {}
    for name, (recs, _exp) in data.items():
        base = metrics(recs, lambda r: True)
        rows = [(t, metrics(recs, lambda r, t=t: r["conf"] >= t)) for t in (0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7)]
        best = max(rows, key=lambda z: (z[1]["B"], z[1]["P"]))
        zero = [z for z in rows if z[1]["hit"] == base["hit"] and z[1]["gt"] == base["gt"]]
        best_zero = max(zero, key=lambda z: (z[1]["B"], z[1]["P"])) if zero else None
        report["confidence_min"][name] = {"rows": [{"t": t, **m} for t, m in rows], "best": {"t": best[0], **best[1]},
                                          "best_zero_loss": ({"t": best_zero[0], **best_zero[1]} if best_zero else None)}
        print(f"   {name}: " + " | ".join(f"t={t} {fmt(m)}" for t, m in rows))

    out = HERE / "20261226-aacr-b-selection-calibration.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nwrote {out.name}")


if __name__ == "__main__":
    main()
