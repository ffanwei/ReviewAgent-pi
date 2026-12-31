#!/usr/bin/env python3
"""Offline joint analysis: confidence >= 0.6 + severity/category + Phase 6 verdict.

Uses existing 3-round AACR full139 (gateway nofilter) and CRB noskip results +
audits; no model calls. Computes P/R/B (AACR) and P/R/F1/F2 core (CRB) for
candidate high-trust rules, with per-round detail. Also prints Phase 6 verdict
coverage / pass-rate diagnostics by raw confidence bin.
"""
from __future__ import annotations

import collections
import glob
import importlib.util
import json
import os
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RES = Path(__file__).resolve().parent
ROUNDS = [1, 2, 3]

# reuse CRB candidate->finding mapping + scoring
spec = importlib.util.spec_from_file_location("crb_sweep", str(RES / "20261231-crb-noskip-confidence-sweep.py"))
crb_sweep = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crb_sweep)

A_METRICS = BENCH / "results/2026-12-30-aacr-v21-gateway-full139-nofilter"
A_RD = BENCH / "work/aacr/results/v2_1/reviewpi"
C_ARMS = BENCH / "work/arms"
READ_CATS = ("可读性", "可维护", "可维护性")


def norm(p):
    return str(p or "").replace("\\", "/").lstrip("./")


def note_of(x):
    return "\n".join(p for p in [(x.get("summary") or "").strip(), (x.get("failure_scenario") or "").strip()] if p).strip()


def verdict_features(v):
    if not v:
        return {
            "has_verdict": False, "pass": None, "reasonCode": None, "salience": None,
            "verificationDepth": None, "counter_evidence_len": None,
        }
    return {
        "has_verdict": True,
        "pass": bool(v.get("pass")),
        "reasonCode": v.get("reasonCode"),
        "salience": v.get("salience"),
        "verificationDepth": v.get("verificationDepth"),
        "counter_evidence_len": len(v.get("counterEvidence") or []),
    }


def load_aacr_round(r):
    metrics = json.load(open(A_METRICS / f"metrics-round-{r}-deepseek-v4-pro.json", encoding="utf-8"))
    rd = A_RD / f"20261230-p-gateway-v41-full139-nofilter-r{r}"
    entries = []
    verdict_found = verdict_total = 0
    for e in metrics["eval_res"]:
        iid = e["instance_id"]
        res = json.load(open(rd / f"{iid}.json", encoding="utf-8"))
        ap = res.get("audit_path")
        audit = json.load(open(ap, encoding="utf-8")) if ap and os.path.isfile(ap) else {}
        vmap = collections.defaultdict(list)
        for v in (audit.get("verification") or {}).get("verdicts") or []:
            vmap[(norm(v.get("file")), int(v.get("line") or 0), str(v.get("title") or "").strip())].append(v)
        pool = collections.defaultdict(list)
        for x in res.get("review_output") or []:
            key = (norm(x.get("file")), int(x.get("line") or 0), str(x.get("summary") or "").strip())
            arr = vmap.get(key, [])
            v = arr[0] if arr else None
            feat = {
                "confidence": x.get("confidence"),
                "severity": x.get("severity"),
                "category": x.get("category"),
                "rule": x.get("rule"),
                **verdict_features(v),
            }
            verdict_total += 1
            if v is not None:
                verdict_found += 1
            gkey = (note_of(x), norm(x.get("file")), int(x.get("line") or 0))
            pool[gkey].append(feat)
        gens = []
        for g in e.get("generated_comments") or []:
            gkey = (g.get("note"), norm(g.get("path")), int(g.get("from_line") or 0))
            feat = pool[gkey].pop(0) if pool[gkey] else None
            gens.append({
                "feature": feat,
                "hit": g.get("hit_new_gt") is True,
                "matched": g.get("matched_gt_indices") or [],
            })
        entries.append({"instance_id": iid, "expected_gt": len(e.get("comments") or []), "gens": gens})
    return entries, verdict_found, verdict_total


