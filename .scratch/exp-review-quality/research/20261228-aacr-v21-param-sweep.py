#!/usr/bin/env python3
"""Offline parameter sweep on the latest review-pi run (AACR v2.1 runnable set).

Run: 2026-12-27 precision tier, product defaults (review-pi 27c7216), judge
deepseek-v4-pro. 139 runnable PRs / 805 reference comments / 535 findings.

Every candidate below is a *filter* replayed against the existing judge labels
(no model or judge calls): a finding is kept or dropped, then P / R / Balanced
are recomputed. Knobs that would need new generations (prompts, Phase 6 rules)
cannot be evaluated this way.

Overfitting guard: rules with free parameters are selected on one random half
of the PRs and scored on the other half (50 splits).
"""
from __future__ import annotations

import collections
import itertools
import json
import os
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
RUN = ROOT / "bench/reviewAgent-bench/work/aacr/results/v2_1/reviewpi/20261227-p-default"
CODES = ["none", "duplicate_root_cause", "low_salience", "style_nit", "generic_advice"]
SEV = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
GRID = [0.0, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4]


def lp(p) -> str:
    s = str(os.path.abspath(p))
    return "\\\\?\\" + s if os.name == "nt" and not s.startswith("\\\\?\\") else s


def load_json(p):
    return json.loads(open(lp(p), encoding="utf-8").read())


def load():
    metrics = load_json(sorted(RUN.glob("metrics_*.json"))[-1])
    results = {}
    for f in RUN.glob("*.json"):
        if f.name.startswith("metrics_"):
            continue
        o = load_json(f)
        if not isinstance(o, dict) or "instance_id" not in o:
            continue  # 非结果文件
        results[o["instance_id"]] = o
    recs, expected = [], 0
    for ev in metrics["eval_res"]:
        iid = ev["instance_id"]
        r = results.get(iid)
        if r is None or r.get("status") not in ("ok", "skipped"):
            continue
        expected += len(ev.get("comments", []))
        ro = r.get("review_output") or []
        gc = ev.get("generated_comments") or []
        assert len(ro) == len(gc), iid
        verdicts = []
        if r.get("status") == "ok":
            audit = load_json(r["audit_path"])
            verdicts = [v for v in (audit.get("verification") or {}).get("verdicts", []) if v.get("pass")]
        for item, g in zip(ro, gc):
            title, line = str(item.get("summary") or ""), item.get("line")
            v = next((x for x in verdicts if x.get("title") == title and x.get("line") == line), None)
            sal = v.get("salience") if v else None
            conf = item.get("confidence")
            conf = float(conf) if isinstance(conf, (int, float)) else None
            recs.append({
                "tid": iid, "conf": conf,
                "sal": float(sal) if isinstance(sal, (int, float)) else (conf if conf is not None else 0.0),
                "rc": (v.get("reasonCode") or "none") if v else "unverified",
                "sev": item.get("severity"), "cat": item.get("category"), "rule": str(item.get("rule") or ""),
                "hit": bool(g.get("hit_new_gt")), "gts": list(g.get("matched_gt_indices", []) or []),
            })
    return recs, expected


def metrics(recs, expected, keep=lambda r: True):
    gen = hit = 0
    gts = set()
    for r in recs:
        if not keep(r):
            continue
        gen += 1
        if r["hit"]:
            hit += 1
            for x in r["gts"]:
                gts.add((r["tid"], x))
    gt = len(gts)
    p, rec = (hit / gen if gen else 0.0), gt / expected
    b = 2 * p * rec / (p + rec) if p + rec else 0.0
    return {"gen": gen, "hit": hit, "gt": gt, "P": round(p * 100, 2), "R": round(rec * 100, 2), "B": round(b * 100, 2)}


def fmt(m):
    return f"P{m['P']:.2f} R{m['R']:.2f} B{m['B']:.2f} | 意见{m['gen']} 命中{m['hit']} GT{m['gt']}"


def balanced(gen, hit, gt, expected):
    p, rec = (hit / gen if gen else 0.0), gt / expected
    return (2 * p * rec / (p + rec) if p + rec else 0.0) * 100


