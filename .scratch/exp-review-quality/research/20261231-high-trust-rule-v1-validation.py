#!/usr/bin/env python3
"""High-trust rule v1: definition + offline validation (AACR full139 + CRB noskip, 3 rounds).

Rule v1 (selected from 20261231-high-trust-joint-analysis, no production feedback):
  H-Strict:   raw confidence >= 0.6
              AND has Phase 6 verdict & pass=true
              AND reasonCode == "none"
              AND category not in {可读性, 可维护, 可维护性}
              AND severity in {P0, P1}
  H-Standard: same but severity in {P0, P1, P2}
Truthful caveat: all retained findings with a matched verdict already have pass=true
(failed candidates were hard-dropped before output); `verified` just excludes the ~5%
repair unverified findings. Salience>=0.4 adds nothing once reasonCode=none is required
(all reasonCode=none verdicts already have salience>=0.4 in this data).

Validation: 3-round mean, per-round range, 5-fold grouped by PR, PR-level bootstrap 95% CI,
AACR per-language breakdown. No judge/model rerun; CRB candidate->finding mapping approximate.
"""
from __future__ import annotations

import collections
import importlib.util
import json
import math
import random
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RES = Path(__file__).resolve().parent
ROUNDS = [1, 2, 3]
READ_CATS = ("可读性", "可维护", "可维护性")

spec = importlib.util.spec_from_file_location(
    "joint", str(RES / "20261231-high-trust-joint-analysis.py")
)
joint = importlib.util.module_from_spec(spec)
spec.loader.exec_module(joint)

A_METRICS = BENCH / "results/2026-12-30-aacr-v21-gateway-full139-nofilter"


def load_language_map():
    m = {}
    for lang in ["c", "cpp", "csharp", "go", "java", "javascript", "php", "python", "rust", "typescript"]:
        p = BENCH / f"work/aacr/datasets/aacr_bench_v2_1_{lang}.jsonl"
        if p.exists():
            for line in p.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    m[json.loads(line)["instance_id"]] = lang
    return m


def is_readmaint(f):
    return str(f.get("category") or "") in READ_CATS


def verified_pass(f):
    return f.get("has_verdict") is True and f.get("pass") is True


def rule_specs():
    def base(f, sev, use_reason=True, conf=0.6):
        return (
            (f.get("confidence") or 0) >= conf
            and verified_pass(f)
            and f.get("severity") in sev
            and not is_readmaint(f)
            and (not use_reason or f.get("reasonCode") == "none")
        )
    return [
        ("基线（不过滤）", lambda f: True),
        ("conf>=0.6", lambda f: (f.get("confidence") or 0) >= 0.6),
        ("H-Standard（conf>=0.6+verified+none+非可读+P0–P2）", lambda f: base(f, ("P0", "P1", "P2"))),
        ("H-Strict（conf>=0.6+verified+none+非可读+P0–P1）", lambda f: base(f, ("P0", "P1"))),
        ("H-Standard 无 reasonCode 门（敏感性）", lambda f: base(f, ("P0", "P1", "P2"), use_reason=False)),
        ("H-Strict + sal>=0.40（敏感性）", lambda f: base(f, ("P0", "P1")) and (f.get("salience") or 0) >= 0.40),
        ("H-Strict conf>=0.7（敏感性）", lambda f: base(f, ("P0", "P1"), conf=0.7)),
    ]


# ---------- AACR ----------
def aacr_pr_round(aacr_entries, pred):
    """Return per-PR stats for one round: {iid: {findings, hits, covered, expected}}."""
    out = {}
    for e in aacr_entries:
        row = out.setdefault(e["instance_id"], {"findings": 0, "hits": 0, "covered": 0, "expected": e["expected_gt"]})
        row["expected"] = e["expected_gt"]
        cov = set()
        for g in e["gens"]:
            f = g["feature"]
            if f is None or not pred(f):
                continue
            row["findings"] += 1
            row["hits"] += int(g["hit"])
            for idx in g["matched"]:
                cov.add(int(idx))
        row["covered"] += len(cov)
    return out