def enrich_crb_round(r):
    arm = C_ARMS / f"crb-neutral-noskip-r{r}"
    records, _ = crb_sweep.load_round(r)
    # build per-url feature list in the same order as crb_sweep.findings
    feat_by_url = {}
    vf = vt = 0
    for f in glob.glob(str(arm / "results/*.json")):
        j = json.load(open(f, encoding="utf-8"))
        if "url" not in j:
            continue
        tid = j["instance_id"]
        auds = sorted(glob.glob(str(arm / f"runs/{tid}/audit/*.json")))
        audit = json.load(open(auds[-1], encoding="utf-8")) if auds else {}
        vmap = collections.defaultdict(list)
        for v in (audit.get("verification") or {}).get("verdicts") or []:
            vmap[(norm(v.get("file")), int(v.get("line") or 0), str(v.get("title") or "").strip())].append(v)
        feats = []
        for x in j.get("findings") or []:
            key = (norm(x.get("file")), int(x.get("line") or 0), str(x.get("title") or "").strip())
            arr = vmap.get(key, [])
            v = arr[0] if arr else None
            vt += 1
            if v is not None:
                vf += 1
            feats.append(verdict_features(v))
        feat_by_url[j["url"]] = feats
    for url, rec in records.items():
        feats = feat_by_url.get(url, [])
        assert len(feats) == len(rec["findings"]), (url, len(feats), len(rec["findings"]))
        for f, extra in zip(rec["findings"], feats):
            f.update(extra)
    return records, vf, vt


def score_aacr(entries, pred):
    f = h = exp = 0
    cov = set()
    for e in entries:
        exp += e["expected_gt"]
        for g in e["gens"]:
            feat = g["feature"]
            if feat is None or not pred(feat):
                continue
            f += 1
            if g["hit"]:
                h += 1
            for idx in g["matched"]:
                cov.add((e["instance_id"], int(idx)))
    p = h / f * 100.0 if f else 0.0
    rr = len(cov) / exp * 100.0 if exp else 0.0
    b = 2 * p * rr / (p + rr) if p + rr else 0.0
    return {"findings": f, "hits": h, "covered_gt": len(cov), "expected_gt": exp, "P": round(p, 1), "R": round(rr, 1), "B": round(b, 1)}


def score_crb(records, pred, profile="core"):
    res = crb_sweep.score(records, lambda x, *a: pred(x), profile)
    n = sum(1 for rec in records.values() for f in rec["findings"] if pred(f))
    return {
        "findings": n, "P": res["P"], "R": res["R"], "F1": res["F1"], "F2": res["F2"],
        "TP": res["TP"], "FP": res["FP"], "FN": res["FN"],
    }


def is_readmaint(f):
    return str(f.get("category") or "") in READ_CATS


def is_p3_readmaint(f):
    return f.get("severity") == "P3" and is_readmaint(f)