def per_reason_options(recs):
    """每个原因码 × 阈值：保留条数、保留命中数、保留命中的 GT 位图；以及不参与阈值的部分。"""
    gt_index, hit_mask = {}, []
    for r in recs:
        m = 0
        if r["hit"]:
            for x in r["gts"]:
                key = (r["tid"], x)
                if key not in gt_index:
                    gt_index[key] = len(gt_index)
                m |= 1 << gt_index[key]
        hit_mask.append(m)
    other = [i for i, r in enumerate(recs) if r["rc"] not in CODES]
    base_gen, base_hit, base_mask = len(other), sum(1 for i in other if recs[i]["hit"]), 0
    for i in other:
        base_mask |= hit_mask[i]
    opts = {}
    for code in CODES:
        idx = [i for i, r in enumerate(recs) if r["rc"] == code]
        arr = []
        for t in GRID:
            keep = [i for i in idx if recs[i]["sal"] >= t]
            mask = 0
            for i in keep:
                mask |= hit_mask[i]
            arr.append((t, len(keep), sum(1 for i in keep if recs[i]["hit"]), mask))
        opts[code] = arr
    return opts, base_gen, base_hit, base_mask, len(gt_index)


def best_zero_loss(recs, expected):
    """全量零命中、零 GT 损失约束下 Balanced 最高的按原因码 salience 阈值。"""
    opts, bg, bh, bm, bgt = per_reason_options(recs)
    total_hit = sum(1 for r in recs if r["hit"])  # 零损失是相对全部命中，不是相对「不参与阈值的部分」
    best = None
    for combo in itertools.product(*[opts[c] for c in CODES]):
        gen, hit, mask = bg, bh, bm
        for o in combo:
            gen += o[1]
            hit += o[2]
            mask |= o[3]
        if hit != total_hit or mask.bit_count() != bgt:
            continue
        b = balanced(gen, hit, mask.bit_count(), expected)
        if best is None or b > best[0]:
            best = (b, {c: o[0] for c, o in zip(CODES, combo)}, gen, hit, mask.bit_count())
    return best


