#!/usr/bin/env python3
"""Offline confidence-filter sweep for CRB 50 PR · precision-neutral noskip 3 rounds (2026-12-31).

Uses official step3 judge outputs (evaluations/candidates/dedup_groups) from
work/official-crb-neutral-noskip-r{1,2,3}/results/deepseek-v4-pro and re-scores
confidence-filtered candidate subsets WITHOUT re-running the judge.

Approximate counterfactual: candidates come from official step2 extraction and
are mapped to findings by char-bigram cosine + monotonic sequence alignment
(same heuristic as 20261229-crb-neutral-filter-analysis.py). Baseline (no
filter) is checked against the official per-round summary for exact agreement.
"""
from __future__ import annotations

import collections
import glob
import json
import math
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
ROUNDS = [1, 2, 3]
MODEL = "deepseek-v4-pro"
PROFILES = {
    "strict": {"bug", "security", "concurrency", "data", "api"},
    "core": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect"},
    "all": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect", "style", "speculative"},
}
THRESHOLDS = [0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85]


def norm(p):
    return str(p or "").replace("\\", "/").lstrip("./")


def bigrams(s):
    import re
    s = re.sub(r"[^\w\u4e00-\u9fff]", "", re.sub(r"\s+", "", str(s).lower()))
    return collections.Counter(s[i:i + 2] for i in range(len(s) - 1))


def sim(a, b):
    ca, cb = bigrams(a), bigrams(b)
    if not ca or not cb:
        return 0.0
    return sum(v * cb.get(k, 0) for k, v in ca.items()) / math.sqrt(
        sum(v * v for v in ca.values()) * sum(v * v for v in cb.values())
    )


def align(scores):
    C, F = len(scores), len(scores[0])
    neg = -1e9
    dp = [[neg] * F for _ in range(C)]
    par = [[None] * F for _ in range(C)]
    for j in range(F):
        dp[0][j] = scores[0][j]
    for i in range(1, C):
        best, bj = neg, None
        for j in range(F):
            if dp[i - 1][j] > best:
                best, bj = dp[i - 1][j], j
            dp[i][j] = best + scores[i][j]
            par[i][j] = bj
    j = max(range(F), key=lambda k: dp[C - 1][k])
    out = [j]
    for i in range(C - 1, 0, -1):
        j = par[i][j]
        out.append(j)
    out.reverse()
    return out


def load_round(r: int):
    arm = BENCH / f"work/arms/crb-neutral-noskip-r{r}"
    official = BENCH / f"work/official-crb-neutral-noskip-r{r}/results/{MODEL}"
    find_by_url = {}
    for f in glob.glob(str(arm / "results/*.json")):
        j = json.load(open(f, encoding="utf-8"))
        if "url" not in j:
            continue
        tid = j["instance_id"]
        auds = sorted(glob.glob(str(arm / f"runs/{tid}/audit/*.json")))
        aud = json.load(open(auds[-1], encoding="utf-8")) if auds else {}
        vv = (aud.get("verification") or {}).get("verdicts") or []
        vmap = {}
        for v in vv:
            vmap[(v.get("shard", 1), norm(v.get("file")), int(v.get("line") or 0), str(v.get("title") or ""))] = v
        fs = []
        for x in j.get("findings") or []:
            v = vmap.get((x.get("shard", 1), norm(x.get("file")), int(x.get("line") or 0), str(x.get("title") or "")))
            x = dict(x)
            x["salience"] = (v or {}).get("salience")
            x["reasonCode"] = (v or {}).get("reasonCode")
            fs.append(x)
        find_by_url[j["url"]] = fs

    cand = json.load(open(official / "candidates.json", encoding="utf-8"))
    ev = json.load(open(official / "evaluations.json", encoding="utf-8"))
    dd = json.load(open(official / "dedup_groups.json", encoding="utf-8"))
    records = {}
    sims = []
    unmapped = 0
    for url, cs in cand.items():
        fs = find_by_url.get(url, [])
        cands = [c["text"] for c in cs["review-pi"]]
        ftexts = [(x.get("title") or "") + "\n" + (x.get("description") or "") for x in fs]
        mapping = []
        if fs and cands:
            scores = [[sim(c, t) for t in ftexts] for c in cands]
            mp = align(scores)
            for i, j in enumerate(mp):
                s = scores[i][j]
                sims.append(s)
                if s >= 0.2:
                    mapping.append(j)
                else:
                    mapping.append(None)
                    unmapped += 1
        else:
            mapping = [None] * len(cands)
            unmapped += len(cands)
        e = ev[url]["review-pi"]
        groups = dd.get(url, {}).get("review-pi")
        text_idx = collections.defaultdict(list)
        for i, t in enumerate(cands):
            text_idx[t].append(i)
        gid = {}
        if groups:
            for k, g in enumerate(groups):
                for i in g:
                    if i < len(cands):
                        gid[i] = k
        else:
            for i in range(len(cands)):
                gid[i] = i
        records[url] = {"findings": fs, "cands": cands, "mapping": mapping, "eval": e, "text_idx": text_idx, "gid": gid}
    stats = {
        "candidates": sum(len(r["cands"]) for r in records.values()),
        "findings": sum(len(r["findings"]) for r in records.values()),
        "mapped": sum(1 for r in records.values() for m in r["mapping"] if m is not None),
        "unmapped_low_sim": unmapped,
        "sim_median": round(statistics.median(sims), 3) if sims else 0,
        "sim_mean": round(statistics.mean(sims), 3) if sims else 0,
    }
    return records, stats


