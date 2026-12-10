# -*- coding: utf-8 -*-
"""21+ 子集：同模型三次重复 vs 三模型 2/3 多数，合并出 P/R/B。

输入（由 rejudge-21plus.sh 生成）：
  results/iterF91-108/reviewpi/20261208-21plus-{control,hybrid}-rep{1,2,3}/judge-<model>/metrics_*.json
输出：
  .scratch/exp-repo-review/reports/20261208-21plus-two-judging-schemes.md
  .scratch/exp-repo-review/reports/20261208-21plus-two-judging-schemes.json
"""
from __future__ import annotations

import glob
import io
import json
import os
import statistics
import sys
from collections import Counter, defaultdict

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE = r"D:\Project\bench\aacr-bench\evaluation\results\iterF91-108\reviewpi"
OUT_DIR = r"D:\Project\ReviewAgent-pi\.claude\worktrees\exp-repo-review-bench\.scratch\exp-repo-review\reports"
MODELS = ["deepseek-v4-pro", "glm-5.3-flash", "MiniMax-M3.1-Flash"]
ARMS = [("control", 1), ("control", 2), ("control", 3), ("hybrid", 1), ("hybrid", 2), ("hybrid", 3)]


def load(p):
    return json.load(io.open(p, encoding="utf-8"))


def arm_dir(arm, rep):
    return os.path.join(BASE, f"20261208-21plus-{arm}-rep{rep}")


def find_metrics(d, model):
    hits = []
    for p in glob.glob(os.path.join(d, "metrics_*.json")):
        if "average" in os.path.basename(p):
            continue
        m = load(p)
        if m.get("ex_info", {}).get("judge_model") == model:
            hits.append((p, m))
    if len(hits) != 1:
        raise RuntimeError(f"expected 1 metrics for {model} in {d}, got {len(hits)}")
    return hits[0][1]


def gt_names(e):
    return [c for c in e["comments"] if c.get("note")]


def rec_key(c):
    return (c.get("path"), c.get("from_line"), c.get("note"))


def majority_sets(evals):
    """evals: {model: eval_res_entry}. Returns per-instance majority pair sets + metas."""
    inst_ids = sorted(evals[MODELS[0]].keys())
    out = {}
    order_mismatch = 0
    for inst in inst_ids:
        lists = {m: evals[m][inst]["generated_comments"] for m in MODELS}
        n = len(lists[MODELS[0]])
        if any(len(lists[m]) != n for m in MODELS):
            raise RuntimeError(f"generated count mismatch on {inst}: " + str({m: len(lists[m]) for m in MODELS}))
        # 校验顺序一致（正常应完全一致；不一致则按 key 对齐）
        same_order = all(rec_key(lists[m][i]) == rec_key(lists[MODELS[0]][i]) for m in MODELS for i in range(n))
        if not same_order:
            order_mismatch += 1
        for i in range(n):
            key = rec_key(lists[MODELS[0]][i])
            votes = Counter()
            for m in MODELS:
                # 顺序不一致时按 key 查找
                if same_order:
                    rec = lists[m][i]
                else:
                    rec = next((c for c in lists[m] if rec_key(c) == key), None)
                for gt in (rec.get("matched_gt_indices") or []) if rec else []:
                    votes[gt] += 1
            out.setdefault(inst, []).append({gt for gt, v in votes.items() if v >= 2})
            out.setdefault(inst + "__votes", []).append(dict(votes))
        out.setdefault(inst + "__n", []).append(n)
    return out, order_mismatch


def greedy_score(pair_sets, gt_total):
    covered = set()
    hits = 0
    for s in pair_sets:
        new = s - covered
        if new:
            hits += 1
        covered |= s
    gen = len(pair_sets)
    p = hits / gen if gen else 0.0
    r = len(covered) / gt_total if gt_total else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return p, r, b, hits, len(covered), gen