def main():
    recs, expected = load()
    base = metrics(recs, expected)
    tids = sorted({r["tid"] for r in recs})
    print("records", len(recs), "PRs", len(tids), "expected GT", expected)
    print("BASELINE", fmt(base))
    out = {"baseline": base, "records": len(recs), "prs": len(tids), "expected_gt": expected, "sweeps": {}}

    def sweep(name, rows, top=None):
        rows = sorted(rows, key=lambda z: -metrics(recs, expected, z[1])["B"])
        if top:
            rows = rows[:top]
        out["sweeps"][name] = [{"label": label, **metrics(recs, expected, keep)} for label, keep in rows]
        print(f"\n== {name}")
        for label, keep in rows:
            m = metrics(recs, expected, keep)
            zero = m["hit"] == base["hit"] and m["gt"] == base["gt"]
            print(f"  {label:36} {fmt(m)}  ΔB {m['B'] - base['B']:+.2f}{'  (零命中损失)' if zero and m['gen'] != base['gen'] else ''}")

    sweep("A. severity.min", [("不过滤", lambda r: True)] + [
        (f"severity.min={s}", (lambda r, s=s: SEV.get(r["sev"], 9) <= SEV[s])) for s in ("P2", "P1")])
    cats = sorted({str(r["cat"]) for r in recs})
    sweep("B1. 丢弃单个类别", [(f"丢弃 {c}", (lambda r, c=c: str(r["cat"]) != c)) for c in cats], top=6)
    rule_count = collections.Counter(r["rule"] for r in recs)
    sweep("B2. 丢弃单个规则（条数最多的 15 个里 Balanced 前 6）",
          [(f"丢弃 {k}（{rule_count[k]}条）", (lambda r, k=k: r["rule"] != k)) for k in [k for k, _ in rule_count.most_common(15)]], top=6)
    sweep("C. minSalience", [(f"minSalience={t:.2f}", (lambda r, t=t: r["sal"] >= t)) for t in GRID[1:]])
    present = [c for c in CODES if any(r["rc"] == c for r in recs)]
    rows = []
    for k in range(1, len(present) + 1):
        for combo in itertools.combinations(present, k):
            rows.append(("dropReasonCodes=" + "+".join(c[:6] for c in combo), (lambda r, c=set(combo): r["rc"] not in c)))
    sweep("D. dropReasonCodes（Balanced 前 6）", rows, top=6)

    best = best_zero_loss(recs, expected)
    out["sweeps"]["E. minSalienceByReasonCode 全量零命中损失最优"] = {"thresholds": best[1], "B": round(best[0], 2), "gen": best[2], "hit": best[3], "gt": best[4]}
    print(f"\n== E. minSalienceByReasonCode（步长 0.05 网格，全量零命中损失的最优）\n  {best[1]}  B{best[0]:.2f} ΔB {best[0] - base['B']:+.2f} 意见{best[2]} 命中{best[3]} GT{best[4]}")

    print("\n== F. maxPerPr")
    out["sweeps"]["F. maxPerPr"] = []
    for name, score in (("默认评分(0.4×salience+0.2×置信度)", lambda r: 0.4 * r["sal"] + 0.2 * (r["conf"] or 0)),
                        ("按置信度排序", lambda r: r["conf"] or 0),
                        ("按 salience 排序", lambda r: r["sal"])):
        line = []
        for N in (5, 8, 12, 20, 30):
            count, seen = collections.Counter(), set()
            for i, r in sorted(enumerate(recs), key=lambda z: (-score(z[1]),)):
                if count[r["tid"]] < N:
                    count[r["tid"]] += 1
                    seen.add(i)
            m = metrics(recs, expected, lambda r, i=recs.index(r): False) if False else None
            kept = [recs[i] for i in seen]
            gen, hit, gts = len(kept), sum(1 for r in kept if r["hit"]), set()
            for r in kept:
                if r["hit"]:
                    for x in r["gts"]:
                        gts.add((r["tid"], x))
            m = {"gen": gen, "hit": hit, "gt": len(gts), "P": round(hit / gen * 100, 2), "R": round(len(gts) / expected * 100, 2),
                 "B": round(balanced(gen, hit, len(gts), expected), 2)}
            out["sweeps"]["F. maxPerPr"].append({"ranking": name, "N": N, **m})
            line.append(f"N={N} B{m['B']:.2f}(命中{m['hit']})")
        print(f"  {name:36} " + " | ".join(line))
    orc = metrics(recs, expected, lambda r: r["hit"])
    out["oracle"] = orc
    print(f"\n== G. 理想上限（只保留命中的意见）{fmt(orc)}  ΔB {orc['B'] - base['B']:+.2f}")

    print("\n== H. 稳健性")
    rng = random.Random(7)

    def sub(ids):
        return [r for r in recs if r["tid"] in ids]

    out["robustness"] = {}
    for label, keep in (("minSalience=0.20", lambda r: r["sal"] >= 0.2), ("minSalience=0.25", lambda r: r["sal"] >= 0.25),
                        ("confidence.min=0.5", lambda r: (r["conf"] or 0) >= 0.5)):
        deltas = []
        for _ in range(1000):
            rs = sub({rng.choice(tids) for _ in tids})
            deltas.append(metrics(rs, expected, keep)["B"] - metrics(rs, expected)["B"])
        deltas.sort()
        avg, lo, hi = round(sum(deltas) / len(deltas), 2), deltas[25], deltas[974]
        out["robustness"][label] = {"avg_dB": avg, "ci95": [round(lo, 2), round(hi, 2)]}
        print(f"  {label:20} bootstrap ΔB 均值 {avg:+.2f}  95%区间 [{lo:+.2f}, {hi:+.2f}]")
    test_d, hit_loss, dropped = [], 0, []
    for _ in range(50):
        a = set(rng.sample(tids, len(tids) // 2))
        ra, rb = sub(a), sub(t for t in tids if t not in a)
        picked = best_zero_loss(ra, expected)
        th = picked[1]
        keep = lambda r, th=th: r["sal"] >= th.get(r["rc"], 0.0)
        mb, bb = metrics(rb, expected, keep), metrics(rb, expected)
        test_d.append(mb["B"] - bb["B"])
        hit_loss += int(mb["hit"] < bb["hit"])
        dropped.append(bb["gen"] - mb["gen"])
    out["robustness"]["per-reason salience (split-half)"] = {"avg_test_dB": round(sum(test_d) / len(test_d), 3), "splits_with_hit_loss": hit_loss,
                                                             "avg_dropped": round(sum(dropped) / len(dropped), 1)}
    print(f"  按原因码的 salience 阈值（一半 PR 上选、另一半上评，50 次）：测试集 ΔB 均值 {sum(test_d) / len(test_d):+.3f}，"
          f"出现命中损失的次数 {hit_loss}/50，平均丢弃 {sum(dropped) / len(dropped):.1f} 条")

    (HERE / "20261228-aacr-v21-param-sweep.json").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("\nwrote 20261228-aacr-v21-param-sweep.json")


if __name__ == "__main__":
    main()