def score(records, pred, profile="core"):
    tp = fp = fn = 0
    for url, r in records.items():
        e = r["eval"]
        if e.get("skipped"):
            continue
        kept = {
            i for i in range(len(r["cands"]))
            if r["mapping"][i] is None or pred(r["findings"][r["mapping"][i]], url, r["mapping"][i])
        }
        groups_kept = {r["gid"][i] for i in kept}
        for t in e.get("true_positives", []):
            idxs = r["text_idx"].get(t.get("matched_candidate"), [])
            alive = any(r["gid"][i] in groups_kept for i in idxs)
            cat = t.get("category") or ""
            if cat in PROFILES[profile]:
                if alive:
                    tp += 1
                else:
                    fn += 1
        for f in e.get("false_negatives", []):
            if (f.get("category") or "") in PROFILES[profile]:
                fn += 1
        fp_texts = {x["candidate"] for x in e.get("false_positives", [])}
        for t in fp_texts:
            if any(i in kept for i in r["text_idx"].get(t, [])):
                fp += 1
    p = tp / (tp + fp) if tp + fp else 0
    rr = tp / (tp + fn) if tp + fn else 0
    f1 = 2 * p * rr / (p + rr) if p + rr else 0
    f2 = 5 * p * rr / (4 * p + rr) if 4 * p + rr else 0
    return {
        "TP": tp, "FP": fp, "FN": fn,
        "P": round(p * 100, 1), "R": round(rr * 100, 1),
        "F1": round(f1 * 100, 1), "F2": round(f2 * 100, 1),
    }


def count_findings(records, pred):
    n = 0
    for r in records.values():
        for i, f in enumerate(r["findings"]):
            # finding retained iff at least one candidate mapped to it is kept (or unmapped)
            idxs = [k for k, m in enumerate(r["mapping"]) if m == i and pred(f, None, i)]
            if idxs:
                n += 1
            elif not any(m == i for m in r["mapping"]):
                # unmapped candidates are always kept; finding counted if it has no mapped candidate with pred false
                n += 1
    return n


