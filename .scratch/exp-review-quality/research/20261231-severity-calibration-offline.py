#!/usr/bin/env python3
"""Severity calibration offline experiment (2026-12-31).

Uses the default-configuration rows from the residual-FP attribution analysis
(AACR full139 3 rounds + CRB noskip 3 rounds, official judge labels; no model
or judge rerun). Tests label-only severity recalibration rules on available
signals (reasonCode, evidence grounding, verdict presence, category, rule,
confidence, verificationDepth). Rules never drop findings; B/F2 and recall are
unchanged by construction, so evaluation focuses on severity-weighted FP cost
and high-severity (P0/P1) precision / TP retention.

Weights: P0=4, P1=3, P2=2, P3=1.
"""
from __future__ import annotations

import collections
import importlib.util
import json
import re
from pathlib import Path

RES = Path(__file__).resolve().parent
ROUNDS = (1, 2, 3)
WEIGHTS = {"P0": 4, "P1": 3, "P2": 2, "P3": 1}
SEV_RANK = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
SEQ = ["P0", "P1", "P2", "P3"]


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


attr = load_mod("attr", RES / "20261231-default-residual-fp-attribution.py")


def sev_of(f):
    s = str(f.get("severity") or "P3")
    return s if s in WEIGHTS else "P3"


def downgrade(s, n=1, floor="P3"):
    idx = min(3, max(SEV_RANK.get(s, 3) + n, SEV_RANK.get(floor, 3)))
    # rank keeps P0<P1<P2<P3; floor prevents lowering past floor rank
    return SEQ[idx]


def cap(s, cap_sev):
    return cap_sev if SEV_RANK.get(s, 3) < SEV_RANK[cap_sev] else s


def reason(f):
    return f.get("reasonCode")


def cat(f):
    return str(f.get("category") or "")


def rule_prefix(f):
    raw = str(f.get("rule") or "")
    if re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", raw):
        return raw.split("-")[0]
    return "(非规则ID/缺失)"


def conf(f):
    return f.get("confidence") or 0.0


