#!/usr/bin/env python3
"""Historical iterF91-108 (108 PR / 676 reference comments): per-language
P/R/B for coverage-repair ON vs OFF and OCR, all offline from the existing
judge metrics (no model or judge calls).

Arms (all judged by deepseek-v4-pro, AACR file_semantic / line_k=1):
  repair_on   v0.7.0 product default + coverage repair (maxRequests=8,
              maxHunksPerRequest=6): 91 PR rejudged metrics + 17 PR rejudged metrics
  repair_off  same build, coverage.repair.enabled=false: 108 PR rejudged metrics
  ocr         open-code-review v1.13.10: 91 PR x 3 rejudge rounds (averaged)
              + 17 PR x 1 rejudged round
  r24         coverage repair maxRequests 8->24: 108 PR rejudged metrics (extra)
  think_off   coverage-repair thinking off: 108 PR x 3 judge rounds (averaged, extra)

Metrics are recomputed from eval_res[].generated_comments[]:
  generated = len(generated_comments)
  hit       = comments with hit_new_gt
  covered   = distinct matched_gt_indices
  gt        = len(eval_res[].comments)
  P = hits/generated, R = covered/gt, B = harmonic mean(P, R)

Repair attribution (isolates repair from main-pass run-to-run noise): the
repair_on result files carry audit_path; each audit lists the final findings
(F### = main pass, CR### = coverage-repair accepted candidates) and the
coverageRepair block (requests / hunks / candidates / usage). Every judged
generated_comment is matched back to its finding by (path, line), with a
title-in-note tie-break for the few same-line duplicates.
"""
from __future__ import annotations

import collections
import json
import os
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench/reviewAgent-bench"
RAW = BENCH / "vendor/aacr-bench/evaluation/benchmark/AACR-Bench/v2.1/positive_samples.json"
RESULTS = Path(os.environ.get("AACR_RESULTS", "D:/Project/bench/aacr-bench/evaluation/results"))

RP91 = RESULTS / "iterF91/reviewpi/20261129-product-repair/metrics_claude_20261129_204629_rejudged.json"
RP17 = RESULTS / "iterF91-ocr-missing17/reviewpi/20261130-reviewpi-missing17/metrics_claude_20261130_102928_rejudged.json"
REPAIR_OFF = RESULTS / "iterF91-108/reviewpi/20261130-repair-off-108/metrics_claude_20261130_193152_rejudged.json"
R24 = RESULTS / "iterF91-108/reviewpi/20261130-r24-108/metrics_claude_20261130_164205_rejudged.json"
THINK_OFF = [
    RESULTS / "iterF91-108/reviewpi/20261130-thinkingoff-108/metrics_claude_20261130_225208.json",
    RESULTS / "iterF91-108/reviewpi/20261130-thinkingoff-108/metrics_claude_20261201_135656_round_1.json",
    RESULTS / "iterF91-108/reviewpi/20261130-thinkingoff-108/metrics_claude_20261201_135812_round_2.json",
]
OCR91 = [
    RESULTS / "iterF91/ocr/ocr-full-rejudge-20261130/metrics_ocr_20261130_213223_round_1.json",
    RESULTS / "iterF91/ocr/ocr-full-rejudge-20261130/metrics_ocr_20261130_215505_round_2.json",
    RESULTS / "iterF91/ocr/ocr-full-rejudge-20261130/metrics_ocr_20261130_222036_round_3.json",
]
OCR17 = RESULTS / "iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"

# positive_samples.json (v2.1) has no row for these two v2 PRs; main language
# is unambiguous from the repository (uv = Rust, gofr = Go).
LANG_FALLBACK = {"astral-sh__uv@61b521f": "Rust", "gofr-dev__gofr@b9cdcbb": "Go"}

# repair_on result dirs + their (rejudged) metrics carrying generated_comments
RP_DIRS = [
    (RESULTS / "iterF91/reviewpi/20261129-product-repair", RP91),
    (RESULTS / "iterF91-ocr-missing17/reviewpi/20261130-reviewpi-missing17", RP17),
]


def rj(p: Path):
    return json.loads(p.read_text(encoding="utf-8"))