def main():
    all_records = {}
    mapping = {}
    baselines = {}
    official = {}
    for r in ROUNDS:
        records, st = load_round(r)
        all_records[r] = records
        mapping[str(r)] = st
        base = {p: score(records, lambda x, *_: True, p) for p in PROFILES}
        baselines[str(r)] = base
        summ = json.load(open(BENCH / f"work/arms/crb-neutral-noskip-r{r}/report-summary.json", encoding="utf-8"))
        ov = summ["models"][MODEL]["overall"]
        official[str(r)] = {p: round(ov[p]["fbeta"] * 100, 1) for p in PROFILES}
        print(f"r{r} mapping={st}")
        print(f"r{r} baseline={base}")
        print(f"r{r} official F2={official[str(r)]}")
        for p in PROFILES:
            assert abs(base[p]["F2"] - official[str(r)][p]) <= 0.1, (r, p, base[p]["F2"], official[str(r)][p])

    filters = [("不过滤（现状）", lambda x, *_: True)]
    for th in THRESHOLDS:
        filters.append((f"conf>={th:.2f}", (lambda t: lambda x, *_: (x.get("confidence") or 0) >= t)(th)))

    rows = []
    for name, pred in filters:
        per_round = {}
        for r in ROUNDS:
            per_round[str(r)] = {
                p: score(all_records[r], pred, p) for p in PROFILES
            }
        # findings retained: direct confidence count on all findings (all rounds)
        kept_findings = {}
        for r in ROUNDS:
            arm = BENCH / f"work/arms/crb-neutral-noskip-r{r}"
            n = 0
            for fp in glob.glob(str(arm / "results/*.json")):
                jj = json.load(open(fp, encoding="utf-8"))
                for x in jj.get("findings") or []:
                    if pred(x, None, None):
                        n += 1
            kept_findings[str(r)] = n
        mean = {}
        for p in PROFILES:
            mean[p] = {
                k: round(sum(per_round[str(r)][p][k] for r in ROUNDS) / len(ROUNDS), 1)
                for k in ("P", "R", "F1", "F2")
            }
            for k in ("TP", "FP", "FN"):
                mean[p][k] = round(sum(per_round[str(r)][p][k] for r in ROUNDS) / len(ROUNDS), 1)
        rows.append({
            "name": name,
            "threshold": None if name.startswith("不过滤") else float(name.split(">=")[1]),
            "per_round": per_round,
            "mean": mean,
            "findings_kept": kept_findings,
            "mean_findings_kept": round(sum(kept_findings.values()) / len(ROUNDS), 1),
        })
        print(
            f"| {name} | {mean['core']['F2']:.1f} | {per_round['1']['core']['F2']:.1f} | {per_round['2']['core']['F2']:.1f} | {per_round['3']['core']['F2']:.1f} | "
            f"{mean['strict']['F2']:.1f} | {mean['all']['F2']:.1f} | {mean['core']['P']:.1f} | {mean['core']['R']:.1f} | {mean['all']['P']:.1f} | {mean['all']['R']:.1f} | {mean['all']['F2']:.1f} | {round(sum(kept_findings.values())/3,1)} |"
        )

    out = {
        "rounds": ROUNDS,
        "mapping": mapping,
        "baseline_per_round": baselines,
        "official_f2": official,
        "thresholds": THRESHOLDS,
        "rows": rows,
    }
    base_core = rows[0]["mean"]["core"]["F2"]
    base_strict = rows[0]["mean"]["strict"]["F2"]
    base_all = rows[0]["mean"]["all"]["F2"]
    lines = []
    lines.append("# CRB noskip 3 轮 · 不同置信度过滤离线计算（2026-12-31）\n\n")
    lines.append("> 数据：CRB offline 50 PR / 173 golden，precision-neutral noskip 三轮（`testFiles.skip=false`，`mrSkip=null`，repair 开）的官方 step3 判分结果（`work/official-crb-neutral-noskip-r{1,2,3}/results/deepseek-v4-pro/`），**不重跑 judge**。\n")
    lines.append("> 口径：无过滤复算与三轮官方 strict/core/all 完全一致；candidate 由官方 step2 从拼接意见文本抽取，与 finding 并非严格 1:1，采用字符 bigram 余弦 + 单调序列对齐做启发式 candidate→finding 映射（低于 0.2 的视为未映射并保留），属于**近似离线口径**。\n\n")
    lines.append("## 映射统计\n\n")
    lines.append("| round | candidates | findings | mapped | unmapped_low_sim | sim median | sim mean |\n|---|---:|---:|---:|---:|---:|---:|\n")
    for r in ROUNDS:
        st = mapping[str(r)]
        lines.append(f"| r{r} | {st['candidates']} | {st['findings']} | {st['mapped']} | {st['unmapped_low_sim']} | {st['sim_median']} | {st['sim_mean']} |\n")
    lines.append("\n## 置信度阈值扫描（三轮均值，官方 profile，β=2）\n\n")
    lines.append("| 过滤条件 | core F2 均值 | r1 core F2 | r2 core F2 | r3 core F2 | strict F2 均值 | all F2 均值 | core P | core R | all P | all R | all F2 | findings 留存均值 |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n")
    for row in rows:
        m = row["mean"]
        pr = row["per_round"]
        lines.append(
            f"| {row['name']} | {m['core']['F2']:.1f} | {pr['1']['core']['F2']:.1f} | {pr['2']['core']['F2']:.1f} | {pr['3']['core']['F2']:.1f} | "
            f"{m['strict']['F2']:.1f} | {m['all']['F2']:.1f} | {m['core']['P']:.1f} | {m['core']['R']:.1f} | {m['all']['P']:.1f} | {m['all']['R']:.1f} | {m['all']['F2']:.1f} | {row['mean_findings_kept']:.1f} |\n"
        )
    lines.append("\n## 与不过滤的差值（三轮均值，pp）\n\n")
    lines.append("| 过滤条件 | Δcore F2 | Δstrict F2 | Δall F2 | Δcore P | Δcore R | Δall P | Δall R |\n|---|---:|---:|---:|---:|---:|---:|---:|\n")
    base = rows[0]["mean"]
    for row in rows[1:]:
        m = row["mean"]
        lines.append(
            f"| {row['name']} | {m['core']['F2'] - base['core']['F2']:+.1f} | {m['strict']['F2'] - base['strict']['F2']:+.1f} | {m['all']['F2'] - base['all']['F2']:+.1f} | "
            f"{m['core']['P'] - base['core']['P']:+.1f} | {m['core']['R'] - base['core']['R']:+.1f} | {m['all']['P'] - base['all']['P']:+.1f} | {m['all']['R'] - base['all']['R']:+.1f} |\n"
        )
    lines.append("\n## 每轮核心指标（core profile，β=2）\n\n")
    lines.append("| 过滤条件 | r1 TP/FP/FN | r1 P/R/F2 | r2 TP/FP/FN | r2 P/R/F2 | r3 TP/FP/FN | r3 P/R/F2 |\n|---|---|---|---|---|---|---|\n")
    for row in rows:
        cells = []
        for r in ROUNDS:
            c = row["per_round"][str(r)]["core"]
            cells.append(f"{c['TP']}/{c['FP']}/{c['FN']}")
            cells.append(f"{c['P']:.1f}/{c['R']:.1f}/{c['F2']:.1f}")
        lines.append(f"| {row['name']} | " + " | ".join(cells) + " |\n")
    lines.append("\n## 结论\n\n")
    # compute best threshold by mean core F2
    best = max(rows[1:], key=lambda x: x["mean"]["core"]["F2"])
    lines.append(f"- 三轮均值下 core F2 最高的阈值为 **{best['name']}**（core F2 {best['mean']['core']['F2']:.1f}，对不过滤 {best['mean']['core']['F2'] - base_core:+.1f}pp；strict {best['mean']['strict']['F2']:.1f} / all {best['mean']['all']['F2']:.1f}）。\n")
    lines.append(f"- 不过滤基线：core F2 {base_core:.1f}、strict {base_strict:.1f}、all {base_all:.1f}；三轮 core F2 极差 {max(rows[0]['per_round'][str(r)]['core']['F2'] for r in ROUNDS) - min(rows[0]['per_round'][str(r)]['core']['F2'] for r in ROUNDS):.1f}pp。\n")
    lines.append("- 离线置信度过滤只重算 judge 已给出的 candidate 命中/误报，不重跑 judge，也不等同于真实按 `confidence.min` 过滤后重跑；阈值选择必须结合多轮波动看，不应只看单轮最优。\n")
    out["summary_md"] = "".join(lines)
    (Path(__file__).parent / "20261231-crb-noskip-confidence-sweep.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    (Path(__file__).parent / "20261231-crb-noskip-confidence-sweep.md").write_text("".join(lines), encoding="utf-8")
    print("wrote", Path(__file__).parent / "20261231-crb-noskip-confidence-sweep.md")


if __name__ == "__main__":
    main()
