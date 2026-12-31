#!/usr/bin/env python3
"""P0 offline rule simulation: production default vs P3 readability/maintainability
governance vs high-trust tiering.

Channels modeled (2026-12-31 correction: production reporting is MCP submit;
evaluation reads reviews_eval.json; reviews_submit.json is the actual delivered set):
- production MCP/eval proxy: confidence>=0.5 AND genericReview suppression of
  P3 可读性/可维护/可维护性. `reviews_submit.json` is a subset of this filtered
  view (MCP exclusions such as unreadable source lines / out-of-shard); the
  benchmark findings/audit do not carry those exclusions, so this row is an
  upper-bound proxy for both eval and submit.
- reviews_en/stdout: confidence>=0.5 only (genericReview is presentation-only,
  not a production MCP channel; kept only as reference).
- P0-A (extending genericReview suppression to English findings/stdout) does not
  change production MCP output.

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
        ("生产上报代理 · eval/submit（conf>=0.5 + 抑制P3可读维护）", lambda f: conf(f) >= 0.5 and not is_p3_read(f)),
        ("对照 · reviews_en/stdout（conf>=0.5，未抑制；非生产通道）", lambda f: conf(f) >= 0.5),
        ("P0-A · 全通道抑制P3可读维护（仅影响 reviews_en/stdout）", lambda f: conf(f) >= 0.5 and not is_p3_read(f)),
        ("P0-A+ · 全通道抑制全部可读维护（conf>=0.5，敏感性）", lambda f: conf(f) >= 0.5 and not is_read(f)),
        ("生产可见 · conf>=0.6 + 抑制P3可读维护", lambda f: conf(f) >= 0.6 and not is_p3_read(f)),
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
    L.append("> 口径：三轮均值；AACR P/R/B=官方 finding 级匹配（B=2PR/(P+R)）；CRB 为 core profile candidate 级口径（candidate→finding 近似映射）。**生产上报走 MCP submit（`reviews_submit.json`），评测读 `reviews_eval.json`；两者都是本地过滤视图（genericReview + 置信度 + 严重级），submit 是 eval 的子集（另排除源码行不可读/片外等）。** 当前代码默认 `confidence.min=0.5`、`genericReview.suppress.rules=[P3 可读性/可维护]`：第 2 行为生产上报/eval 代理（benchmark findings 不含 MCP 排除项，故为近似上界）；第 3 行 reviews_en/stdout 不是生产 MCP 通道，仅作对照；P0-A 扩展抑制对生产无变化。\n")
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
    prod_tips = find("生产上报代理 ·")
    prod_ref = find("对照 · reviews_en")
    p0a = find("P0-A ·")
    p0a_all = find("P0-A+ ·")
    conf06 = find("生产可见 · conf>=0.6")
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
        ("生产上报代理 → 对照 reviews_en/stdout（未抑制，仅参考）", prod_tips, prod_ref),
        ("生产上报代理 → P0-A 全通道抑制P3可读维护（生产无变化）", prod_tips, p0a),
        ("生产上报代理 → P0-A+ 全通道抑制全部可读维护（敏感性；生产可见）", prod_tips, p0a_all),
        ("生产上报代理 → conf>=0.6 + 抑制P3可读维护（生产可见）", prod_tips, conf06),
        ("生产上报代理 → H-Standard 高可信扩展（conf0.6+verified+none+非可读+P0–P2）", prod_tips, hstd),
        ("生产上报代理 → H-Strict 高可信标签（P0–P1）", prod_tips, hstr),
        ("生产上报代理 → H-Wide（P0–P3，仅排除P3可读维护）", prod_tips, hwide),
    ]:
        d = delta(base, cur)
        print(f"DELTA {label}: {d}")
        L.append(f"- {label}：AACR P {d['aacr_P']:+.1f} / B {d['aacr_B']:+.1f} / findings {d['aacr_n']:+.1f}；CRB P {d['crb_P']:+.1f} / F2 {d['crb_F2']:+.1f} / findings {d['crb_n']:+.1f}。\n")

    L.append("\n## 3. 分语言输出（三轮均值，P 与 findings/轮）\n\n")
    L.append("| 场景 | 集 | 语言 P / findings/轮 |\n|---|---|---|\n")
    for label, res in [("生产上报代理（eval/submit）", prod_tips), ("P0-A+ 抑制全部可读维护", p0a_all), ("H-Standard", hstd), ("H-Strict", hstr)]:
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
    L.append("- **通道修正（2026-12-31）**：生产上报是 MCP submit（`reviews_submit.json`），评测读取 `reviews_eval.json`；两者都经过 genericReview + 置信度 + 严重级过滤，submit 另受 MCP 投递排除（源码行不可读/片外）影响，是 eval 的子集。因此生产基线应看第 2 行（AACR 37.9/28.3/32.4，CRB 27.8/66.7/F2 52.1），而不是 reviews_en/stdout（第 3 行）。\n")
    L.append("- **P0-A 不再作为生产方案**：P0-A 只把 genericReview 抑制扩到 reviews_en/stdout（英文 findings），生产 MCP/eval 输出不变；其相对第 3 行的收益仅对本地 stdout/英文文件有意义（AACR P +4.6pp、输出 −30%；CRB P +4.5pp、F2 +1.1pp、输出 −23%）。\n")
    L.append("- 生产可见选项：生产上报代理 → conf>=0.6 + 抑制P3可读维护：AACR P +1.8/B −4.4/输出 −147.4 条/轮；CRB P +6.3/F2 −2.3/输出 −125.7；→ H-Standard：AACR P +5.0/B −9.6/输出 −267.4；CRB P +12.1/F2 −9.2/输出 −229.0；→ H-Strict：AACR P +7.8/B −19.8/输出 −414.0；CRB P +31.6/F2 −30.6/输出 −358.3；→ H-Wide：AACR P +3.7/B −7.8/输出 −235.7；CRB P +11.5/F2 −4.3/输出 −195.0。均为收紧口径、召回/输出量下降。\n")
    L.append("- P0-A+（抑制全部可读/可维护，生产可见）相对生产上报代理：AACR P +0.9/B −1.0/输出 −44.7；CRB P −0.3/F2 −3.2/输出 −36.7，收益很小且有回退，不建议。\n")
    L.append("- H-Standard 输出量约为 conf>=0.6 的一半，AACR P 仍 <50%，只能做“主列表/高可信扩展”候选；H-Strict 更严格但量少且召回低。**不要把 H-Strict/H-Standard 直接替代全部输出**；在暂未拿到生产误报样本前，也不要把默认 confidence 从 0.5 直接改成 0.6。\n")
    L.append("- 代理局限：本表用 findings/audit 模拟 `reviews_eval`/`reviews_submit` 的过滤语义，未计入 MCP 实际投递排除（源码行不可读、片外等）；`reviews_submit` 的实际精确率可能与本代理略有差异，需以线上 submit 回执或生产样本复核。\n")
    L.append("- 语言分层显示：AACR Rust/C++/TS 等语言在 P3 可读维护抑制后仍低于 H-Standard 平均水平；H-Standard/H-Strict 的绝对 P 在语言间波动大，语言继续作为监控维度，不按小样本语言单独设阈值。\n")
    L.append("- 离线近似口径，不重跑模型/judge；生产最终决策仍需生产误报样本或灰度反馈。\n")

    out = {"results": results}
    (RES / "20261231-p0-offline-rule-simulation.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-p0-offline-rule-simulation.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-p0-offline-rule-simulation.md")


if __name__ == "__main__":
    main()
