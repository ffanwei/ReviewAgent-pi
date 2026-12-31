#!/usr/bin/env python3
"""P0 offline rule simulation: production default vs P3 readability/maintainability
governance vs high-trust tiering.

Channels modeled:
- production tips/MCP: confidence>=0.5 AND not(P3 可读性/可维护/可维护性) [genericReview suppress]
- production reviews_en/stdout: confidence>=0.5 only (genericReview suppress is presentation-only)
- P0 proposals apply suppression to all channels.

Uses AACR full139 3 rounds + CRB noskip 3 rounds official judge results/audits.
No model/judge calls; CRB is approximate candidate->finding core-profile mapping.
"""
from __future__ import annotations

import collections
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RES = Path(__file__).resolve().parent
ROUNDS = [1, 2, 3]
LANG_ORDER = ["c", "cpp", "csharp", "go", "java", "javascript", "php", "python", "rust", "typescript"]


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


joint = load_mod("joint", RES / "20261231-high-trust-joint-analysis.py")
val = load_mod("val", RES / "20261231-high-trust-rule-v1-validation.py")

READ_CATS = joint.READ_CATS


def is_read(f):
    return str(f.get("category") or "") in READ_CATS


def is_p3_read(f):
    return f.get("severity") == "P3" and is_read(f)


def verified(f):
    return f.get("has_verdict") is True and f.get("pass") is True


def conf(f):
    return f.get("confidence") or 0.0


def scenarios():
    return [
        ("基线 raw（评测口径 conf=0）", lambda f: True),
        ("生产默认 · tips/MCP（conf>=0.5 + 抑制P3可读维护）", lambda f: conf(f) >= 0.5 and not is_p3_read(f)),
        ("生产默认 · reviews_en/stdout（conf>=0.5，未抑制）", lambda f: conf(f) >= 0.5),
        ("P0-A · 全通道抑制P3可读维护（conf>=0.5，同 tips 规则扩到 findings）", lambda f: conf(f) >= 0.5 and not is_p3_read(f)),
        ("P0-A+ · 全通道抑制全部可读维护（conf>=0.5，敏感性）", lambda f: conf(f) >= 0.5 and not is_read(f)),
        ("全通道 conf>=0.6 + 抑制P3可读维护", lambda f: conf(f) >= 0.6 and not is_p3_read(f)),
        ("P0-B · H-Standard（高可信扩展：P0–P2）", lambda f: conf(f) >= 0.6 and verified(f) and f.get("reasonCode") == "none" and not is_read(f) and f.get("severity") in ("P0", "P1", "P2")),
        ("P0-C · H-Strict（高可信标签：P0–P1）", lambda f: conf(f) >= 0.6 and verified(f) and f.get("reasonCode") == "none" and not is_read(f) and f.get("severity") in ("P0", "P1")),
        ("敏感性 · H-Wide（P0–P3 + 仅排除P3可读维护）", lambda f: conf(f) >= 0.6 and verified(f) and f.get("reasonCode") == "none" and not is_p3_read(f)),
    ]


def load_lang_map():
    a = {}
    for lang in LANG_ORDER:
        p = BENCH / f"work/aacr/datasets/aacr_bench_v2_1_{lang}.jsonl"
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                a[json.loads(line)["instance_id"]] = lang
    stats = json.load(open(BENCH / "data/crb-offline/stats.json", encoding="utf-8"))
    c = {}
    for x in stats:
        lang = x.get("language")
        if not lang:
            lang = {"discourse": "ruby", "sentry": "python", "keycloak": "java"}.get(x["repo"], "unknown")
        c[x["url"]] = lang.lower()
    return a, c


def mean_dict(rows, keys):
    return {k: round(sum(r[k] for r in rows) / len(rows), 1) for k in keys}