def aggregate_rounds(per_round):
    """per_round: {r: {iid: stats}} -> {iid: summed stats}."""
    agg = {}
    for r in ROUNDS:
        for iid, s in per_round[r].items():
            a = agg.setdefault(iid, {"findings": 0, "hits": 0, "covered": 0, "expected": 0})
            for k in a:
                a[k] += s.get(k, 0)
    return agg


def aacr_metrics(summed):
    f = sum(x["findings"] for x in summed.values())
    h = sum(x["hits"] for x in summed.values())
    c = sum(x["covered"] for x in summed.values())
    e = sum(x["expected"] for x in summed.values())
    if e == 0 and len(summed) > 0:
        # expected was summed only once per PR? aggregate_rounds sums expected per round (3x)
        pass
    p = h / f * 100 if f else 0.0
    r = c / e * 100 if e else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return {"findings": f, "hits": h, "covered": c, "expected": e, "P": p, "R": r, "B": b}


def bootstrap_aacr(summed, n=1500, seed=42):
    keys = sorted(summed)
    if not keys:
        return {}
    rng = random.Random(seed)
    ps, rs, bs = [], [], []
    for _ in range(n):
        idx = [rng.choice(keys) for _ in keys]
        f = sum(summed[k]["findings"] for k in idx)
        h = sum(summed[k]["hits"] for k in idx)
        c = sum(summed[k]["covered"] for k in idx)
        e = sum(summed[k]["expected"] for k in idx)
        p = h / f * 100 if f else 0.0
        r = c / e * 100 if e else 0.0
        b = 2 * p * r / (p + r) if p + r else 0.0
        ps.append(p); rs.append(r); bs.append(b)
    def ci(arr):
        arr = sorted(arr)
        return [round(arr[int(len(arr) * 0.025)], 1), round(arr[int(len(arr) * 0.975)], 1)]
    return {"P": ci(ps), "R": ci(rs), "B": ci(bs)}


# ---------- CRB ----------
def crb_pr_round(records, pred, profile="core"):
    """Per-URL TP/FP/FN/findings for one round (same semantics as crb_sweep.score)."""
    out = {}
    for url, rec in records.items():
        e = rec["eval"]
        if e.get("skipped"):
            out[url] = {"TP": 0, "FP": 0, "FN": 0, "findings": 0}
            continue
        kept = {
            i for i in range(len(rec["cands"]))
            if rec["mapping"][i] is None or pred(rec["findings"][rec["mapping"][i]])
        }
        groups_kept = {rec["gid"][i] for i in kept}
        tp = fp = fn = 0
        for t in e.get("true_positives", []):
            idxs = rec["text_idx"].get(t.get("matched_candidate"), [])
            alive = any(rec["gid"][i] in groups_kept for i in idxs)
            cat = t.get("category") or ""
            if cat in joint.crb_sweep.PROFILES[profile]:
                if alive:
                    tp += 1
                else:
                    fn += 1
        for f in e.get("false_negatives", []):
            if (f.get("category") or "") in joint.crb_sweep.PROFILES[profile]:
                fn += 1
        fp_texts = {x["candidate"] for x in e.get("false_positives", [])}
        for t in fp_texts:
            if any(i in kept for i in rec["text_idx"].get(t, [])):
                fp += 1
        n = sum(1 for f in rec["findings"] if pred(f))
        out[url] = {"TP": tp, "FP": fp, "FN": fn, "findings": n}
    return out


def aggregate_crb_rounds(per_round):
    agg = {}
    for r in ROUNDS:
        for url, s in per_round[r].items():
            a = agg.setdefault(url, {"TP": 0, "FP": 0, "FN": 0, "findings": 0})
            for k in a:
                a[k] += s.get(k, 0)
    return agg