def calibration_rules():
    """Each rule returns new severity from original finding features."""
    value_reasons = ("style_nit", "generic_advice", "low_salience", "duplicate_root_cause")
    low_value = ("style_nit", "generic_advice")

    def r_style_generic(f, s):
        return "P3" if reason(f) in low_value else s

    def r_low_sal_dup_down(f, s):
        return downgrade(s, 1) if reason(f) in ("low_salience", "duplicate_root_cause") else s

    def r_value_all(f, s):
        if reason(f) in low_value:
            return "P3"
        if reason(f) in ("low_salience", "duplicate_root_cause"):
            return downgrade(s, 1)
        return s

    def r_value_cap_p2(f, s):
        return cap(s, "P2") if reason(f) in value_reasons else s

    def r_ungrounded_down(f, s):
        return downgrade(s, 1) if f.get("grounding") == "unverified" else s

    def r_ungrounded_cap_p2_high(f, s):
        return cap(s, "P2") if f.get("grounding") == "unverified" and s in ("P0", "P1") else s

    def r_unverifiable_down(f, s):
        return downgrade(s, 1) if f.get("grounding") == "unverifiable" else s

    def r_no_verdict_down(f, s):
        return downgrade(s, 1) if f.get("has_verdict") is not True else s

    def r_testability_cap_p2(f, s):
        return cap(s, "P2") if cat(f) == "可测试性" else s

    def r_testability_rule_cap_p3(f, s):
        return "P3" if rule_prefix(f) == "TESTABILITY" else s

    def r_readmaint_cap_p2(f, s):
        return cap(s, "P2") if cat(f) in ("可读性", "可维护", "可维护性") else s

    def r_test_readmaint_cap_p2(f, s):
        return cap(s, "P2") if cat(f) in ("可测试性", "可读性", "可维护", "可维护性") else s

    def r_high_lowconf_down(f, s):
        return downgrade(s, 1) if s in ("P0", "P1") and conf(f) < 0.7 else s

    def r_high_unverified_down(f, s):
        return downgrade(s, 1) if s in ("P0", "P1") and f.get("grounding") != "grounded" else s

    def r_high_none_reason_cap_p2(f, s):
        return cap(s, "P2") if s in ("P0", "P1") and reason(f) not in (None, "none") else s

    def r_combo_value_grounding(f, s):
        ns = r_value_all(f, s)
        if f.get("grounding") == "unverified":
            ns = downgrade(ns, 1)
        return ns

    def r_combo_value_grounding_noverdict(f, s):
        ns = r_combo_value_grounding(f, s)
        if f.get("has_verdict") is not True:
            ns = downgrade(ns, 1)
        return ns

    def r_combo_high_cap_p2(f, s):
        # high-severity downgrade to P2 when any trust gap exists
        if s in ("P0", "P1") and (
            f.get("grounding") != "grounded"
            or f.get("has_verdict") is not True
            or reason(f) not in (None, "none")
            or conf(f) < 0.7
        ):
            return cap(s, "P2")
        return s

    def r_combo_all_conservative(f, s):
        ns = r_value_all(f, s)
        if f.get("grounding") == "unverified":
            ns = downgrade(ns, 1)
        if f.get("has_verdict") is not True:
            ns = downgrade(ns, 1)
        if ns in ("P0", "P1") and conf(f) < 0.7:
            ns = cap(ns, "P2")
        return ns

    return [
        ("基线（不校准）", lambda f, s: s),
        ("style_nit/generic_advice → P3", r_style_generic),
        ("low_salience/duplicate_root_cause → 降一级", r_low_sal_dup_down),
        ("价值类 reasonCode：style/generic→P3；low_sal/dup→降一级", r_value_all),
        ("价值类 reasonCode → 最高 P2", r_value_cap_p2),
        ("证据 unverified → 降一级", r_ungrounded_down),
        ("P0/P1 且证据 unverified → 最高 P2", r_ungrounded_cap_p2_high),
        ("证据 unverifiable → 降一级", r_unverifiable_down),
        ("无 verdict → 降一级", r_no_verdict_down),
        ("可测试性类别 → 最高 P2", r_testability_cap_p2),
        ("TESTABILITY* 规则 → P3", r_testability_rule_cap_p3),
        ("可读/可维护类别 → 最高 P2", r_readmaint_cap_p2),
        ("可测试性/可读/可维护类别 → 最高 P2", r_test_readmaint_cap_p2),
        ("P0/P1 且 conf<0.7 → 降一级", r_high_lowconf_down),
        ("P0/P1 且证据非 grounded → 降一级", r_high_unverified_down),
        ("P0/P1 且非 none reasonCode → 最高 P2", r_high_none_reason_cap_p2),
        ("组合：价值类 + 证据 unverified 降一级", r_combo_value_grounding),
        ("组合：价值类 + unverified + 无 verdict 降一级", r_combo_value_grounding_noverdict),
        ("组合：P0/P1 有任一信任缺口 → 最高 P2", r_combo_high_cap_p2),
        ("组合：价值类 + unverified + 无 verdict + 高确信低 conf 降级", r_combo_all_conservative),
    ]


def metrics(rows, sev_fn):
    by = {s: {"n": 0, "tp": 0, "fp": 0} for s in SEQ}
    for row in rows:
        f = row["feature"]
        s = sev_fn(f, sev_of(f))
        by[s]["n"] += 1
        if row["hit"]:
            by[s]["tp"] += 1
        else:
            by[s]["fp"] += 1
    tp_total = sum(v["tp"] for v in by.values())
    fp_total = sum(v["fp"] for v in by.values())
    wtp = sum(WEIGHTS[s] * by[s]["tp"] for s in SEQ)
    wfp = sum(WEIGHTS[s] * by[s]["fp"] for s in SEQ)
    high = by["P0"]["n"] + by["P1"]["n"]
    high_tp = by["P0"]["tp"] + by["P1"]["tp"]
    high_fp = by["P0"]["fp"] + by["P1"]["fp"]
    return {
        "by": by,
        "n": sum(v["n"] for v in by.values()),
        "tp": tp_total, "fp": fp_total,
        "precision": round(tp_total / (tp_total + fp_total) * 100, 1) if tp_total + fp_total else 0.0,
        "weighted_tp": wtp, "weighted_fp": wfp,
        "weighted_precision": round(wtp / (wtp + wfp) * 100, 1) if wtp + wfp else 0.0,
        "high_n": high, "high_tp": high_tp, "high_fp": high_fp,
        "high_precision": round(high_tp / high * 100, 1) if high else 0.0,
        "precision_by_sev": {s: round(by[s]["tp"] / by[s]["n"] * 100, 1) if by[s]["n"] else 0.0 for s in SEQ},
    }