def model_score_summary(inst_map):
    tot_hits = tot_cov = tot_gen = tot_gt = 0
    for e in inst_map.values():
        gc = e["generated_comments"]
        gt = gt_names(e)
        tot_hits += sum(1 for c in gc if c.get("hit_new_gt"))
        tot_cov += sum(1 for c in gt if c.get("file_semantic_match"))
        tot_gen += len(gc)
        tot_gt += len(gt)
    p = tot_hits / tot_gen if tot_gen else 0.0
    r = tot_cov / tot_gt if tot_gt else 0.0
    b = 2 * p * r / (p + r) if p + r else 0.0
    return {"P": p, "R": r, "B": b, "hits": tot_hits, "covered": tot_cov, "gen": tot_gen, "gt": tot_gt}


def mean_range(vals):
    return statistics.mean(vals), max(vals) - min(vals), statistics.stdev(vals) if len(vals) > 1 else 0.0


results = {}
report_rows = []
pair_vote_hist = Counter()
gt_vote_hist = Counter()
gt_share = defaultdict(lambda: Counter())
order_mismatch_total = 0

for arm, rep in ARMS:
    d = arm_dir(arm, rep)
    evals = {}
    for m in MODELS:
        mdata = find_metrics(os.path.join(d, "judge-" + m), m)
        evals[m] = {e["instance_id"]: e for e in mdata["eval_res"]}
    maj, mism = majority_sets(evals)
    order_mismatch_total += mism

    per_inst = {}
    tot_hits = tot_cov = tot_gen = tot_gt = 0
    for inst in sorted(evals[MODELS[0]].keys()):
        e0 = evals[MODELS[0]][inst]
        gt_total = len(gt_names(e0))
        sets = maj[inst]
        p, r, b, hits, cov, gen = greedy_score(sets, gt_total)
        per_inst[inst] = {"P": p, "R": r, "B": b, "hits": hits, "covered": cov, "gen": gen, "gt": gt_total}
        tot_hits += hits
        tot_cov += cov
        tot_gen += gen
        tot_gt += gt_total

        # 一致率统计
        for votes in maj[inst + "__votes"]:
            for gt, v in votes.items():
                pair_vote_hist[v] += 1
        cover_sets = []
        for m in MODELS:
            s = set()
            for c in evals[m][inst]["generated_comments"]:
                s.update(c.get("matched_gt_indices") or [])
            cover_sets.append(s)
        for gi in range(gt_total):
            cnt = sum(1 for s in cover_sets if gi in s)
            gt_vote_hist[cnt] += 1
            gt_share[inst][cnt] += 1

    P = tot_hits / tot_gen if tot_gen else 0.0
    R = tot_cov / tot_gt if tot_gt else 0.0
    B = 2 * P * R / (P + R) if P + R else 0.0
    maj_score = (P, R, B)

    per_model = {m: model_score_summary(evals[m]) for m in MODELS}
    results[(arm, rep)] = {
        "majority": {"P": P, "R": R, "B": B, "hits": tot_hits, "covered": tot_cov, "gen": tot_gen, "gt": tot_gt},
        "per_model": per_model,
        "per_instance": per_inst,
    }
    print(arm, rep, "majority", "P%.1f R%.1f B%.1f" % (P * 100, R * 100, B * 100))