def crb_metrics(summed):
    tp = sum(x["TP"] for x in summed.values())
    fp = sum(x["FP"] for x in summed.values())
    fn = sum(x["FN"] for x in summed.values())
    f = sum(x["findings"] for x in summed.values())
    p = tp / (tp + fp) * 100 if tp + fp else 0.0
    r = tp / (tp + fn) * 100 if tp + fn else 0.0
    f1 = 2 * p * r / (p + r) if p + r else 0.0
    f2 = 5 * p * r / (4 * p + r) if 4 * p + r else 0.0
    return {"TP": tp, "FP": fp, "FN": fn, "findings": f, "P": p, "R": r, "F1": f1, "F2": f2}


def bootstrap_crb(summed, n=1500, seed=42):
    keys = sorted(summed)
    if not keys:
        return {}
    rng = random.Random(seed)
    ps, rs, f2s = [], [], []
    for _ in range(n):
        idx = [rng.choice(keys) for _ in keys]
        tp = sum(summed[k]["TP"] for k in idx)
        fp = sum(summed[k]["FP"] for k in idx)
        fn = sum(summed[k]["FN"] for k in idx)
        p = tp / (tp + fp) * 100 if tp + fp else 0.0
        r = tp / (tp + fn) * 100 if tp + fn else 0.0
        f2 = 5 * p * r / (4 * p + r) if 4 * p + r else 0.0
        ps.append(p); rs.append(r); f2s.append(f2)
    def ci(arr):
        arr = sorted(arr)
        return [round(arr[int(len(arr) * 0.025)], 1), round(arr[int(len(arr) * 0.975)], 1)]
    return {"P": ci(ps), "R": ci(rs), "F2": ci(f2s)}