def rules():
    def c(f):
        return f.get("confidence") or 0.0

    def passed(f):
        return f.get("has_verdict") is True and f.get("pass") is True

    def sal(f):
        s = f.get("salience")
        return s if isinstance(s, (int, float)) else -1.0

    def rc(f):
        return f.get("reasonCode")

    return [
        ("不过滤（基线）", lambda f: True),
        ("conf>=0.6", lambda f: c(f) >= 0.6),
        ("conf>=0.6 + pass", lambda f: c(f) >= 0.6 and passed(f)),
        ("conf>=0.6 + pass + sal>=0.30", lambda f: c(f) >= 0.6 and passed(f) and sal(f) >= 0.30),
        ("conf>=0.6 + pass + sal>=0.40", lambda f: c(f) >= 0.6 and passed(f) and sal(f) >= 0.40),
        ("conf>=0.6 + pass + sal>=0.50", lambda f: c(f) >= 0.6 and passed(f) and sal(f) >= 0.50),
        ("conf>=0.6 + pass + 非P3可读维护", lambda f: c(f) >= 0.6 and passed(f) and not is_p3_readmaint(f)),
        ("conf>=0.6 + pass + 非可读维护(全severity)", lambda f: c(f) >= 0.6 and passed(f) and not is_readmaint(f)),
        ("conf>=0.6 + pass + 非可读维护 + sal>=0.30", lambda f: c(f) >= 0.6 and passed(f) and not is_readmaint(f) and sal(f) >= 0.30),
        ("conf>=0.6 + pass + 非可读维护 + sal>=0.40", lambda f: c(f) >= 0.6 and passed(f) and not is_readmaint(f) and sal(f) >= 0.40),
        ("conf>=0.6 + pass + 非可读维护 + sal>=0.50", lambda f: c(f) >= 0.6 and passed(f) and not is_readmaint(f) and sal(f) >= 0.50),
        ("conf>=0.6 + pass + 非可读维护 + sal>=0.40 + reasonCode=none", lambda f: c(f) >= 0.6 and passed(f) and not is_readmaint(f) and sal(f) >= 0.40 and rc(f) == "none"),
        ("conf>=0.6 + pass + 非可读维护 + sal>=0.40 + 非style_nit/generic/low_salience/dup", lambda f: c(f) >= 0.6 and passed(f) and not is_readmaint(f) and sal(f) >= 0.40 and rc(f) not in ("style_nit", "generic_advice", "low_salience", "duplicate_root_cause")),
        ("conf>=0.6 + pass + 非P3可读维护 + sal>=0.40", lambda f: c(f) >= 0.6 and passed(f) and not is_p3_readmaint(f) and sal(f) >= 0.40),
        ("conf>=0.7 + pass + 非可读维护 + sal>=0.40", lambda f: c(f) >= 0.7 and passed(f) and not is_readmaint(f) and sal(f) >= 0.40),
        ("conf>=0.6 + 非可读维护（无验证器）", lambda f: c(f) >= 0.6 and not is_readmaint(f)),
        ("pass + sal>=0.50 + 非可读维护（无conf）", lambda f: passed(f) and sal(f) >= 0.50 and not is_readmaint(f)),
    ]


def diag_verdicts_aacr(entries):
    bins = collections.defaultdict(lambda: {"n": 0, "has": 0, "pass": 0, "sal": [], "hit": 0, "hit_pass": 0, "n_pass": 0, "hit_fail": 0, "n_fail": 0, "reasons": collections.Counter(), "depth": collections.Counter()})
    for e in entries:
        for g in e["gens"]:
            f = g["feature"]
            if f is None:
                continue
            c = f.get("confidence") or 0
            if c < 0.4:
                b = "<0.4"
            elif c < 0.5:
                b = "0.4-0.5"
            elif c < 0.6:
                b = "0.5-0.6"
            elif c < 0.7:
                b = "0.6-0.7"
            elif c < 0.8:
                b = "0.7-0.8"
            elif c < 0.9:
                b = "0.8-0.9"
            else:
                b = "0.9+"
            d = bins[b]
            d["n"] += 1
            d["hit"] += int(g["hit"])
            if f.get("has_verdict"):
                d["has"] += 1
                d["reasons"][f.get("reasonCode")] += 1
                if isinstance(f.get("salience"), (int, float)):
                    d["sal"].append(f["salience"])
                if f.get("pass"):
                    d["pass"] += 1
                    d["n_pass"] += 1
                    d["hit_pass"] += int(g["hit"])
                else:
                    d["n_fail"] += 1
                    d["hit_fail"] += int(g["hit"])
                d["depth"][f.get("verificationDepth")] += 1
    return bins


def diag_verdicts_crb(records):
    bins = collections.defaultdict(lambda: {"n": 0, "has": 0, "pass": 0, "sal": [], "reasons": collections.Counter(), "depth": collections.Counter()})
    for rec in records.values():
        for f in rec["findings"]:
            c = f.get("confidence") or 0
            if c < 0.4:
                b = "<0.4"
            elif c < 0.5:
                b = "0.4-0.5"
            elif c < 0.6:
                b = "0.5-0.6"
            elif c < 0.7:
                b = "0.6-0.7"
            elif c < 0.8:
                b = "0.7-0.8"
            elif c < 0.9:
                b = "0.8-0.9"
            else:
                b = "0.9+"
            d = bins[b]
            d["n"] += 1
            if f.get("has_verdict"):
                d["has"] += 1
                d["reasons"][f.get("reasonCode")] += 1
                if isinstance(f.get("salience"), (int, float)):
                    d["sal"].append(f["salience"])
                if f.get("pass"):
                    d["pass"] += 1
                d["depth"][f.get("verificationDepth")] += 1
    return bins


