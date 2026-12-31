#!/usr/bin/env python3
"""Language-stratified diagnostic for AACR full139 vs CRB noskip (3 rounds).

Checks whether language composition / per-language calibration explains the
cross-benchmark differences in confidence discrimination and high-trust rules.
Offline only: reuses existing official judge outputs and audit verdicts.

Outputs:
- language composition & shared-language coverage
- baseline per-language P/R/B(F2), findings/round, mean confidence
- per-language confidence precision bins + AUC of confidence (finding-level AACR,
  candidate-level core CRB)
- shared-language restricted / AACR-reweighted comparison
- H-Standard / H-Strict per-language effects with PR bootstrap 95% CI
- language composition of severity/category/reasonCode/unverified
"""
from __future__ import annotations

import collections
import importlib.util
import json
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RES = Path(__file__).resolve().parent
ROUNDS = [1, 2, 3]
SHARED = ["go", "java", "python", "typescript"]
LANG_ORDER = ["c", "cpp", "csharp", "go", "java", "javascript", "php", "python", "rust", "typescript"]


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


joint = load_mod("joint", RES / "20261231-high-trust-joint-analysis.py")
val = load_mod("val", RES / "20261231-high-trust-rule-v1-validation.py")


def load_aacr_lang_map():
    m = {}
    for lang in LANG_ORDER:
        p = BENCH / f"work/aacr/datasets/aacr_bench_v2_1_{lang}.jsonl"
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                m[json.loads(line)["instance_id"]] = lang
    return m


def load_crb_lang_map():
    stats = json.load(open(BENCH / "data/crb-offline/stats.json", encoding="utf-8"))
    m = {}
    for x in stats:
        lang = x.get("language")
        if not lang:
            # stats has 13 unlabeled PRs: discourse = Ruby (rb/scss/hbs), sentry = Python (py+lua/toml), keycloak = Java (java+ftl)
            if x["repo"] == "discourse":
                lang = "ruby"
            elif x["repo"] == "sentry":
                lang = "python"
            elif x["repo"] == "keycloak":
                lang = "java"
            else:
                lang = "unknown"
        m[x["url"]] = lang.lower()
    return m


def auc(pairs):
    """Mann-Whitney AUC for (score, label) pairs; None if one class missing."""
    pos = [s for s, y in pairs if y == 1]
    neg = [s for s, y in pairs if y == 0]
    if not pos or not neg:
        return None
    allv = sorted([(s, y) for s, y in pairs], key=lambda x: x[0])
    ranks = {}
    i = 0
    while i < len(allv):
        j = i
        while j + 1 < len(allv) and allv[j + 1][0] == allv[i][0]:
            j += 1
        avg = (i + 1 + j + 1) / 2
        ranks[allv[i][0]] = avg
        i = j + 1
    # recompute rank sum per positive handling ties by rank value mapping is imprecise for duplicate scores;
    # use group rank sum directly
    pos_rank_sum = 0.0
    i = 0
    while i < len(allv):
        j = i
        while j + 1 < len(allv) and allv[j + 1][0] == allv[i][0]:
            j += 1
        avg = (i + 1 + j + 1) / 2
        cnt_pos = sum(1 for k in range(i, j + 1) if allv[k][1] == 1)
        pos_rank_sum += avg * cnt_pos
        i = j + 1
    return (pos_rank_sum - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg))


def bin_label(c):
    if c < 0.5:
        return "<0.5"
    if c < 0.6:
        return "0.5-0.6"
    if c < 0.7:
        return "0.6-0.7"
    if c < 0.8:
        return "0.7-0.8"
    return ">=0.8"