def load_eval(p: Path) -> dict:
    out = {}
    for x in rj(p)["eval_res"]:
        g = x.get("generated_comments") or []
        out[x["instance_id"]] = {
            "gen": len(g),
            "hit": sum(1 for y in g if y.get("hit_new_gt")),
            "cov": len({m for y in g for m in (y.get("matched_gt_indices") or [])}),
            "gt": len(x.get("comments") or []),
        }
    return out


def avg_evals(paths) -> dict:
    """Per-instance average of several judge rounds (same generated set)."""
    parts = [load_eval(p) for p in paths]
    out = {}
    for iid in parts[0]:
        out[iid] = {
            k: sum(p[iid][k] for p in parts) / len(parts) for k in ("gen", "hit", "cov", "gt")
        }
    return out


def merge(*ds) -> dict:
    out = {}
    for d in ds:
        for k, v in d.items():
            if k in out:
                raise SystemExit(f"duplicate instance {k}")
            out[k] = v
    return out


def build_lang() -> dict:
    lang = {}
    for s in rj(RAW):
        m = re.search(r"github\.com/([^/]+/[^/]+)/pull/(\d+)", s.get("githubPrUrl") or "")
        repo = m.group(1) if m else "?"
        for c in (s["source_commit"], s["target_commit"]):
            lang[f"{repo.replace('/', '__')}@{c[:7]}"] = s.get("project_main_language") or "?"
    return lang


def score(gen: float, hit: float, cov: float, gt: float) -> dict:
    p = hit / gen if gen else 0.0
    r = cov / gt if gt else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return {"gen": round(gen, 2), "hit": round(hit, 2), "cov": round(cov, 2),
            "P": round(p * 100, 1), "R": round(r * 100, 1), "B": round(b * 100, 1)}


def inst_b(v: dict) -> float:
    p = v["hit"] / v["gen"] if v["gen"] else 0.0
    r = v["cov"] / v["gt"] if v["gt"] else 0.0
    return 2 * p * r / (p + r) if p + r else 0.0


def head_to_head(a: dict, b: dict) -> dict:
    w = l = t = 0
    for iid in a:
        ba, bb = inst_b(a[iid]), inst_b(b[iid])
        if ba > bb + 1e-9:
            w += 1
        elif bb > ba + 1e-9:
            l += 1
        else:
            t += 1
    return {"win": w, "loss": l, "tie": t}


def normpath(p) -> str:
    return str(p or "").replace("\\", "/").lstrip("./")