def main():
    a_lang, c_lang = load_lang_map()
    aacr_rounds = {}
    crb_rounds = {}
    for r in ROUNDS:
        aacr_rounds[r], _, _ = joint.load_aacr_round(r)
        crb_rounds[r], _, _ = joint.enrich_crb_round(r)

    results = []
    for name, pred in scenarios():
        a_rounds = {}
        c_rounds = {}
        a_prs = {}
        c_prs = {}
        for r in ROUNDS:
            a_pr = val.aacr_pr_round(aacr_rounds[r], pred)
            a_prs[r] = a_pr
            a_rounds[str(r)] = val.aacr_metrics(a_pr)
            c_pr = val.crb_pr_round(crb_rounds[r], pred, "core")
            c_prs[r] = c_pr
            c_rounds[str(r)] = val.crb_metrics(c_pr)
        a_mean = mean_dict([a_rounds[str(r)] for r in ROUNDS], ("findings", "hits", "covered", "expected", "P", "R", "B"))
        c_mean = mean_dict([c_rounds[str(r)] for r in ROUNDS], ("findings", "P", "R", "F1", "F2", "TP", "FP", "FN"))
        # per-language (3-round mean of per-round metrics)
        a_by_lang = {}
        c_by_lang = {}
        for lang in LANG_ORDER + ["ruby"]:
            ap = []
            cp = []
            for r in ROUNDS:
                sub = {i: s for i, s in a_prs[r].items() if a_lang.get(i) == lang}
                if sub:
                    ap.append(val.aacr_metrics(sub))
                subc = {u: s for u, s in c_prs[r].items() if c_lang.get(u) == lang}
                if subc:
                    cp.append(val.crb_metrics(subc))
            if ap:
                a_by_lang[lang] = mean_dict(ap, ("findings", "hits", "P", "R", "B"))
            if cp:
                c_by_lang[lang] = mean_dict(cp, ("findings", "P", "R", "F1", "F2"))
        results.append({
            "name": name,
            "aacr_mean": a_mean,
            "aacr_per_round": a_rounds,
            "crb_mean": c_mean,
            "crb_per_round": c_rounds,
            "aacr_by_lang": a_by_lang,
            "crb_by_lang": c_by_lang,
        })
        print(
            f"| {name} | AACR {a_mean['P']:.1f}/{a_mean['R']:.1f}/{a_mean['B']:.1f} n={a_mean['findings']:.1f} | "
            f"CRB {c_mean['P']:.1f}/{c_mean['R']:.1f}/{c_mean['F1']:.1f}/{c_mean['F2']:.1f} n={c_mean['findings']:.1f} |",
            flush=True,
        )

    # markdown
    L = []
    L.append("# P0 离线规则模拟：生产默认 vs P3 可读维护治理 vs 高可信分层（2026-12-31）\n\n")
    L.append("> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；复用已有官方 judge 结果与 audit verdict，**不重跑模型/judge**。\n")
    L.append("> 口径：三轮均值；AACR P/R/B=官方 finding 级匹配（B=2PR/(P+R)）；CRB 为 core profile candidate 级口径（candidate→finding 近似映射）。生产默认配置（当前代码默认 `confidence.min=0.5`、`genericReview.suppress.rules=[P3 可读性/可维护]`）：中文 tips/MCP 等效第 2 行，英文 reviews_en/stdout 等效第 3 行（`genericReview` 只作用于呈现层）；P0 方案把抑制放到所有通道。\n")
    L.append("> 说明：CRB 的 finding 数按 finding 对象计，P/F1/F2 为 candidate 级；H-Standard/H-Strict 需要 audit verdict（verified 排除约 5% 补漏未验证项）。\n\n")
    L.append("## 1. 场景对比（三轮均值）\n\n")
    L.append("| 场景 | AACR P/R/B | AACR findings/轮 | AACR hits/轮 | CRB core P/R/F1/F2 | CRB findings/轮 |\n|---|---|---:|---:|---|---:|\n")
    for res in results:
        a, c = res["aacr_mean"], res["crb_mean"]
        L.append(
            f"| {res['name']} | {a['P']:.1f}/{a['R']:.1f}/{a['B']:.1f} | {a['findings']:.1f} | {a['hits']:.1f} | "
            f"{c['P']:.1f}/{c['R']:.1f}/{c['F1']:.1f}/{c['F2']:.1f} | {c['findings']:.1f} |\n"
        )

    L.append("\n## 2. 相对当前生产默认的影响\n\n")
    # find rows by prefix
    by_name = {r["name"]: r for r in results}
    def find(prefix):
        for k in by_name:
            if k.startswith(prefix):
                return by_name[k]
        raise KeyError(prefix)
    prod_tips = find("生产默认 · tips/MCP")
    prod_ref = find("生产默认 · reviews_en")
    p0a = find("P0-A ·")
    p0a_all = find("P0-A+ ·")
    conf06 = find("全通道 conf>=0.6")
    hstd = find("P0-B ·")
    hstr = find("P0-C ·")
    hwide = find("敏感性 · H-Wide")
    def delta(base, cur):
        a0, a1 = base["aacr_mean"], cur["aacr_mean"]
        c0, c1 = base["crb_mean"], cur["crb_mean"]
        return {
            "aacr_P": round(a1["P"] - a0["P"], 1), "aacr_B": round(a1["B"] - a0["B"], 1), "aacr_n": round(a1["findings"] - a0["findings"], 1),
            "crb_P": round(c1["P"] - c0["P"], 1), "crb_F2": round(c1["F2"] - c0["F2"], 1), "crb_n": round(c1["findings"] - c0["findings"], 1),
        }
    for label, base, cur in [
        ("生产默认 reviews_en/stdout → tips/MCP（仅呈现抑制生效）", prod_ref, prod_tips),
        ("生产默认 reviews_en/stdout → P0-A 全通道抑制P3可读维护（conf0.5 不变）", prod_ref, p0a),
        ("P0-A → P0-A+ 全通道抑制全部可读维护（敏感性）", p0a, p0a_all),
        ("P0-A → 全通道 conf>=0.6 + 抑制P3可读维护", p0a, conf06),
        ("P0-A → H-Standard 高可信扩展（conf0.6+verified+none+非可读+P0–P2）", p0a, hstd),
        ("P0-A → H-Strict 高可信标签（P0–P1）", p0a, hstr),
        ("P0-A → H-Wide（P0–P3，仅排除P3可读维护）", p0a, hwide),
    ]:
        d = delta(base, cur)
        print(f"DELTA {label}: {d}")
        L.append(f"- {label}：AACR P {d['aacr_P']:+.1f} / B {d['aacr_B']:+.1f} / findings {d['aacr_n']:+.1f}；CRB P {d['crb_P']:+.1f} / F2 {d['crb_F2']:+.1f} / findings {d['crb_n']:+.1f}。\n")

    L.append("\n## 3. 分语言输出（三轮均值，P 与 findings/轮）\n\n")
    L.append("| 场景 | 集 | 语言 P / findings/轮 |\n|---|---|---|\n")
    for label, res in [("生产默认 tips/MCP", prod_tips), ("P0-A 全通道抑制P3可读维护", p0a), ("H-Standard", hstd), ("H-Strict", hstr)]:
        for key in ("aacr_by_lang", "crb_by_lang"):
            vals = []
            for lang in LANG_ORDER + ["ruby"]:
                v = res[key].get(lang)
                if v:
                    vals.append(f"{lang}:{v['P']:.1f}/{v['findings']:.1f}")
            L.append(f"| {label} | {'AACR' if key == 'aacr_by_lang' else 'CRB'} | {', '.join(vals)} |\n")

    L.append("\n## 4. 逐轮稳定性（P/B 或 P/F2）\n\n")
    L.append("| 场景 | AACR r1 P/B | AACR r2 P/B | AACR r3 P/B | CRB r1 P/F2 | CRB r2 P/F2 | CRB r3 P/F2 |\n|---|---|---|---|---|---|---|\n")
    for res in results:
        ar, cr = res["aacr_per_round"], res["crb_per_round"]
        L.append(
            f"| {res['name']} | " + " | ".join(f"{ar[str(r)]['P']:.1f}/{ar[str(r)]['B']:.1f}" for r in ROUNDS)
            + " | " + " | ".join(f"{cr[str(r)]['P']:.1f}/{cr[str(r)]['F2']:.1f}" for r in ROUNDS) + " |\n"
        )

    L.append("\n## 5. 结论\n\n")
    L.append("- 生产默认的通道差异：当前 `genericReview.suppress` 只在 tips/MCP 生效，`reviews_en/stdout` 仍保留 P3 可读/可维护；若生产用户读的是后者，看到的就是第 3 行（conf>=0.5 未抑制），误报会明显更重要。\n")
    L.append("- **通道结论**：当前生产默认的 tips/MCP 已抑制 P3 可读/可维护，而 reviews_en/stdout 没有；因此 P0-A 对 tips/MCP 输出没有变化，只对英文 findings/stdout 生效：AACR P +4.6pp、输出 −232.3 条/轮（763→531，−30%）；CRB P +4.5pp、F2 +1.1pp、输出 −125.0 条/轮（539→414，−23%）。若生产误报投诉来自 tips/MCP，P0-A 不会直接缓解，需要看 H-Standard/H-Strict 或更高阈值。\n")
    L.append("- P0-A+（全通道抑制**全部**可读/可维护，而不只 P3）相对 P0-A 的增益很小（AACR P +0.9、B −1.0、−44.7 条/轮；CRB P −0.3、F2 −3.2），不建议扩大到全部可读/可维护。\n")
    L.append("- P0-B H-Standard 输出量约为 `conf0.6` 的一半，AACR P 仍 <50%，只能做“主列表/高可信扩展”候选；P0-C H-Strict 更严格但量少且召回低。**不要把 H-Strict/H-Standard 直接替代全部输出**；在暂未拿到生产误报样本前，也不要把默认 confidence 从 0.5 直接改成 0.6。\n")
    L.append("- 语言分层显示：AACR Rust/C++/TS 等语言在 P3 可读维护抑制后仍低于 H-Standard 平均水平；H-Standard/H-Strict 的绝对 P 在语言间波动大，语言继续作为监控维度，不按小样本语言单独设阈值。\n")
    L.append("- 离线近似口径，不重跑模型/judge；生产最终决策仍需生产误报样本或灰度反馈。\n")

    out = {"results": results}
    (RES / "20261231-p0-offline-rule-simulation.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-p0-offline-rule-simulation.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-p0-offline-rule-simulation.md")


if __name__ == "__main__":
    main()