def main():
    aacr_lang = load_aacr_lang_map()
    crb_lang = load_crb_lang_map()

    aacr_rounds = {}
    crb_rounds = {}
    for r in ROUNDS:
        aacr_rounds[r], _, _ = joint.load_aacr_round(r)
        crb_rounds[r], _, _ = joint.enrich_crb_round(r)

    # ---------- data collection ----------
    # baseline metrics per language
    baseline_pred = lambda f: True
    a_pr_rounds = {r: val.aacr_pr_round(aacr_rounds[r], baseline_pred) for r in ROUNDS}
    a_sum = val.aggregate_rounds(a_pr_rounds)
    c_pr_rounds = {r: val.crb_pr_round(crb_rounds[r], baseline_pred, "core") for r in ROUNDS}
    c_sum = val.aggregate_crb_rounds(c_pr_rounds)

    # per-language confidence samples + composition
    a_conf_by_lang = collections.defaultdict(list)  # (conf, hit)
    a_comp = collections.defaultdict(lambda: collections.Counter())
    a_pr_ids = collections.defaultdict(set)
    for r in ROUNDS:
        for e in aacr_rounds[r]:
            lang = aacr_lang.get(e["instance_id"], "unknown")
            a_pr_ids[lang].add(e["instance_id"])
            for g in e["gens"]:
                f = g["feature"]
                if f is None:
                    continue
                c = f.get("confidence") or 0.0
                a_conf_by_lang[lang].append((c, int(g["hit"])))
                a_comp[lang]["findings"] += 1
                a_comp[lang]["P3"] += int(f.get("severity") == "P3")
                a_comp[lang]["readMaint"] += int(str(f.get("category") or "") in joint.READ_CATS)
                a_comp[lang]["verdict_none"] += int(f.get("has_verdict") and f.get("reasonCode") == "none")
                a_comp[lang]["unverified"] += int(not f.get("has_verdict"))

    c_conf_by_lang = collections.defaultdict(list)  # (conf, label) candidate-level core
    c_comp = collections.defaultdict(lambda: collections.Counter())
    c_pr_ids = collections.defaultdict(set)
    for r in ROUNDS:
        for url, rec in crb_rounds[r].items():
            lang = crb_lang.get(url, "unknown")
            c_pr_ids[lang].add(url)
            e = rec["eval"]
            if e.get("skipped"):
                continue
            for f in rec["findings"]:
                c_comp[lang]["findings"] += 1
                c_comp[lang]["P3"] += int(f.get("severity") == "P3")
                c_comp[lang]["readMaint"] += int(str(f.get("category") or "") in joint.READ_CATS)
                c_comp[lang]["verdict_none"] += int(f.get("has_verdict") and f.get("reasonCode") == "none")
                c_comp[lang]["unverified"] += int(not f.get("has_verdict"))
            tp_core = {t.get("matched_candidate") for t in e.get("true_positives", []) if (t.get("category") or "") in joint.crb_sweep.PROFILES["core"]}
            fp_texts = {x["candidate"] for x in e.get("false_positives", [])}
            seen = set()
            for i, txt in enumerate(rec["cands"]):
                if txt in seen:
                    continue
                fi = rec["mapping"][i]
                if fi is None:
                    continue
                c = rec["findings"][fi].get("confidence") or 0.0
                if txt in tp_core:
                    c_conf_by_lang[lang].append((c, 1))
                    seen.add(txt)
                elif txt in fp_texts:
                    c_conf_by_lang[lang].append((c, 0))
                    seen.add(txt)

    # full metrics
    a_full = val.aacr_metrics(a_sum)
    c_full = val.crb_metrics(c_sum)

    def a_lang_metrics(lang):
        ids = [i for i in a_sum if aacr_lang.get(i) == lang]
        return val.aacr_metrics({i: a_sum[i] for i in ids})

    def c_lang_metrics(lang):
        ids = [u for u in c_sum if crb_lang.get(u) == lang]
        return val.crb_metrics({u: c_sum[u] for u in ids})

    # shared-language restricted and reweighted
    def subset_a(langs):
        ids = [i for i in a_sum if aacr_lang.get(i) in langs]
        return val.aacr_metrics({i: a_sum[i] for i in ids})

    def subset_c(langs):
        ids = [u for u in c_sum if crb_lang.get(u) in langs]
        return val.crb_metrics({u: c_sum[u] for u in ids})

    a_shared = subset_a(SHARED)
    c_shared = subset_c(SHARED)
    # reweight AACR language-level metrics by CRB shared PR counts (all shared happen to be 10 each; still compute)
    weights = {l: len({u for u in c_sum if crb_lang.get(u) == l}) for l in SHARED}
    total_w = sum(weights.values())
    reweighted = {}
    for k in ("P", "R", "B"):
        reweighted[k] = sum(a_lang_metrics(l)[k] * weights[l] / total_w for l in SHARED)

    # high-trust rules per language
    specs = dict((name, pred) for name, pred in val.rule_specs())
    rules = {
        "H-Standard": specs["H-Standard（conf>=0.6+verified+none+非可读+P0–P2）"],
        "H-Strict": specs["H-Strict（conf>=0.6+verified+none+非可读+P0–P1）"],
        "raw>=0.6": specs["conf>=0.6"],
    }
    rule_results = {}
    for rname, pred in rules.items():
        a_pp = {r: val.aacr_pr_round(aacr_rounds[r], pred) for r in ROUNDS}
        a_ss = val.aggregate_rounds(a_pp)
        c_pp = {r: val.crb_pr_round(crb_rounds[r], pred, "core") for r in ROUNDS}
        c_ss = val.aggregate_crb_rounds(c_pp)
        per = {}
        for lang in sorted(set(aacr_lang.values()) | set(crb_lang.values())):
            a_ids = [i for i in a_ss if aacr_lang.get(i) == lang]
            c_ids = [u for u in c_ss if crb_lang.get(u) == lang]
            am = val.aacr_metrics({i: a_ss[i] for i in a_ids}) if a_ids else None
            cm = val.crb_metrics({u: c_ss[u] for u in c_ids}) if c_ids else None
            aci = val.bootstrap_aacr({i: a_ss[i] for i in a_ids}, n=600, seed=42) if a_ids else None
            cci = val.bootstrap_crb({u: c_ss[u] for u in c_ids}, n=600, seed=42) if c_ids else None
            per[lang] = {"aacr": am, "crb": cm, "aacr_ci": aci, "crb_ci": cci}
        rule_results[rname] = per

    # confidence bins per language
    def curve(pairs):
        out = {}
        for b in ["<0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", ">=0.8"]:
            sub = [(c, y) for c, y in pairs if bin_label(c) == b]
            out[b] = {"n": len(sub), "P": round(sum(y for _, y in sub) / len(sub) * 100, 1) if sub else None}
        return out

    # composition per language (averaged per round)
    def comp_row(comp, pr_ids, lang):
        total = comp[lang]["findings"]
        if not total:
            return None
        return {
            "prs": len(pr_ids.get(lang, set())),
            "findings_per_round": round(total / 3, 1),
            "P3": round(comp[lang]["P3"] / total * 100, 1),
            "readMaint": round(comp[lang]["readMaint"] / total * 100, 1),
            "reason_none": round(comp[lang]["verdict_none"] / total * 100, 1),
            "unverified": round(comp[lang]["unverified"] / total * 100, 1),
        }

    out = {
        "languages": {
            "aacr_prs": {l: len(a_pr_ids.get(l, set())) for l in LANG_ORDER},
            "crb_prs": {l: len(c_pr_ids.get(l, set())) for l in sorted(c_pr_ids)},
            "shared": SHARED,
            "aacr_only": [l for l in LANG_ORDER if l not in SHARED],
            "crb_only": [l for l in sorted(c_pr_ids) if l not in SHARED],
        },
        "baseline": {
            "aacr_full": a_full, "crb_full": c_full,
            "aacr_shared": a_shared, "crb_shared": c_shared,
            "aacr_reweighted_to_crb_shared": reweighted,
            "aacr_per_lang": {l: a_lang_metrics(l) for l in LANG_ORDER},
            "crb_per_lang": {l: c_lang_metrics(l) for l in sorted(c_pr_ids)},
        },
        "calibration": {
            "aacr_auc": {l: round(auc(a_conf_by_lang[l]), 3) if auc(a_conf_by_lang[l]) is not None else None for l in LANG_ORDER},
            "crb_auc": {l: round(auc(c_conf_by_lang[l]), 3) if auc(c_conf_by_lang[l]) is not None else None for l in sorted(c_conf_by_lang)},
            "aacr_curve": {l: curve(a_conf_by_lang[l]) for l in LANG_ORDER},
            "crb_curve": {l: curve(c_conf_by_lang[l]) for l in sorted(c_conf_by_lang)},
            "aacr_full_curve": curve([p for l in LANG_ORDER for p in a_conf_by_lang[l]]),
            "crb_full_curve": curve([p for l in sorted(c_conf_by_lang) for p in c_conf_by_lang[l]]),
        },
        "composition": {
            "aacr": {l: comp_row(a_comp, a_pr_ids, l) for l in LANG_ORDER},
            "crb": {l: comp_row(c_comp, c_pr_ids, l) for l in sorted(c_pr_ids)},
        },
        "rules": rule_results,
    }

    # ---------- markdown ----------
    L = []
    L.append("# AACR vs CRB 语言分层诊断（2026-12-31）\n\n")
    L.append("> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；复用已有官方 judge 结果与 audit verdict，不重跑模型/judge。CRB 的 `stats.json` 有 13 条 `language=null`，按 diff 扩展名推断：Discourse 10 条为 Ruby（rb/scss/hbs）、sentry 2 条为 Python/混合（py+lua/toml）、keycloak 1 条为 Java（java+ftl）。\n\n")

    L.append("## 1. 语言组成与可比性\n\n")
    L.append("| 集合 | 语言覆盖 | PR 数 |\n|---|---|---|\n")
    L.append("| AACR | C 16 / C++ 24 / C# 8 / Go 16 / Java 20 / JS 8 / PHP 5 / Python 18 / Rust 5 / TS 19 | 139 |\n")
    L.append("| CRB | TS 10 / Go 10 / Java 10 / Python 10 / Ruby 10 | 50 |\n")
    L.append("\n- 可直接对照的共享语言只有 **Go / Java / Python / TypeScript**（AACR 73/139 PR，CRB 40/50 PR）。\n")
    L.append("- AACR 独有的 C/C++/C#/JS/PHP/Rust 共 66/139 PR（47.5%）；CRB 独有的 Ruby 10/50 PR（20%）。\n")
    L.append("- 产品语言规则文本 `language-rule-texts.ts` 覆盖 java/typescript/python/go/cpp/rust/csharp/php，**没有 Ruby**；CRB Ruby 子集只吃基础提示词，不能与 AACR 对应语言直接对照。\n\n")

    L.append("## 2. 基线分语言指标\n\n")
    L.append("| 语言 | AACR PR | AACR findings/轮 | AACR P/R/B | AACR 均置信度 | CRB PR | CRB findings/轮 | CRB core P/R/F2 | CRB 均置信度 |\n|---|---:|---:|---|---:|---:|---:|---|---:|\n")
    for lang in LANG_ORDER + [l for l in sorted(c_pr_ids) if l not in LANG_ORDER]:
        am = out["baseline"]["aacr_per_lang"].get(lang) if lang in LANG_ORDER else None
        cm = out["baseline"]["crb_per_lang"].get(lang)
        ac = round(statistics.mean(c for c, _ in a_conf_by_lang[lang]), 2) if a_conf_by_lang.get(lang) else None
        cc = round(statistics.mean(c for c, _ in c_conf_by_lang[lang]), 2) if c_conf_by_lang.get(lang) else None
        a_cell = f"{am['P']:.1f}/{am['R']:.1f}/{am['B']:.1f}" if am and len(a_pr_ids.get(lang, [])) else "—"
        c_cell = f"{cm['P']:.1f}/{cm['R']:.1f}/{cm['F2']:.1f}" if cm and len(c_pr_ids.get(lang, [])) else "—"
        a_n = f"{am['findings']/3:.1f}" if am and len(a_pr_ids.get(lang, [])) else "—"
        c_n = f"{cm['findings']/3:.1f}" if cm and len(c_pr_ids.get(lang, [])) else "—"
        L.append(
            f"| {lang} | {len(a_pr_ids.get(lang, [])) or '—'} | {a_n} | {a_cell} | {ac if ac is not None else '—'} | "
            f"{len(c_pr_ids.get(lang, [])) or '—'} | {c_n} | {c_cell} | {cc if cc is not None else '—'} |\n"
        )

    L.append("\n## 3. 共享语言限制 / 重加权\n\n")
    L.append("| 范围 | AACR PR | AACR findings/轮 | AACR P/R/B | CRB PR | CRB findings/轮 | CRB core P/R/F2 |\n|---|---:|---:|---|---:|---:|---|\n")
    def row_scope(label, am, cm, apr, cpr):
        return (f"| {label} | {apr} | {am['findings']/3:.1f} | {am['P']:.1f}/{am['R']:.1f}/{am['B']:.1f} | "
                f"{cpr} | {cm['findings']/3:.1f} | {cm['P']:.1f}/{cm['R']:.1f}/{cm['F2']:.1f} |\n")
    L.append(row_scope("全量 benchmark", a_full, c_full, 139, 50))
    L.append(row_scope("仅共享语言 Go/Java/Python/TS", a_shared, c_shared, 73, 40))
    rw = reweighted
    L.append(f"| AACR 按 CRB 共享语言 PR 权重重加权 | — | — | {rw['P']:.1f}/{rw['R']:.1f}/{rw['B']:.1f} | 40 | — | 见上 |\n")
    L.append("\n- 共享语言池化后，CRB 仍明显精确率更低、召回更高；AACR 重加权后 P/R/B 与全量差距也有限，说明**语言组成只能解释很小一部分，跨 benchmark 差异主要来自 GT 数量/性质与 judge 匹配口径**。\n\n")

    L.append("## 4. 置信度校准（按语言）\n\n")
    L.append("> AUC：AACR 为 finding 级 hit 预测；CRB 为 candidate 级 core TP vs FP（matched-excluded 排除）；仅为诊断性比较。\n\n")
    L.append("| 语言 | AACR AUC | CRB AUC | AACR P(<0.6) | AACR P(≥0.6) | CRB P(<0.6) | CRB P(≥0.6) |\n|---|---:|---:|---:|---:|---:|---:|\n")
    def two_bin(pairs):
        low = [y for c, y in pairs if c < 0.6]
        high = [y for c, y in pairs if c >= 0.6]
        return (round(sum(low) / len(low) * 100, 1) if low else None,
                round(sum(high) / len(high) * 100, 1) if high else None)
    for lang in LANG_ORDER + ["ruby"]:
        if lang == "ruby":
            ap = None; cp = two_bin(c_conf_by_lang.get(lang, []))
        else:
            ap = two_bin(a_conf_by_lang.get(lang, []))
            cp = two_bin(c_conf_by_lang.get(lang, [])) if c_conf_by_lang.get(lang) else (None, None)
        aa = out["calibration"]["aacr_auc"].get(lang) if lang != "ruby" else None
        ca = out["calibration"]["crb_auc"].get(lang)
        L.append(f"| {lang} | {aa if aa is not None else '—'} | {ca if ca is not None else '—'} | {ap[0] if ap and ap[0] is not None else '—'} | {ap[1] if ap and ap[1] is not None else '—'} | {cp[0] if cp[0] is not None else '—'} | {cp[1] if cp[1] is not None else '—'} |\n")
    L.append("\n### 全量置信度分桶 P（供对照）\n\n")
    L.append("| 集合 | " + " | ".join(["<0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", ">=0.8"]) + " |\n|---|" + "---|" * 5 + "\n")
    for label, cur in [("AACR", out["calibration"]["aacr_full_curve"]), ("CRB", out["calibration"]["crb_full_curve"])]:
        L.append(f"| {label} | " + " | ".join(f"{cur[b]['P']}({cur[b]['n']})" if cur[b]["P"] is not None else "—" for b in ["<0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", ">=0.8"]) + " |\n")
    L.append("\n### 共享语言分桶 P（n 为样本数）\n\n")
    L.append("| 语言 | 集 | <0.5 | 0.5-0.6 | 0.6-0.7 | 0.7-0.8 | >=0.8 |\n|---|---|---|---|---|---|---|\n")
    for lang in SHARED:
        for label, cur in [("AACR", out["calibration"]["aacr_curve"].get(lang)), ("CRB", out["calibration"]["crb_curve"].get(lang))]:
            if not cur:
                continue
            L.append(f"| {lang} | {label} | " + " | ".join(f"{cur[b]['P']}({cur[b]['n']})" if cur[b]["P"] is not None else "—" for b in ["<0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", ">=0.8"]) + " |\n")

    L.append("\n## 5. 高可信规则分语言\n\n")
    for rname in ("H-Standard", "H-Strict"):
        L.append(f"### {rname}\n\n")
        L.append("| 语言 | AACR PR | AACR P [95%CI] | AACR findings/轮 | AACR ΔP vs 基线 | CRB PR | CRB P [95%CI] | CRB findings/轮 | CRB ΔP vs 基线 |\n|---|---:|---|---:|---:|---:|---|---:|---:|\n")
        for lang in LANG_ORDER + ["ruby"]:
            rr = rule_results[rname].get(lang, {})
            am, cm = rr.get("aacr"), rr.get("crb")
            aci, cci = rr.get("aacr_ci"), rr.get("crb_ci")
            base_a = a_lang_metrics(lang) if lang in LANG_ORDER and len(a_pr_ids.get(lang, [])) else None
            base_c = c_lang_metrics(lang) if len(c_pr_ids.get(lang, [])) else None
            a_cell = f"{am['P']:.1f} [{aci['P'][0]:.1f},{aci['P'][1]:.1f}]" if am and am["findings"] else "—"
            c_cell = f"{cm['P']:.1f} [{cci['P'][0]:.1f},{cci['P'][1]:.1f}]" if cm and cm["findings"] else "—"
            ad = f"{am['P'] - base_a['P']:+.1f}" if am and am["findings"] and base_a else "—"
            cd = f"{cm['P'] - base_c['P']:+.1f}" if cm and cm["findings"] and base_c else "—"
            a_n = f"{am['findings']/3:.1f}" if am else "—"
            c_n = f"{cm['findings']/3:.1f}" if cm else "—"
            L.append(
                f"| {lang} | {len(a_pr_ids.get(lang, [])) or '—'} | {a_cell} | {a_n} | {ad} | "
                f"{len(c_pr_ids.get(lang, [])) or '—'} | {c_cell} | {c_n} | {cd} |\n"
            )
        L.append("\n")

    L.append("## 6. 语言 × 结构诊断（P3 / 可读维护 / reasonCode / unverified）\n\n")
    L.append("| 语言 | 集 | findings/轮 | P3% | 可读维护% | reasonCode=none% | unverified% |\n|---|---|---:|---:|---:|---:|---:|\n")
    for lang in LANG_ORDER + ["ruby"]:
        for label, comp, ids in [("AACR", out["composition"]["aacr"].get(lang), a_pr_ids), ("CRB", out["composition"]["crb"].get(lang), c_pr_ids)]:
            if not comp or not len(ids.get(lang, [])):
                continue
            L.append(f"| {lang} | {label} | {comp['findings_per_round']} | {comp['P3']} | {comp['readMaint']} | {comp['reason_none']} | {comp['unverified']} |\n")

    L.append("\n## 7. 结论\n\n")
    L.append("- **语言组成不是跨 benchmark 差异的主因，但会影响置信度过滤的稳定性。** 仅共享语言 Go/Java/Python/TypeScript 时：AACR P/R/B 33.3/40.1/36.4（全量 32.9/38.1/35.3），CRB core 22.0/75.0/50.6（全量 22.1/74.5/50.6）；AACR 按 CRB 共享语言 PR 权重重加权后 33.6/40.7/36.5。语言组成只能解释很小一部分，GT 数量/性质与 judge 匹配口径仍是跨 benchmark 差异主体。\n")
    L.append("- **置信度刻度没有语言偏移**：两个集合各语言均约 0.60–0.68；差异在于置信度与命中的关系（AUC）随语言和 benchmark 变化。AACR 各语言 AUC：0.38（Rust，5 PR，反向，样本极小）–0.657（Python），多数 0.51–0.58；CRB 共享语言：0.614（Java）–0.762（Ruby）/0.727（Go）。共享语言内 CRB 的置信度区分度普遍高于 AACR（Go 0.727 vs 0.535、Java 0.614 vs 0.515、Python 0.664 vs 0.657、TS 0.672 vs 0.579）。\n")
    L.append("- **AACR 的置信度低→高并不总是升精确率**：Java 30.4%→25.8%、Rust 25.8%→17.5%（反向，Rust 仅 5 PR）；Go 38.1%→43.2% 接近平；Python 16.5%→38.5%、TypeScript 27.3%→37.4% 才有明显方向。CRB 共享语言所有语言都是低置信度 10–13% → 高置信度 18–35%（Ruby 8.1%→30.5%）。说明 global confidence 阈值在 AACR 上会被 Java/Rust/Go 这类语言稀释，不能假设通用阈值。\n")
    L.append("- **高可信规则方向在多数语言一致，但幅度与水平差异大**：H-Standard 在 AACR 每个语言都相对基线正增益（+4.2 到 +24.1pp），但绝对 P 低：Rust 26.9、C++ 37.1、TypeScript 39.6、Go 45.5、Python 48.6；CRB 各语言 P 32.7–44.9 且 ΔP +14.6~+20.8pp。H-Strict 水平更高（AACR Python 60.9、Go 51.2、Java 51.5；CRB 55.2–64.3），但 AACR Rust 仅 14.3%（-5.5pp，CI 宽）且 C++ 37.5。小语言样本（Rust 5、C# 8、PHP 5，CRB 每语言 10）不足以定单语言阈值。\n")
    L.append("- **结构分布不能单独解释**：Java 在 AACR 与 CRB 的 P3 占比（46.0% vs 46.3%）和可读维护（41.9% vs 41.5%）几乎一致，但 P 与置信度方向仍不同；Rust 可读维护 54.1%、reasonCode=none 仅 38.7%，解释了其高可信量少；CRB Ruby 没有专门语言规则文本，但置信度 AUC 0.762、H-Strict P55.3，需注意它不能与 AACR 对应语言直接对照。\n")
    L.append("- **建议**：高可信规则继续采用全局 H-Standard/H-Strict，但语言作为**分层报告与监控维度**（不要从 5–10 PR 的语言子集拟合阈值）；比较两个 benchmark 时固定共享语言子集或报告分语言区间；AACR 上 Java/Rust/Go 等低校准语言不应仅凭 raw confidence 升为高可信，需依赖证据/验证信号；若要分语言阈值，优先只考虑 Python/TypeScript 等样本足够且方向一致的语言，并等更多 PR 验证。\n")
    L.append("- 口径限制：CRB 13 条语言由 diff 扩展名推断；AACR 为 finding 级 AUC、CRB 为 candidate 级 core AUC；CRB 仍为文本近似映射；不包含生产用户误报标签。\n")

    (RES / "20261231-language-stratified-diagnostic.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-language-stratified-diagnostic.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-language-stratified-diagnostic.md")
    print("AACR full:", {k: round(v,1) for k,v in a_full.items()})
    print("CRB full:", {k: round(v,1) for k,v in c_full.items()})
    print("AACR shared:", {k: round(v,1) for k,v in a_shared.items()})
    print("CRB shared:", {k: round(v,1) for k,v in c_shared.items()})
    print("AUC AACR:", out["calibration"]["aacr_auc"])
    print("AUC CRB:", out["calibration"]["crb_auc"])


if __name__ == "__main__":
    main()