def repair_attribution(lang: dict) -> dict:
    """Per-language split of repair_on findings into main pass (F###) and
    coverage-repair candidates (CR###), joined with the judge's hit labels."""
    keys = ("main_gen", "main_hit", "cr_gen", "cr_hit", "requests", "hunksSent", "candidates",
            "acceptedFindings", "rejectedCandidates", "inputTokens", "outputTokens")
    stats = collections.defaultdict(lambda: {k: 0 for k in keys})
    cov_main = collections.defaultdict(set)
    cov_cr = collections.defaultdict(set)
    unknown = 0
    for d, mp in RP_DIRS:
        ev = {x["instance_id"]: x for x in rj(mp)["eval_res"]}
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json") or fn.startswith("metrics_"):
                continue
            res = rj(d / fn)
            if res.get("status") != "ok":
                continue
            iid = res["instance_id"]
            L = lang[iid]
            s = stats[L]
            audit = rj(Path(res["audit_path"]))
            findings = audit.get("findings") or []
            cr = audit.get("coverageRepair") or {}
            for k in ("requests", "hunksSent", "candidates", "acceptedFindings", "rejectedCandidates"):
                s[k] += cr.get(k) or 0
            u = cr.get("usage") or {}
            s["inputTokens"] += u.get("inputTokens") or 0
            s["outputTokens"] += u.get("outputTokens") or 0
            gc = ev[iid].get("generated_comments") or []
            idx = collections.defaultdict(list)
            for f in findings:
                idx[(normpath(f["file"]), f["line"])].append(f)
            for g in gc:
                key = (normpath(g.get("path")), g.get("from_line"))
                cand = list(idx.get(key, []))
                if not cand:
                    cand = [f for f in findings
                            if str(g.get("path", "")).endswith(str(f["file"])) and f["line"] == g.get("from_line")]
                if len(cand) > 1:
                    note = str(g.get("note") or "")
                    sc = [1 if (str(c.get("title") or "") in note
                                or note.startswith(str(c.get("title") or "")[:12])) else 0 for c in cand]
                    f = cand[sc.index(1)] if sum(sc) == 1 else None
                else:
                    f = cand[0] if cand else None
                if f is None:
                    unknown += 1
                    continue
                hit = bool(g.get("hit_new_gt"))
                cov = {(iid, int(m)) for m in (g.get("matched_gt_indices") or [])} if hit else set()
                if str(f["id"]).startswith("CR"):
                    s["cr_gen"] += 1
                    s["cr_hit"] += int(hit)
                    cov_cr[L] |= cov
                else:
                    s["main_gen"] += 1
                    s["main_hit"] += int(hit)
                    cov_main[L] |= cov
    rows = []
    for L in sorted(stats, key=lambda L: (-(len(cov_main[L]) + len(cov_cr[L])), L)):
        s = stats[L]
        rows.append({
            "language": L,
            "main": {"gen": s["main_gen"], "hit": s["main_hit"], "cov": len(cov_main[L]),
                     "P": round(100 * s["main_hit"] / s["main_gen"], 1) if s["main_gen"] else 0.0},
            "repair": {"gen": s["cr_gen"], "hit": s["cr_hit"], "cov": len(cov_cr[L]),
                       "P": round(100 * s["cr_hit"] / s["cr_gen"], 1) if s["cr_gen"] else 0.0},
            "requests": s["requests"], "hunksSent": s["hunksSent"], "candidates": s["candidates"],
            "acceptedFindings": s["acceptedFindings"], "rejectedCandidates": s["rejectedCandidates"],
            "inputTokens": s["inputTokens"], "outputTokens": s["outputTokens"],
        })
    tot = {k: sum(s[k] for s in stats.values()) for k in keys}
    tot_cov_main = set().union(*cov_main.values()) if cov_main else set()
    tot_cov_cr = set().union(*cov_cr.values()) if cov_cr else set()
    runner_out = sum(rj(mp)["summary"]["total_output_tokens"] for _, mp in RP_DIRS)
    total = {
        "main": {"gen": tot["main_gen"], "hit": tot["main_hit"], "cov": len(tot_cov_main),
                 "P": round(100 * tot["main_hit"] / tot["main_gen"], 1)},
        "repair": {"gen": tot["cr_gen"], "hit": tot["cr_hit"], "cov": len(tot_cov_cr),
                   "P": round(100 * tot["cr_hit"] / tot["cr_gen"], 1) if tot["cr_gen"] else 0.0},
        "requests": tot["requests"], "hunksSent": tot["hunksSent"], "candidates": tot["candidates"],
        "acceptedFindings": tot["acceptedFindings"], "rejectedCandidates": tot["rejectedCandidates"],
        "inputTokens": tot["inputTokens"], "outputTokens": tot["outputTokens"],
        "runner_output_tokens": round(runner_out, 1),
        "output_share": round(100 * tot["outputTokens"] / runner_out, 1) if runner_out else 0.0,
        "shared_covered": len(tot_cov_main & tot_cov_cr), "unmatched": unknown,
    }
    return {"total": total, "by_language": rows}