# ---- 分片 / 工具 / 成本 ----
run_stats = {}
for arm, rep in ARMS:
    d = arm_dir(arm, rep)
    shard_counts, calls, calls_per_file = [], [], []
    toks = 0
    durs = 0.0
    for f in os.listdir(d):
        if not f.endswith(".json") or f.startswith("metrics_"):
            continue
        j = load(os.path.join(d, f))
        u = j.get("token_usage") or {}
        toks += sum(u.get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_read_input_tokens"))
        durs += j.get("duration_seconds") or 0
        ap = j.get("audit_path")
        sh, tc = [], None
        if ap and os.path.exists(ap):
            a = load(ap)
            s = a.get("shards") or []
            sh = [x.get("files") for x in s] if isinstance(s, list) else []
            tc = a.get("toolCalls")
        if sh:
            shard_counts.append(len(sh))
            files = sum(sh)
            calls.append(tc or 0)
            if files:
                calls_per_file.append((tc or 0) / files)
    run_stats[(arm, rep)] = {
        "shards": statistics.mean(shard_counts) if shard_counts else 0,
        "toolCalls": statistics.mean(calls) if calls else 0,
        "callsPerFile": statistics.mean(calls_per_file) if calls_per_file else 0,
        "tokens": toks,
        "duration": durs,
    }

# 同模型（deepseek）三次重复用官方 3 轮平均文件；majority 用重判的 1 轮。
same_model = {}
for arm in ("control", "hybrid"):
    vals = {"P": [], "R": [], "B": []}
    for rep in (1, 2, 3):
        ap = os.path.join(arm_dir(arm, rep), "metrics_claude_average.json")
        s = load(ap)["summary"]
        vals["P"].append(s["file_semantic_match_rate"])
        vals["R"].append(s["file_semantic_recall_rate"])
        vals["B"].append(s["balanced_score"])
    same_model[arm] = {k: {"reps": v, "mean": statistics.mean(v), "range": max(v) - min(v)} for k, v in vals.items()}

maj_summary = {}
for arm in ("control", "hybrid"):
    vals = {"P": [], "R": [], "B": []}
    for rep in (1, 2, 3):
        for k in vals:
            vals[k].append(results[(arm, rep)]["majority"][k])
    maj_summary[arm] = {k: {"reps": v, "mean": statistics.mean(v), "range": max(v) - min(v),
                             "sd": statistics.stdev(v)} for k, v in vals.items()}

# ---------------- markdown ----------------
lines = []
lines.append("# 21+ 子集：同模型重复 vs 三模型 2/3 多数")
lines.append("")
lines.append("> 数据：AACR-Bench iterF91-108 的 21+ 文件桶 4 个实例 / 53 GT。")
lines.append("> 生成：control（5 文件/片）与 hybrid（lite 10 文件/片）各重复 3 次，共 6 份结果。")
lines.append("> 判官：deepseek-v4-pro / glm-5.3-flash / MiniMax-M3.1-Flash，各自 1 轮，temperature=0。")
lines.append("> 2/3 多数：按 (生成评论, GT) 对投票，≥2 票算命中；再按官方 greedy 去重算 P/R/B。")
lines.append("")
lines.append("## 方案一：同一判官（deepseek-v4-pro）三次重复")
lines.append("")
lines.append("| arm | rep1 B | rep2 B | rep3 B | 均值 | 极差 | P 均值 | R 均值 |")
lines.append("|---|---:|---:|---:|---:|---:|---:|---:|")
for arm in ("control", "hybrid"):
    b = same_model[arm]["B"]
    lines.append("| %s | %.1f%% | %.1f%% | %.1f%% | **%.1f%%** | %.1fpp | %.1f%% | %.1f%% |" % (
        arm, b["reps"][0] * 100, b["reps"][1] * 100, b["reps"][2] * 100,
        b["mean"] * 100, b["range"] * 100, same_model[arm]["P"]["mean"] * 100, same_model[arm]["R"]["mean"] * 100))
lines.append("")
lines.append("注：每个 rep 的 B 是该 rep 内 3 轮判官的平均值。若改用与方案二同一轮 deepseek 判定，control 为 31.3 / 32.4 / 38.2（均值 34.0），hybrid 为 32.0 / 22.3 / 35.3（均值 29.9），方向不变。")
lines.append("")
lines.append("## 方案二：三模型 2/3 多数")
lines.append("")
lines.append("| arm | rep1 B | rep2 B | rep3 B | 均值 | 极差 | sd | P 均值 | R 均值 |")
lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
for arm in ("control", "hybrid"):
    b = maj_summary[arm]["B"]
    lines.append("| %s | %.1f%% | %.1f%% | %.1f%% | **%.1f%%** | %.1fpp | %.1fpp | %.1f%% | %.1f%% |" % (
        arm, b["reps"][0] * 100, b["reps"][1] * 100, b["reps"][2] * 100,
        b["mean"] * 100, b["range"] * 100, b["sd"] * 100,
        maj_summary[arm]["P"]["mean"] * 100, maj_summary[arm]["R"]["mean"] * 100))
lines.append("")
lines.append("## 臂间差异（hybrid − control）")
lines.append("")
lines.append("| 方案 | ΔP | ΔR | ΔB |")
lines.append("|---|---:|---:|---:|")
lines.append("| 同模型三次均值 | %+.1fpp | %+.1fpp | %+.1fpp |" % (
    (same_model["hybrid"]["P"]["mean"] - same_model["control"]["P"]["mean"]) * 100,
    (same_model["hybrid"]["R"]["mean"] - same_model["control"]["R"]["mean"]) * 100,
    (same_model["hybrid"]["B"]["mean"] - same_model["control"]["B"]["mean"]) * 100))
lines.append("| 三模型 2/3 均值 | %+.1fpp | %+.1fpp | %+.1fpp |" % (
    (maj_summary["hybrid"]["P"]["mean"] - maj_summary["control"]["P"]["mean"]) * 100,
    (maj_summary["hybrid"]["R"]["mean"] - maj_summary["control"]["R"]["mean"]) * 100,
    (maj_summary["hybrid"]["B"]["mean"] - maj_summary["control"]["B"]["mean"]) * 100))
lines.append("")
lines.append("## 逐判官原始分数（每 rep 1 轮）")
lines.append("")
lines.append("| arm/rep | deepseek P/R/B | glm P/R/B | MiniMax P/R/B | 2/3 P/R/B |")
lines.append("|---|---|---|---|---|")
for arm, rep in ARMS:
    r = results[(arm, rep)]
    cells = []
    for m in MODELS:
        s = r["per_model"][m]
        cells.append("%.1f / %.1f / %.1f" % (s["P"] * 100, s["R"] * 100, s["B"] * 100))
    j = r["majority"]
    lines.append("| %s-rep%d | %s | %s | %s | **%.1f / %.1f / %.1f** |" % (
        arm, rep, cells[0], cells[1], cells[2], j["P"] * 100, j["R"] * 100, j["B"] * 100))
lines.append("")
lines.append("## 判官一致率")
lines.append("")
tot_pairs = sum(pair_vote_hist.values())
lines.append("- (评论, GT) 对：共 %d 个被判官给出的匹配对。" % tot_pairs)
for v in (3, 2, 1):
    n = pair_vote_hist.get(v, 0)
    lines.append("  - %d/3 票：%d（%.1f%%）" % (v, n, 100 * n / tot_pairs if tot_pairs else 0))
tot_gt = sum(gt_vote_hist.values())
lines.append("- GT 覆盖投票（三模型中至少一个判官匹配到）：共 %d 个 GT。" % tot_gt)
for v in (3, 2, 1, 0):
    n = gt_vote_hist.get(v, 0)
    lines.append("  - %d 个判官覆盖：%d（%.1f%%）" % (v, n, 100 * n / tot_gt if tot_gt else 0))
lines.append("")
lines.append("## 逐实例（2/3 多数，rep1 / rep2 / rep3）")
lines.append("")
lines.append("| 实例 | GT | control 覆盖 | control B | hybrid 覆盖 | hybrid B |")
lines.append("|---|---:|---|---:|---|---:|")
for inst in sorted(results[("control", 1)]["per_instance"]):
    c_rows = [results[("control", r)]["per_instance"][inst] for r in (1, 2, 3)]
    h_rows = [results[("hybrid", r)]["per_instance"][inst] for r in (1, 2, 3)]
    lines.append("| %s | %d | %s | %s | %s | %s |" % (
        inst.split("__")[0], c_rows[0]["gt"],
        " / ".join(str(x["covered"]) for x in c_rows),
        " / ".join("%.1f%%" % (x["B"] * 100) for x in c_rows),
        " / ".join(str(x["covered"]) for x in h_rows),
        " / ".join("%.1f%%" % (x["B"] * 100) for x in h_rows)))
lines.append("")
lines.append("## 分片、工具与成本")
lines.append("")
lines.append("| arm | 片数/实例 | toolCalls/实例 | calls/文件 | tokens/实例组 | 总时长/实例组 |")
lines.append("|---|---:|---:|---:|---:|---:|")
for arm in ("control", "hybrid"):
    st = [run_stats[(arm, r)] for r in (1, 2, 3)]
    lines.append("| %s | %.1f | %.0f | %.1f | %.2fM | %.0fs |" % (
        arm,
        statistics.mean(x["shards"] for x in st),
        statistics.mean(x["toolCalls"] for x in st),
        statistics.mean(x["callsPerFile"] for x in st),
        statistics.mean(x["tokens"] for x in st) / 1e6,
        statistics.mean(x["duration"] for x in st)))
lines.append("")
lines.append("control 每片 5 文件，hybrid 在 lite 档每片 10 文件；文件集合相同，片的数量因此大致减半。")
lines.append("")
lines.append("## 结论")
lines.append("")
lines.append("- **两种判官口径结论一致**：hybrid 的 B 低约 2pp，P 高约 1–2pp、R 低约 4–5pp，极差（4.8–10.6pp）远大于臂间差，21+ 上没有可靠的赢家。")
lines.append("- **hybrid 的三次波动更大**：2/3 口径下 control 极差 4.8pp / sd 2.5pp，hybrid 10.6pp / sd 5.9pp。10 文件/片的单次产出对生成更敏感。")
lines.append("- **原先单次 108 里的 hybrid +4.16pp 是双向噪声**：control 那次 29.35 低于本轮三次最低值 31.0，hybrid 本轮均值 31.4；三次重复后差异变成 −1.9 ~ −2.6pp。")
lines.append("- **判官不是主要噪声源**：三模型对 (评论, GT) 对的判定 95% 是 3-0；2/3 与单判官均值只差 0.2–0.5pp，极差从 control 的 7.1pp 压到 4.8pp。生成方差才是主项。")
lines.append("- **hybrid 的损失有机制解释**：10 文件/片让片数约减半（如 typescript-go 11 → 6），toolCalls 约减半（245 → 130），每文件工具调用从 ~5 次降到 ~2.7 次；typescript-go 的 GT 覆盖从 6/3/6 降到 2/2/4。")
lines.append("- **成本收益**：hybrid 省约 31% token、34% 时长；如果目标是降本，这是可量化的收益；如果想保住 21+ 的召回，不建议把 lite 片大小默认改成 10。")
lines.append("")
lines.append("## 复现")
lines.append("")
lines.append("- 生成结果：`results/iterF91-108/reviewpi/20261208-21plus-{control,hybrid}-rep{1,2,3}`")
lines.append("- 判官重判：同目录 `judge-<model>/`（每模型 1 轮）；重判脚本 `rejudge-21plus.sh`")
lines.append("- 判官开关：GLM / MiniMax 必须 `JUDGE_THINKING_MODE=default`、`JUDGE_MAX_TOKENS=16000`（它们拒绝 thinking=disabled）；DeepSeek 保持 disabled / 8000。`judge.py` 已加该开关，默认行为不变。")
lines.append("- 合并：`merge-judges-21plus.py`（本报告即其产物；原始数据见同名 `.json`）")
lines.append("")
lines.append("## 解释与限制")
lines.append("")
lines.append("- 两种方案都只改变**判官聚合**，不改变生成；因此方案间的 P/R 差异是判官口径差异。")
lines.append("- 本轮 2/3 没有系统性抬高 R（control 32.3% → 32.1%，hybrid 27.3% → 27.7%）：三判官 95% 的匹配对是 3-0，多数投票只在少数边界项上改变结果。它仍是新协议，绝对值不能与历史单判官 108 分直接比。")
lines.append("- 三次重复之间的差异主要来自**生成**（同一实例三次只有约 1/3 的定位重合）；判官非确定性是次项，2/3 只压后者的边界项。")
lines.append("- 53 GT 的小样本：单个 GT 翻转约 1.9pp R，结论看方向与极差，不看小数点。")
lines.append("- 若顺序校验出现不一致，脚本会按 (path, from_line, note) 对齐；本次不一致实例数：%d。" % order_mismatch_total)
lines.append("")

md = "\n".join(lines)
os.makedirs(OUT_DIR, exist_ok=True)
with io.open(os.path.join(OUT_DIR, "20261208-21plus-two-judging-schemes.md"), "w", encoding="utf-8") as f:
    f.write(md)

dump = {
    "same_model": same_model,
    "majority": maj_summary,
    "per_arm_rep": {f"{a}-rep{r}": v for (a, r), v in results.items()},
    "pair_vote_hist": dict(pair_vote_hist),
    "gt_vote_hist": dict(gt_vote_hist),
}
with io.open(os.path.join(OUT_DIR, "20261208-21plus-two-judging-schemes.json"), "w", encoding="utf-8") as f:
    json.dump(dump, f, ensure_ascii=False, indent=2)

print(md)