def main():
    aacr = {}
    aacr_vstats = {}
    crb = {}
    crb_vstats = {}
    for r in ROUNDS:
        aacr[r], vf, vt = load_aacr_round(r)
        aacr_vstats[str(r)] = {"verdict_matched": vf, "findings": vt, "unverified": vt - vf}
        crb[r], vf2, vt2 = enrich_crb_round(r)
        crb_vstats[str(r)] = {"verdict_matched": vf2, "findings": vt2, "unverified": vt2 - vf2}
        print(f"r{r} AACR verdict {vf}/{vt}; CRB verdict {vf2}/{vt2}", flush=True)

    rule_rows = []
    for name, pred in rules():
        a_per = {str(r): score_aacr(aacr[r], pred) for r in ROUNDS}
        c_per = {str(r): score_crb(crb[r], pred, "core") for r in ROUNDS}
        a_mean = {k: round(sum(a_per[str(r)][k] for r in ROUNDS) / 3, 1) for k in ("findings", "hits", "covered_gt", "P", "R", "B")}
        c_mean = {k: round(sum(c_per[str(r)][k] for r in ROUNDS) / 3, 1) for k in ("findings", "P", "R", "F1", "F2", "TP", "FP", "FN")}
        rule_rows.append({"name": name, "aacr_per_round": a_per, "aacr_mean": a_mean, "crb_per_round": c_per, "crb_mean": c_mean})
        print(
            f"| {name} | AACR {a_mean['P']:.1f}/{a_mean['R']:.1f}/{a_mean['B']:.1f} n={a_mean['findings']:.1f} | "
            f"CRB {c_mean['P']:.1f}/{c_mean['R']:.1f}/{c_mean['F1']:.1f}/{c_mean['F2']:.1f} n={c_mean['findings']:.1f} |",
            flush=True,
        )

    a_diag = {}
    c_diag = {}
    for r in ROUNDS:
        for b, d in diag_verdicts_aacr(aacr[r]).items():
            out = a_diag.setdefault(b, {"n": 0, "has": 0, "pass": 0, "sal": [], "hit": 0, "hit_pass": 0, "n_pass": 0, "hit_fail": 0, "n_fail": 0, "reasons": collections.Counter()})
            out["n"] += d["n"]; out["has"] += d["has"]; out["pass"] += d["pass"]
            out["sal"] += d["sal"]; out["hit"] += d["hit"]; out["hit_pass"] += d["hit_pass"]; out["n_pass"] += d["n_pass"]
            out["hit_fail"] += d["hit_fail"]; out["n_fail"] += d["n_fail"]; out["reasons"].update(d["reasons"])
        for b, d in diag_verdicts_crb(crb[r]).items():
            out = c_diag.setdefault(b, {"n": 0, "has": 0, "pass": 0, "sal": [], "reasons": collections.Counter()})
            out["n"] += d["n"]; out["has"] += d["has"]; out["pass"] += d["pass"]; out["sal"] += d["sal"]; out["reasons"].update(d["reasons"])

    # markdown
    L = []
    L.append("# 高可信离线联合分析：conf>=0.6 + 类别/严重度 + Phase 6 验证（2026-12-31）\n\n")
    L.append("> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；全部复用既有官方 judge 输出与 audit 的 `verification.verdicts`，**不重跑模型/judge**。\n")
    L.append("> 口径：AACR 精确率=命中参考意见的 finding 占比，B=2PR/(P+R)；CRB 为 core profile 候选口径（candidate→finding 近似映射，未映射低相似候选仍按原脚本保留）。未匹配到 verdict 的 finding 视为 `unverified`，不满足 `pass`。\n\n")
    L.append("## verdict 覆盖\n\n| 集/轮 | verdict matched | findings | unverified |\n|---|---:|---:|---:|\n")
    for r in ROUNDS:
        L.append(f"| AACR r{r} | {aacr_vstats[str(r)]['verdict_matched']} | {aacr_vstats[str(r)]['findings']} | {aacr_vstats[str(r)]['unverified']} |\n")
    for r in ROUNDS:
        L.append(f"| CRB r{r} | {crb_vstats[str(r)]['verdict_matched']} | {crb_vstats[str(r)]['findings']} | {crb_vstats[str(r)]['unverified']} |\n")

    L.append("\n## 规则组合（三轮均值）\n\n")
    L.append("| 规则 | AACR P/R/B | AACR findings/轮 | CRB core P/R/F1/F2 | CRB findings/轮 |\n|---|---|---:|---|---:|\n")
    for row in rule_rows:
        a, c = row["aacr_mean"], row["crb_mean"]
        L.append(f"| {row['name']} | {a['P']:.1f}/{a['R']:.1f}/{a['B']:.1f} | {a['findings']:.1f} | {c['P']:.1f}/{c['R']:.1f}/{c['F1']:.1f}/{c['F2']:.1f} | {c['findings']:.1f} |\n")

    L.append("\n## AACR 各置信度档 verdict 诊断（三轮合并）\n\n")
    L.append("| 区间 | findings | has verdict | pass 率 | mean salience | pass 命中率 | fail 命中率 | top reasonCode |\n|---|---:|---:|---:|---:|---:|---:|---|\n")
    for b in ["<0.4", "0.4-0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", "0.8-0.9", "0.9+"]:
        d = a_diag.get(b)
        if not d:
            continue
        hp = d["hit_pass"] / d["n_pass"] * 100 if d["n_pass"] else 0
        hf = d["hit_fail"] / d["n_fail"] * 100 if d["n_fail"] else 0
        L.append(f"| {b} | {d['n']} | {d['has']/d['n']*100:.0f}% | {d['pass']/d['has']*100 if d['has'] else 0:.0f}% | {statistics.mean(d['sal']):.2f} | {hp:.1f}% | {hf:.1f}% | {d['reasons'].most_common(2)} |\n")

    L.append("\n## CRB 各置信度档 verdict 诊断（三轮合并）\n\n")
    L.append("| 区间 | findings | has verdict | pass 率 | mean salience | top reasonCode |\n|---|---:|---:|---:|---:|---|\n")
    for b in ["<0.4", "0.4-0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", "0.8-0.9", "0.9+"]:
        d = c_diag.get(b)
        if not d:
            continue
        L.append(f"| {b} | {d['n']} | {d['has']/d['n']*100:.0f}% | {d['pass']/d['has']*100 if d['has'] else 0:.0f}% | {statistics.mean(d['sal']):.2f} | {d['reasons'].most_common(2)} |\n")

    L.append("\n## 说明\n\n")
    L.append("- **重要**：匹配到 verdict 的最终 findings 中 `pass` 全部为 true（Phase 6 已在前置把 `pass=false` 候选硬丢）；诊断表的 fail 命中率恒为空。因此 `+ pass` 本质只是排除约 5% 未匹配 verdict 的补漏保持未验证项（AACR 45–49/轮、CRB 32–36/轮，数量恰等于 `findingSelection.unverifiedItems`），当前可用的新信号主要是 `salience` 与 `reasonCode`。\n")
    L.append("- `pass` 只表示 Phase 6 事实反驳通过；`salience`/`reasonCode` 来自 Phase 6 verdict。当前默认 `findingSelection.dropReasonCodes=[]`，`low_salience`/`style_nit`/`duplicate_root_cause` 并未被丢弃。\n")
    L.append("- `conf>=0.6 + pass` 会把约 5% 未匹配到 verdict 的 finding（主要是补漏保持未验证项）排除；ACRL/CRB 的 unverified 数量见上表。\n")
    L.append("- 离线近似：AACR 有官方逐条匹配结果，可直接重算；CRB 仍依赖 candidate→finding 文本映射，且 pin 到 core profile。\n")

    (RES / "20261231-high-trust-joint-analysis.md").write_text("".join(L), encoding="utf-8")
    out = {
        "aacr_verdict_stats": aacr_vstats,
        "crb_verdict_stats": crb_vstats,
        "rules": rule_rows,
        "aacr_diag": {k: {**v, "reasons": dict(v["reasons"])} for k, v in a_diag.items()},
        "crb_diag": {k: {**v, "reasons": dict(v["reasons"])} for k, v in c_diag.items()},
    }
    (RES / "20261231-high-trust-joint-analysis.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("wrote", RES / "20261231-high-trust-joint-analysis.md")


if __name__ == "__main__":
    main()