def main():
    lang = build_lang()
    arms = {
        "repair_on": merge(load_eval(RP91), load_eval(RP17)),
        "repair_off": load_eval(REPAIR_OFF),
        "ocr": merge(avg_evals(OCR91), load_eval(OCR17)),
        "r24": load_eval(R24),
        "think_off": avg_evals(THINK_OFF),
    }
    ids = sorted(arms["repair_on"])
    assert len(ids) == 108, len(ids)
    for name, d in arms.items():
        assert sorted(d) == ids, name
    for k, v in LANG_FALLBACK.items():
        lang.setdefault(k, v)
    missing = [i for i in ids if i not in lang or lang[i] == "?"]
    assert not missing, missing

    by_lang = collections.defaultdict(list)
    for iid in ids:
        by_lang[lang[iid]].append(iid)
    # order languages by GT count desc
    langs = sorted(by_lang, key=lambda l: (-sum(arms["repair_on"][i]["gt"] for i in by_lang[l]), l))

    def agg(arm: dict, subset) -> dict:
        tot = {"gen": 0.0, "hit": 0.0, "cov": 0.0, "gt": 0.0}
        for i in subset:
            for k in tot:
                tot[k] += arm[i][k]
        return score(tot["gen"], tot["hit"], tot["cov"], tot["gt"])

    out = {"source": {k: str(v) for k, v in {
        "rp91": RP91, "rp17": RP17, "repair_off": REPAIR_OFF, "r24": R24,
        "ocr17": OCR17}.items()},
        "ocr91_rounds": [str(p) for p in OCR91],
        "think_off_rounds": [str(p) for p in THINK_OFF],
        "note": "offline recompute from judge metrics; no re-judge. "
                "ocr and think_off are averages over 3 judge rounds; others single rejudged round.",
        "total": {}, "by_language": [], "head_to_head": {}}

    for arm in arms:
        out["total"][arm] = agg(arms[arm], ids)

    for l in langs:
        sub = by_lang[l]
        row = {"language": l, "pr": len(sub), "gt": int(sum(arms["repair_on"][i]["gt"] for i in sub))}
        row["arms"] = {arm: agg(arms[arm], sub) for arm in arms}
        on, off, ocr = row["arms"]["repair_on"], row["arms"]["repair_off"], row["arms"]["ocr"]
        row["delta_on_minus_off"] = {
            "P": round(on["P"] - off["P"], 1), "R": round(on["R"] - off["R"], 1), "B": round(on["B"] - off["B"], 1),
            "gen": round(on["gen"] - off["gen"], 1), "hit": round(on["hit"] - off["hit"], 1),
            "cov": round(on["cov"] - off["cov"], 1)}
        row["delta_on_minus_ocr"] = {
            "P": round(on["P"] - ocr["P"], 1), "R": round(on["R"] - ocr["R"], 1), "B": round(on["B"] - ocr["B"], 1)}
        row["h2h_on_off"] = head_to_head({i: arms["repair_on"][i] for i in sub}, {i: arms["repair_off"][i] for i in sub})
        row["h2h_on_ocr"] = head_to_head({i: arms["repair_on"][i] for i in sub}, {i: arms["ocr"][i] for i in sub})
        out["by_language"].append(row)

    out["head_to_head"] = {
        "on_vs_off": head_to_head(arms["repair_on"], arms["repair_off"]),
        "on_vs_ocr": head_to_head(arms["repair_on"], arms["ocr"]),
        "off_vs_ocr": head_to_head(arms["repair_off"], arms["ocr"]),
    }
    out["repair_attribution"] = repair_attribution(lang)
    att = out["repair_attribution"]
    att_lang = {r["language"]: r for r in att["by_language"]}

    (HERE / "20261228-hist108-language-repair-ocr.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    # ---- markdown ----
    def fmt(a):
        return f"{a['P']:.1f}/{a['R']:.1f}/{a['B']:.1f}"

    t = out["total"]
    L = []
    L.append("# iterF91-108 历史数据：按语言拆 repair 开/关 与 OCR（离线）\n")
    L.append("数据：iterF91-108（108 PR / 676 GT），review-pi v0.7.0 旧构建，judge deepseek-v4-pro。"
             "全部从已有 judge metrics 离线重算，不重跑 judge。\n")
    L.append("- `repair_on`：产品默认 + coverage repair（maxRequests=8、maxHunksPerRequest=6），91+17 条 rejudged 指标合并")
    L.append("- `repair_off`：同配置关闭 coverage repair，108 条 rejudged 指标")
    L.append("- `ocr`：open-code-review v1.13.10，91 条 3 轮 rejudge 平均 + 17 条 rejudge（单轮）")
    L.append("- `r24` / `think_off`：附加参考臂（r24=补漏 maxRequests 24；think_off=补漏关思考，3 轮平均）\n")
    L.append("## 总量\n")
    L.append("| 臂 | 生成 | 命中 | 覆盖 GT | P / R / B |")
    L.append("|---|---:|---:|---:|---|")
    names = {"repair_on": "repair_on（补漏开）", "repair_off": "repair_off（补漏关）", "ocr": "OCR v1.13.10",
             "r24": "r24（补漏上限 24）", "think_off": "think_off（补漏关思考）"}
    for arm in ("repair_off", "repair_on", "r24", "think_off", "ocr"):
        a = t[arm]
        L.append(f"| {names[arm]} | {a['gen']:.0f} | {a['hit']:.1f} | {a['cov']:.1f} | {a['P']:.1f} / {a['R']:.1f} / {a['B']:.1f} |")
    L.append("")
    L.append(f"补漏开−关：ΔP {t['repair_on']['P']-t['repair_off']['P']:+.1f}，ΔR {t['repair_on']['R']-t['repair_off']['R']:+.1f}，"
             f"ΔB {t['repair_on']['B']-t['repair_off']['B']:+.1f}；生成 {t['repair_on']['gen']-t['repair_off']['gen']:+.0f}，"
             f"命中 {t['repair_on']['hit']-t['repair_off']['hit']:+.0f}，覆盖 GT {t['repair_on']['cov']-t['repair_off']['cov']:+.0f}。")
    L.append("")
    L.append("## 按语言（P / R / B，%）\n")
    L.append("| 语言 | PR | GT | repair_off | repair_on | ΔB(on−off) | OCR | ΔB(on−OCR) |")
    L.append("|---|---:|---:|---|---|---:|---|---:|")
    for row in out["by_language"]:
        a = row["arms"]
        L.append(f"| {row['language']} | {row['pr']} | {row['gt']} | {fmt(a['repair_off'])} | {fmt(a['repair_on'])} | "
                 f"{row['delta_on_minus_off']['B']:+.1f} | {fmt(a['ocr'])} | {row['delta_on_minus_ocr']['B']:+.1f} |")
    L.append(f"| **全部** | 108 | 676 | {fmt(t['repair_off'])} | {fmt(t['repair_on'])} | "
             f"{t['repair_on']['B']-t['repair_off']['B']:+.1f} | {fmt(t['ocr'])} | {t['repair_on']['B']-t['ocr']['B']:+.1f} |")
    L.append("")
    L.append("## 补漏增量（repair_on − repair_off）按语言\n")
    L.append("| 语言 | Δ生成 | Δ命中 | Δ覆盖GT | ΔP | ΔR | ΔB |")
    L.append("|---|---:|---:|---:|---:|---:|---:|")
    for row in out["by_language"]:
        d = row["delta_on_minus_off"]
        L.append(f"| {row['language']} | {d['gen']:+.0f} | {d['hit']:+.0f} | {d['cov']:+.0f} | {d['P']:+.1f} | {d['R']:+.1f} | {d['B']:+.1f} |")
    L.append("")
    L.append("## 逐实例 B 胜负（平局=瞬时 B 相同）\n")
    L.append("| 语言 | on vs off 胜/负/平 | on vs OCR 胜/负/平 |")
    L.append("|---|---|---|")
    for row in out["by_language"]:
        h1, h2 = row["h2h_on_off"], row["h2h_on_ocr"]
        L.append(f"| {row['language']} | {h1['win']}/{h1['loss']}/{h1['tie']} | {h2['win']}/{h2['loss']}/{h2['tie']} |")
    h = out["head_to_head"]
    L.append(f"| **全部** | {h['on_vs_off']['win']}/{h['on_vs_off']['loss']}/{h['on_vs_off']['tie']} | "
             f"{h['on_vs_ocr']['win']}/{h['on_vs_ocr']['loss']}/{h['on_vs_ocr']['tie']} |")
    L.append("")
    L.append("## 补漏直接产出（按语言，audit 归因）\n")
    L.append("从 repair_on 的 108 份 audit 取最终 findings：`F###` 为主检视产出，`CR###` 为 coverage-repair 采纳候选；"
             "按 (path, line) 与 judge 的 generated_comments 逐一对应，统计命中与覆盖 GT。"
             "这一口径把补漏的贡献从主检视的逐次运行噪声里拆出来。\n")
    at = att["total"]
    L.append("| 语言 | 主检视 命中/生成 (P) | 主检视覆盖GT | 补漏 命中/生成 (P) | 补漏覆盖GT | 补漏请求 | hunk | 候选 | 采纳 | 拒绝 | 补漏输出token |")
    L.append("|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|")
    for row in att["by_language"]:
        m, r = row["main"], row["repair"]
        L.append(f"| {row['language']} | {m['hit']}/{m['gen']} ({m['P']:.1f}) | {m['cov']} | "
                 f"{r['hit']}/{r['gen']} ({r['P']:.1f}) | {r['cov']} | {row['requests']} | {row['hunksSent']} | "
                 f"{row['candidates']} | {row['acceptedFindings']} | {row['rejectedCandidates']} | {row['outputTokens']/1000:.1f}k |")
    m, r = at["main"], at["repair"]
    L.append(f"| **全部** | {m['hit']}/{m['gen']} ({m['P']:.1f}) | {m['cov']} | {r['hit']}/{r['gen']} ({r['P']:.1f}) | {r['cov']} | "
             f"{at['requests']} | {at['hunksSent']} | {at['candidates']} | {at['acceptedFindings']} | {at['rejectedCandidates']} | "
             f"{at['outputTokens']/1000:.1f}k |")
    L.append("")
    L.append("## 结论\n")
    L.append(f"1. **补漏整体是召回换精准度**：开 vs 关 B {t['repair_on']['B']:.1f} vs {t['repair_off']['B']:.1f}（{t['repair_on']['B']-t['repair_off']['B']:+.1f}pp），"
             f"P {t['repair_on']['P']-t['repair_off']['P']:+.1f}pp，R {t['repair_on']['R']-t['repair_off']['R']:+.1f}pp；"
             f"逐实例胜负 {h['on_vs_off']['win']}/{h['on_vs_off']['loss']}/{h['on_vs_off']['tie']}（基本打平）。")
    L.append(f"2. **补漏的实际贡献很小且命中率低于主检视**：补漏新增 {r['gen']} 条意见，命中 {r['hit']} 条（P {r['P']:.1f}%，主检视 {m['P']:.1f}%），"
             f"覆盖 {r['cov']} 个 GT（占 {m['cov']+r['cov']} 个已覆盖 GT 的 {100*r['cov']/(m['cov']+r['cov']):.1f}%）；"
             f"代价是 {at['requests']} 次请求 / {at['outputTokens']/1e6:.2f}M 输出 token（占 review-pi 总输出 {at['output_share']:.1f}%）。")
    L.append("3. **开/关两臂的逐语言差异主要来自主检视的运行噪声，不是补漏**：例如 Rust on−off B +16.4pp，但补漏在 Rust 0 命中 0 覆盖，"
             "差异是 on 主检视覆盖 6 GT vs off 覆盖 2 GT；C on−off −8.9pp，补漏在 C 反而贡献 3 个 GT，差异是 on 主检视覆盖 12 vs off 20。"
             "逐语言 ΔB 只能当「补漏+噪声」的合成，不能当补漏的因果效应；补漏的直接产出只看上表。")
    L.append("4. **补漏按语言的直接收益**：C++ 最划算（9 采纳 → 3 命中、覆盖 8 GT，占 C++ 80 GT 的 10%），"
             "其次 Go/C（各 3 GT）、TS/Java/JS（各 1 GT）；Python、Rust、PHP、C# 为 0 覆盖。"
             "TS 补漏 8 条只中 1 条、Python 3 条 0 中、Rust 3 条 0 中。")
    p_ge = [row["language"] for row in out["by_language"]
            if row["arms"]["repair_on"]["P"] >= row["arms"]["ocr"]["P"]]
    p_lt = [(row["language"], row["arms"]["repair_on"]["P"], row["arms"]["ocr"]["P"]) for row in out["by_language"]
            if row["arms"]["repair_on"]["P"] < row["arms"]["ocr"]["P"]]
    r_le = [row["language"] for row in out["by_language"]
            if row["arms"]["repair_on"]["R"] <= row["arms"]["ocr"]["R"]]
    r_gt = [row["language"] for row in out["by_language"]
            if row["arms"]["repair_on"]["R"] > row["arms"]["ocr"]["R"]]
    lead = sorted([row for row in out["by_language"] if row["delta_on_minus_ocr"]["B"] > 0],
                  key=lambda r: -r["delta_on_minus_ocr"]["B"])
    trail = sorted([row for row in out["by_language"] if row["delta_on_minus_ocr"]["B"] < 0],
                   key=lambda r: r["delta_on_minus_ocr"]["B"])
    p_lt_txt = "；".join(f"{l} {a:.1f} vs {b:.1f}" for l, a, b in p_lt) or "无"
    L.append(f"5. **和 OCR 的逐语言对比**：整体 OCR {t['ocr']['P']:.1f}/{t['ocr']['R']:.1f}/{t['ocr']['B']:.1f} vs repair_on "
             f"{t['repair_on']['P']:.1f}/{t['repair_on']['R']:.1f}/{t['repair_on']['B']:.1f}（B {t['repair_on']['B']-t['ocr']['B']:+.1f}pp）。"
             f"P：{len(p_ge)}/10 种语言 review-pi ≥ OCR（低于 OCR 的：{p_lt_txt}）；"
             f"R：{len(r_le)}/10 种语言 review-pi ≤ OCR{('（高于 OCR 的：' + '、'.join(r_gt) + '）') if r_gt else ''}——差距主要在召回。"
             f"按 B：review-pi 领先 " + "、".join(f"{x['language']}（{x['delta_on_minus_ocr']['B']:+.1f}）" for x in lead) +
             "，落后 " + "、".join(f"{x['language']}（{x['delta_on_minus_ocr']['B']:+.1f}）" for x in trail) + "。"
             "Rust 是唯一 OCR 在 P 和 R 上都高于 review-pi 的语言。")
    L.append("6. **逐语言样本很小**：每语言 5–16 PR、23–117 GT（PHP/Rust 仅 5 PR、25–27 GT），单语言 ±5pp 级是正常噪声；"
             "OCR 91 条为 3 轮 judge 平均，review-pi 各臂为单轮 rejudge。\n")
    L.append("## 口径与噪声\n")
    L.append("- 各臂是单 rep 生成（不同次运行），语言层 n 很小（每语言 5–16 PR、23–117 GT），单语言 ±5pp 级波动属正常；"
             "overall 生成噪声实验归档估计 ~3pp。")
    L.append("- repair_on/off 的文本生成不同（repair 额外发起补漏请求），差异 = 补漏作用 + 生成噪声；"
             "逐语言 ΔB 只能看方向，不能当精确效应。补漏的直接效应看「补漏直接产出」一节。")
    L.append("- ocr 的 91 条是 3 轮 judge 平均、17 条 1 轮 rejudge；review-pi 各臂为单轮 rejudge。"
             "本文整体 OCR 为 32.6/37.6/34.9（rejudge metrics 口径），与 experiments/README 的 31.6/37.0/34.1 有约 1pp 差，"
             "源于所用 metrics 文件/口径不同；与 iterF91-108 README 的修正后 32.5/37.3/34.7 基本一致（3 轮平均取整差 0.1–0.3pp）。")
    (HERE / "20261228-hist108-language-repair-ocr.md").write_text("\n".join(L) + "\n", encoding="utf-8")

    print("TOTAL:")
    for arm in ("repair_off", "repair_on", "r24", "think_off", "ocr"):
        print(" ", arm, t[arm])
    print("BY LANG:")
    for row in out["by_language"]:
        a = row["arms"]
        print(f"  {row['language']:<11} pr={row['pr']:>2} gt={row['gt']:>3} "
              f"off {fmt(a['repair_off']):<13} on {fmt(a['repair_on']):<13} OCR {fmt(a['ocr']):<13} "
              f"dB_on-off {row['delta_on_minus_off']['B']:+5.1f} dB_on-ocr {row['delta_on_minus_ocr']['B']:+5.1f} "
              f"h2h off {row['h2h_on_off']['win']}/{row['h2h_on_off']['loss']}/{row['h2h_on_off']['tie']}")
    print("H2H:", h)


if __name__ == "__main__":
    main()