def main():
    lang_map = load_language_map()
    aacr_rounds = {}
    crb_rounds = {}
    for r in ROUNDS:
        aacr_rounds[r], vf, vt = joint.load_aacr_round(r)
        crb_rounds[r], vf2, vt2 = joint.enrich_crb_round(r)
        print(f"loaded r{r}: AACR {vf}/{vt}, CRB {vf2}/{vt2}", flush=True)

    # PR folds (grouped by PR across rounds); AACR stratified by language
    all_iids = sorted({e["instance_id"] for r in ROUNDS for e in aacr_rounds[r]})
    by_lang = collections.defaultdict(list)
    for iid in all_iids:
        by_lang[lang_map.get(iid, "unknown")].append(iid)
    aacr_fold = {}
    for lang, iids in sorted(by_lang.items()):
        for i, iid in enumerate(sorted(iids)):
            aacr_fold[iid] = i % 5
    crb_urls = sorted({u for r in ROUNDS for u in crb_rounds[r]})
    crb_fold = {u: i % 5 for i, u in enumerate(crb_urls)}

    results = []
    for name, pred in rule_specs():
        a_pr = {r: aacr_pr_round(aacr_rounds[r], pred) for r in ROUNDS}
        a_sum = aggregate_rounds(a_pr)
        a_mean = aacr_metrics(a_sum)
        a_rounds = {str(r): aacr_metrics(a_pr[r]) for r in ROUNDS}
        a_boot = bootstrap_aacr(a_sum)
        a_folds = {}
        for k in range(5):
            summed = {iid: s for iid, s in a_sum.items() if aacr_fold[iid] == k}
            a_folds[str(k + 1)] = aacr_metrics(summed) if summed else {"P": 0, "R": 0, "B": 0, "findings": 0}
        c_pr = {r: crb_pr_round(crb_rounds[r], pred, "core") for r in ROUNDS}
        c_sum = aggregate_crb_rounds(c_pr)
        c_mean = crb_metrics(c_sum)
        c_rounds = {str(r): crb_metrics(c_pr[r]) for r in ROUNDS}
        c_boot = bootstrap_crb(c_sum)
        c_folds = {}
        for k in range(5):
            summed = {u: s for u, s in c_sum.items() if crb_fold[u] == k}
            c_folds[str(k + 1)] = crb_metrics(summed) if summed else {"P": 0, "R": 0, "F1": 0, "F2": 0, "findings": 0}
        results.append({
            "name": name,
            "aacr": {
                "pooled": a_mean, "per_round": a_rounds, "bootstrap_95ci": a_boot,
                "folds": a_folds,
                "fold_P_range": [min(v["P"] for v in a_folds.values()), max(v["P"] for v in a_folds.values())],
                "round_P_range": [min(v["P"] for v in a_rounds.values()), max(v["P"] for v in a_rounds.values())],
            },
            "crb": {
                "pooled": c_mean, "per_round": c_rounds, "bootstrap_95ci": c_boot,
                "folds": c_folds,
                "fold_P_range": [min(v["P"] for v in c_folds.values()), max(v["P"] for v in c_folds.values())],
                "round_P_range": [min(v["P"] for v in c_rounds.values()), max(v["P"] for v in c_rounds.values())],
            },
        })
        print(
            f"| {name} | AACR {a_mean['P']:.1f}/{a_mean['R']:.1f}/{a_mean['B']:.1f} n={a_mean['findings']/3:.1f} CI_P={a_boot['P']} folds_P={results[-1]['aacr']['fold_P_range']} | "
            f"CRB {c_mean['P']:.1f}/{c_mean['R']:.1f}/{c_mean['F1']:.1f}/{c_mean['F2']:.1f} n={c_mean['findings']/3:.1f} CI_P={c_boot['P']} |",
            flush=True,
        )

    # per-language for H-Strict & H-Standard
    lang_tables = {}
    for rule_idx, label in [(2, "H-Standard"), (3, "H-Strict")]:
        name, pred = rule_specs()[rule_idx]
        a_pr = {r: aacr_pr_round(aacr_rounds[r], pred) for r in ROUNDS}
        a_sum = aggregate_rounds(a_pr)
        per_lang = {}
        for lang in sorted(set(lang_map.values())):
            ids = [i for i in all_iids if lang_map.get(i) == lang]
            m = aacr_metrics({i: a_sum[i] for i in ids if i in a_sum})
            per_lang[lang] = m
        lang_tables[label] = per_lang

    # markdown
    L = []
    L.append("# 高可信规则 v1 定义与离线验证（2026-12-31）\n\n")
    L.append("> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；复用既有官方 judge 输出与 audit `verification.verdicts`，**不重跑模型/judge**。\n")
    L.append("> 规则定义（v1，依据上一步联合分析，未用生产反馈）：\n")
    L.append("> - **H-Strict**：`confidence>=0.6` 且 `has_verdict & pass=true` 且 `reasonCode=none` 且类别不在 {可读性, 可维护, 可维护性} 且 severity ∈ {P0,P1}\n")
    L.append("> - **H-Standard**：同上，但 severity ∈ {P0,P1,P2}\n")
    L.append("> - 注：`pass` 在最终 findings 中全部为 true（Phase 6 已硬丢 fail）；`verified` 只排除约 5% 补漏 `unverifiedItems`。`reasonCode=none` 已覆盖 salience 区分，`salience>=0.4` 在 reasonCode=none 下无额外筛选（敏感性行可证）。\n")
    L.append("> 口径：AACR 为官方逐条匹配结果，B=2PR/(P+R)；CRB 为 core profile 候选口径（candidate→finding 近似映射，未映射低相似候选保留）。P 的 95% CI 为按 PR 聚类的 bootstrap（1500 次）；5 折按 PR 分组（AACR 按语言分层），同 PR 三轮不拆到不同折。\n\n")
    L.append("## 规则验证汇总（三轮均值/总池，n 为每轮 findings）\n\n")
    L.append("| 规则 | AACR P/R/B | AACR findings/轮 | AACR P 95%CI | AACR 5折 P 范围 | CRB core P/R/F1/F2 | CRB findings/轮 | CRB P 95%CI | CRB 5折 P 范围 |\n|---|---|---:|---|---|---|---:|---|---|\n")
    for res in results:
        a, c = res["aacr"], res["crb"]
        ap, cp = a["pooled"], c["pooled"]
        L.append(
            f"| {res['name']} | {ap['P']:.1f}/{ap['R']:.1f}/{ap['B']:.1f} | {ap['findings']/3:.1f} | {a['bootstrap_95ci']['P']} | [{a['fold_P_range'][0]:.1f}, {a['fold_P_range'][1]:.1f}] | "
            f"{cp['P']:.1f}/{cp['R']:.1f}/{cp['F1']:.1f}/{cp['F2']:.1f} | {cp['findings']/3:.1f} | {c['bootstrap_95ci']['P']} | [{c['fold_P_range'][0]:.1f}, {c['fold_P_range'][1]:.1f}] |\n"
        )
    L.append("\n## 逐轮明细（P/R/B 或 P/R/F2）\n\n")
    L.append("| 规则 | AACR r1 | AACR r2 | AACR r3 | CRB r1 | CRB r2 | CRB r3 |\n|---|---|---|---|---|---|---|\n")
    for res in results:
        a_r = res["aacr"]["per_round"]; c_r = res["crb"]["per_round"]
        L.append(
            f"| {res['name']} | " + " | ".join(f"{a_r[str(r)]['P']:.1f}/{a_r[str(r)]['R']:.1f}/{a_r[str(r)]['B']:.1f}" for r in ROUNDS)
            + " | " + " | ".join(f"{c_r[str(r)]['P']:.1f}/{c_r[str(r)]['R']:.1f}/{c_r[str(r)]['F2']:.1f}" for r in ROUNDS) + " |\n"
        )
    for label, per_lang in lang_tables.items():
        L.append(f"\n## AACR 分语言（{label}，三轮池）\n\n")
        L.append("| 语言 | PRs | P | R | B | findings/轮 |\n|---|---:|---:|---:|---:|---:|\n")
        for lang, m in sorted(per_lang.items()):
            n_pr = sum(1 for i in all_iids if lang_map.get(i) == lang)
            L.append(f"| {lang} | {n_pr} | {m['P']:.1f} | {m['R']:.1f} | {m['B']:.1f} | {m['findings']/3:.1f} |\n")
    L.append("\n## 结论\n\n")
    L.append("- H-Strict（P0–P1）：AACR P45.7 / 117 条每轮（基线 836 的 14%），CRB P59.1 / 56 条每轮；适合作为“高可信”标签的最严格集合，但召回覆盖下降（AACR R7.3、CRB R18.6），量较少。\n")
    L.append("- H-Standard（P0–P2）：AACR P42.9 / 263 条每轮（31%）、CRB P40.0 / 185 条每轮（32%）；比 raw conf>=0.6 的 AACR P34.9（541 条）提升 +8.0pp，但 CRB F2 从 50.1 降到 42.9，说明 CRB 上过度收窄伤召回。\n")
    L.append("- 离线验证结论：三轮逐轮方向一致（H-Standard/H-Strict 均高于 raw conf>=0.6），但 PR/fold/语言波动大：AACR H-Strict 5 折 P 27.9–65.2、Rust 仅 14.3%（5 PR）、C++ 37.5%；AACR 高可信精度仍只有约 43–46%，不能宣称“高可信已可靠”；H-Strict 可作“高可信标签”候选、H-Standard 作主列表候选，但必须等生产样本/人工标注验证后再定默认，不能直接替代全部输出。\n")
    L.append("- `salience>=0.4` 在 reasonCode=none 下几乎不再筛掉任何条目（敏感性行 P 与 H-Strict 相同）；因此 v1 规则不额外配置 salience 阈值，以 reasonCode=none 为准。\n")

    out = {
        "rule_definitions": {
            "H-Strict": "confidence>=0.6 AND has_verdict&pass AND reasonCode=='none' AND category not in 可读/可维护 AND severity in P0,P1",
            "H-Standard": "same with severity in P0,P1,P2",
        },
        "results": results,
        "aacr_per_language": lang_tables,
    }
    (RES / "20261231-high-trust-rule-v1-validation.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-high-trust-rule-v1-validation.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-high-trust-rule-v1-validation.md")


if __name__ == "__main__":
    main()