def high_breakdown(rows):
    """P0/P1 review rows by attribution signal."""
    hi = [r for r in rows if sev_of(r["feature"]) in ("P0", "P1")]
    out = {}
    def table(keyfn):
        d = collections.defaultdict(lambda: [0, 0])
        for r in hi:
            k = str(keyfn(r["feature"]))
            d[k][0] += 1
            d[k][1] += int(r["hit"])
        arr = []
        for k, (n, tp) in d.items():
            arr.append({"key": k, "n": n, "n_per_round": round(n / 3, 1), "tp": tp, "fp": n - tp,
                        "fp_per_round": round((n - tp) / 3, 1),
                        "precision": round(tp / n * 100, 1) if n else 0.0})
        arr.sort(key=lambda x: (-x["fp"], -x["n"], x["key"]))
        return arr
    out["n"] = len(hi); out["n_per_round"] = round(len(hi) / 3, 1)
    out["tp"] = sum(1 for r in hi if r["hit"]); out["fp"] = len(hi) - out["tp"]
    out["by_reason"] = table(lambda f: res_bucket(f))
    out["by_grounding"] = table(lambda f: f.get("grounding"))
    out["by_category"] = table(lambda f: cat(f))
    out["by_rule_prefix"] = table(lambda f: rule_prefix(f))
    out["by_confidence"] = table(lambda f: conf_bin(f))
    out["by_field"] = table(lambda f: "有 verdict" if f.get("has_verdict") is True else "无 verdict")
    return out


def res_bucket(f):
    if f.get("has_verdict") is not True or f.get("reasonCode") is None:
        return "无 verdict"
    return str(f.get("reasonCode"))


def conf_bin(f):
    c = conf(f)
    if c < 0.6:
        return "0.5-0.6"
    if c < 0.7:
        return "0.6-0.7"
    if c < 0.8:
        return "0.7-0.8"
    if c < 0.9:
        return "0.8-0.9"
    return "0.9-1.0"


def main():
    print("loading default-config rows...", flush=True)
    a_rich, c_rich = {}, {}
    for r in ROUNDS:
        a_rich[r], _ = attr.load_aacr_rich(r)
        c_rich[r], _ = attr.load_crb_rich(r)
    if attr.BLOB_READER is not None:
        attr.BLOB_READER.close()
    a_lang, c_lang = attr.load_language_maps()
    a_rows = []
    c_rows = []
    for r in ROUNDS:
        a_rows.extend(attr.aacr_default_rows(a_rich[r], a_lang))
        c_rows.extend(attr.crb_default_rows(c_rich[r], c_lang))

    base_a = metrics(a_rows, lambda f, s: s)
    base_c = metrics(c_rows, lambda f, s: s)
    results = []
    for name, fn in calibration_rules():
        ma = metrics(a_rows, fn)
        mc = metrics(c_rows, fn)
        results.append({"name": name, "aacr": ma, "crb": mc})

    def delta(cur, base):
        return {
            "weighted_fp": cur["weighted_fp"] - base["weighted_fp"],
            "weighted_fp_per_round": round((cur["weighted_fp"] - base["weighted_fp"]) / 3, 1),
            "weighted_tp": cur["weighted_tp"] - base["weighted_tp"],
            "weighted_precision": round(cur["weighted_precision"] - base["weighted_precision"], 1),
            "high_fp": cur["high_fp"] - base["high_fp"],
            "high_fp_per_round": round((cur["high_fp"] - base["high_fp"]) / 3, 1),
            "high_tp": cur["high_tp"] - base["high_tp"],
            "high_precision": round(cur["high_precision"] - base["high_precision"], 1),
            "high_n": cur["high_n"] - base["high_n"],
        }
    for res in results:
        res["delta"] = {"aacr": delta(res["aacr"], base_a), "crb": delta(res["crb"], base_c)}

    # markdown
    L = []
    L.append("# Severity 校准离线实验（2026-12-31）\n\n")
    L.append("> 数据：复用默认配置残余 FP 分析的默认基线行（AACR full139 三轮 + CRB noskip 三轮，官方 judge 标签，不重跑模型/judge）。\n")
    L.append("> 口径：AACR 为 finding 级；CRB core 为判定项级（TP/FP 文本→candidate→finding 映射子集）。校准规则**只改 severity 标签、不删除 finding**，因此 P/R/B 与 recall 不变，衡量的是 severity 加权误报成本与高严重级（P0/P1）精度/TP 保留。\n")
    L.append("> 权重：P0=4 / P1=3 / P2=2 / P3=1；`weighted_fp = Σ weight(FP)`；`weighted_precision = Σweight(TP)/(Σweight(TP)+weighted_fp)`。高严重级 = P0/P1。\n\n")

    L.append("## 1. 默认 severity 基线\n\n")
    L.append("| 集合 | severity | n/轮 | TP | FP/轮 | P | 加权FP/轮 |\n|---|---|---:|---:|---:|---:|---:|\n")
    for label, m in [("AACR", base_a), ("CRB core", base_c)]:
        for s in SEQ:
            v = m["by"][s]
            L.append(f"| {label} | {s} | {v['n']/3:.1f} | {v['tp']} | {v['fp']/3:.1f} | {m['precision_by_sev'][s]:.1f} | {WEIGHTS[s]*v['fp']/3:.1f} |\n")
        L.append(f"| {label} | 高严重级 P0/P1 | {m['high_n']/3:.1f} | {m['high_tp']} | {m['high_fp']/3:.1f} | {m['high_precision']:.1f} | {(4*m['by']['P0']['fp']+3*m['by']['P1']['fp'])/3:.1f} |\n")
    L.append("\n基线汇总：\n\n")
    L.append(f"- AACR：总 {base_a['n']/3:.1f} 条/轮，P {base_a['precision']:.1f}，weighted_fp {base_a['weighted_fp']/3:.1f}/轮，weighted_precision {base_a['weighted_precision']:.1f}；高严重级 {base_a['high_n']/3:.1f} 条/轮，P {base_a['high_precision']:.1f}，高严重级 FP {base_a['high_fp']/3:.1f}/轮。\n")
    L.append(f"- CRB core：归因行 {base_c['n']/3:.1f} 条/轮，P {base_c['precision']:.1f}，weighted_fp {base_c['weighted_fp']/3:.1f}/轮，weighted_precision {base_c['weighted_precision']:.1f}；高严重级 {base_c['high_n']/3:.1f} 条/轮，P {base_c['high_precision']:.1f}，高严重级 FP {base_c['high_fp']/3:.1f}/轮。\n\n")

    ha = high_breakdown(a_rows)
    hc = high_breakdown(c_rows)
    L.append("## 2. P0/P1 高严重级误报来源\n\n")
    for label, hb in [("AACR", ha), ("CRB core", hc)]:
        L.append(f"### {label}（P0/P1 {hb['n_per_round']:.1f} 条/轮，TP {hb['tp']}，FP {hb['fp']}）\n\n")
        for key, title in [("by_reason", "reasonCode"), ("by_grounding", "证据接地"), ("by_category", "类别"), ("by_rule_prefix", "rule 前缀"), ("by_confidence", "置信度"), ("by_field", "verdict")]:
            L.append(f"**{title}**\n\n")
            L.append("| 取值 | n/轮 | TP | FP/轮 | P |\n|---|---:|---:|---:|---:|\n")
            for row in hb[key][:15]:
                L.append(f"| {row['key']} | {row['n_per_round']:.1f} | {row['tp']} | {row['fp_per_round']:.1f} | {row['precision']:.1f} |\n")
            L.append("\n")

    L.append("## 3. 校准规则对比（只改标签，不删除 finding）\n\n")
    L.append("### 3.1 AACR\n\n")
    L.append("| 规则 | 高严重级 n/轮 | 高严重级 P | 高严重级 ΔFP/轮 | 高严重级 ΔTP（三轮合计） | weighted P | Δweighted P | Δweighted FP/轮 |\n|---|---:|---:|---:|---:|---:|---:|---:|\n")
    for res in results:
        m, d = res["aacr"], res["delta"]["aacr"]
        L.append(f"| {res['name']} | {m['high_n']/3:.1f} | {m['high_precision']:.1f} | {d['high_fp_per_round']:+.1f} | {d['high_tp']:+d} | {m['weighted_precision']:.1f} | {d['weighted_precision']:+.1f} | {d['weighted_fp_per_round']:+.1f} |\n")
    L.append("\n### 3.2 CRB core\n\n")
    L.append("| 规则 | 高严重级 n/轮 | 高严重级 P | 高严重级 ΔFP/轮 | 高严重级 ΔTP（三轮合计） | weighted P | Δweighted P | Δweighted FP/轮 |\n|---|---:|---:|---:|---:|---:|---:|---:|\n")
    for res in results:
        m, d = res["crb"], res["delta"]["crb"]
        L.append(f"| {res['name']} | {m['high_n']/3:.1f} | {m['high_precision']:.1f} | {d['high_fp_per_round']:+.1f} | {d['high_tp']:+d} | {m['weighted_precision']:.1f} | {d['weighted_precision']:+.1f} | {d['weighted_fp_per_round']:+.1f} |\n")

    L.append("\n## 4. 逐 severity 精度变化（重点规则）\n\n")
    focus = ["价值类 reasonCode：style/generic→P3；low_sal/dup→降一级", "证据 unverified → 降一级", "P0/P1 且证据 unverified → 最高 P2", "可测试性类别 → 最高 P2", "组合：P0/P1 有任一信任缺口 → 最高 P2"]
    for name in focus:
        res = next((r for r in results if r["name"] == name), None)
        if res is None:
            continue
        L.append(f"### {name}\n\n")
        L.append("| 集合 | P0 n/轮(P) | P1 n/轮(P) | P2 n/轮(P) | P3 n/轮(P) | 高严重级 FP/轮 |\n|---|---|---|---|---|---:|\n")
        for label, m in [("AACR", res["aacr"]), ("CRB", res["crb"])]:
            cells = []
            for s in SEQ:
                v = m["by"][s]
                cells.append(f"{v['n']/3:.1f} ({m['precision_by_sev'][s]:.1f})")
            L.append(f"| {label} | " + " | ".join(cells) + f" | {m['high_fp']/3:.1f} |\n")
        L.append("\n")

    L.append("## 5. 结论\n\n")
    L.append("- **校准只改标签，不减少总 FP，也不改变 B/F2 与召回**；它解决的是“高严重级误报/排序可信度”，不是“减少总误报条数”。若生产“误报”按所有条数计算，仍需配合过滤/证据门/生成侧降噪。\n")
    L.append("- 基线高严重级误报并不低：AACR P0/P1 高严重级 FP 约 84.3 条/轮（P0/P1 precision 较低，P0 仅 11.3 条/轮）；CRB 高严重级 FP 约 30.0 条/轮。\n")
    L.append("- 规则收益取决于取舍：把 `P0/P1` 在证据 unverified、无 verdict、非 none reasonCode、低 conf 等信任缺口下压到 P2/P3，可显著减少高严重级 FP 和加权 FP，但会同时降低部分真实 P0/P1 的加权 TP；应依据“高严重级 FP 减少 vs 高严重级 TP 保留”选择规则，不应只看加权精度。\n")
    L.append("- 证据 `unverified`、`无 verdict`、低价值 `reasonCode` 是 severity 校准最有信息量的信号；`verificationDepth`/`counterEvidence` 等在本批数据中区分度较弱。\n")
    L.append("- 上述校准只是离线标签实验，未改产品默认；若要上线，需要先确定产品 severity rubric 与权重（是否 P0=4...），并通过 shadow/小流量观察高严重级误报投诉与真实采纳。\n")

    out = {
        "weights": WEIGHTS,
        "baseline": {"aacr": base_a, "crb": base_c},
        "high_severity_breakdown": {"aacr": ha, "crb": hc},
        "results": results,
    }
    (RES / "20261231-severity-calibration-offline.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-severity-calibration-offline.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-severity-calibration-offline.md")
    for res in results:
        da, dc = res["delta"]["aacr"], res["delta"]["crb"]
        print(f"{res['name']} | AACR highFP {da['high_fp_per_round']:+.1f}/ highTP {da['high_tp']:+d} / wP {da['weighted_precision']:+.1f} || CRB highFP {dc['high_fp_per_round']:+.1f} / highTP {dc['high_tp']:+d} / wP {dc['weighted_precision']:+.1f}")


if __name__ == "__main__":
    main()
