# -*- coding: utf-8 -*-
"""21+ 三次重复实验结果：多维波动分析。

维度：arm × rep × instance × shard × GT × judge × cost。
产出：reports/20261208-21plus-variance-analysis.md + .json
"""
from __future__ import annotations

import glob
import io
import json
import math
import os
import statistics
import sys
from collections import Counter, defaultdict

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE = r"D:\Project\bench\aacr-bench\evaluation\results\iterF91-108\reviewpi"
OUT_DIR = r"D:\Project\ReviewAgent-pi\.claude\worktrees\exp-repo-review-bench\.scratch\exp-repo-review\reports"
MODELS = ["deepseek-v4-pro", "glm-5.3-flash", "MiniMax-M3.1-Flash"]
INSTS = [
    "microsoft__typescript-go@b970689",
    "lvgl__lvgl@e526b2a",
    "gofr-dev__gofr@2c0c099",
    "ollama__ollama@b6002f6",
]
ARMS = [("control", r) for r in (1, 2, 3)] + [("hybrid", r) for r in (1, 2, 3)]


def load(p):
    return json.load(io.open(p, encoding="utf-8"))


def adir(arm, rep):
    return os.path.join(BASE, f"20261208-21plus-{arm}-rep{rep}")


def find_metrics(d, model):
    hits = []
    for p in glob.glob(os.path.join(d, "metrics_*.json")):
        if "average" in os.path.basename(p):
            continue
        m = load(p)
        if m.get("ex_info", {}).get("judge_model") == model:
            hits.append(m)
    if len(hits) != 1:
        raise RuntimeError(f"expected 1 metrics for {model} in {d}, got {len(hits)}")
    return hits[0]


def gt_notes(e):
    return [c for c in e["comments"] if c.get("note")]


def majority_covered(evals):
    """per instance: majority pair sets -> greedy -> covered set, hits, gen."""
    out = {}
    for inst in evals[MODELS[0]]:
        lists = [evals[m][inst]["generated_comments"] for m in MODELS]
        n = len(lists[0])
        sets = []
        for i in range(n):
            votes = Counter()
            for lst in lists:
                for gt in lst[i].get("matched_gt_indices") or []:
                    votes[gt] += 1
            sets.append({gt for gt, v in votes.items() if v >= 2})
        covered = set()
        hits = 0
        for s in sets:
            if s - covered:
                hits += 1
            covered |= s
        out[inst] = {"covered": covered, "hits": hits, "gen": n, "gt": len(gt_notes(evals[MODELS[0]][inst]))}
    return out


data = {}
for arm, rep in ARMS:
    d = adir(arm, rep)
    evals = {m: {e["instance_id"]: e for e in find_metrics(os.path.join(d, "judge-" + m), m)["eval_res"]} for m in MODELS}
    maj = majority_covered(evals)
    per_inst = {}
    for inst in INSTS:
        r = load(os.path.join(d, inst + ".json"))
        a = load(r["audit_path"])
        cov = (a.get("coverage") or {}).get("counts") or {}
        causes = cov.get("byCause") or {}
        u = r.get("token_usage") or {}
        shards = a.get("shards") or []
        per_inst[inst] = {
            "maj": maj[inst],
            "findings": r.get("findings_count"),
            "duration": r.get("duration_seconds"),
            "tokens": sum(u.get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_read_input_tokens")),
            "input": u.get("input_tokens") or 0,
            "output": u.get("output_tokens") or 0,
            "cache": u.get("cache_read_input_tokens") or 0,
            "shards": len(shards),
            "shard_files": [s.get("files") for s in shards],
            "shard_calls": [s.get("toolCalls") for s in shards],
            "toolCalls": a.get("toolCalls"),
            "hunks": cov.get("hunks"),
            "candidate": cov.get("candidate"),
            "notReached": cov.get("notReached"),
            "budget": causes.get("budget"),
            "noSignal": causes.get("no-signal"),
            "trunc": a.get("truncationReasons") or [],
            "complete": all(s.get("complete") is not False for s in shards),
            "gt_notes": [c.get("note") for c in gt_notes(evals[MODELS[0]][inst])],
        }
    # 主判官 3 轮平均（方案一）
    avg = load(os.path.join(d, "metrics_claude_average.json"))["summary"]
    data[(arm, rep)] = {
        "per_inst": per_inst,
        "deepseek_avg": {
            "P": avg["file_semantic_match_rate"],
            "R": avg["file_semantic_recall_rate"],
            "B": avg["balanced_score"],
            "gen": avg["generated_notes"],
            "hits": avg["matched_generated_notes"],
            "covered": avg["matched_file_semantic_notes"],
            "gt": avg["expected_notes"],
            "tokens": avg["total_tokens"],
            "duration": avg["total_duration_seconds"],
        },
    }

# 聚合
def agg_rep(arm, rep):
    p = data[(arm, rep)]["per_inst"]
    hits = sum(v["maj"]["hits"] for v in p.values())
    gen = sum(v["maj"]["gen"] for v in p.values())
    covered = set()
    gt = 0
    # per-instance coverage sets 需要带 instance 区分
    for inst, v in p.items():
        covered |= {(inst, g) for g in v["maj"]["covered"]}
        gt += v["maj"]["gt"]
    P = hits / gen if gen else 0
    R = len(covered) / gt if gt else 0
    B = 2 * P * R / (P + R) if P + R else 0
    return {
        "P": P, "R": R, "B": B, "hits": hits, "gen": gen, "covered": len(covered), "gt": gt,
        "tokens": sum(v["tokens"] for v in p.values()),
        "duration": sum(v["duration"] for v in p.values()),
        "shards": sum(v["shards"] for v in p.values()),
        "toolCalls": sum(v["toolCalls"] for v in p.values()),
        "budget": sum(v["budget"] for v in p.values()),
        "noSignal": sum(v["noSignal"] for v in p.values()),
        "notReached": sum(v["notReached"] for v in p.values()),
        "hunks": sum(v["hunks"] for v in p.values()),
    }

rep_agg = {(a, r): agg_rep(a, r) for a, r in ARMS}

# GT 维度：每臂三次重复的覆盖次数分布
gt_stability = {}
for arm in ("control", "hybrid"):
    hist = Counter()
    union_n = inter_n = 0
    for inst in INSTS:
        sets = [{(inst, g) for g in data[(arm, r)]["per_inst"][inst]["maj"]["covered"]} for r in (1, 2, 3)]
        uni = set().union(*sets)
        inter = set.intersection(*sets)
        union_n += len(uni)
        inter_n += len(inter)
        for g in range(data[(arm, 1)]["per_inst"][inst]["maj"]["gt"]):
            hist[sum(1 for s in sets if (inst, g) in s)] += 1
    gt_total = sum(data[(arm, 1)]["per_inst"][i]["maj"]["gt"] for i in INSTS)
    gt_stability[arm] = {"hist": dict(hist), "union": union_n, "inter": inter_n, "gt": gt_total}

# 分片维度
shards_rows = []
for arm, rep in ARMS:
    for inst, v in data[(arm, rep)]["per_inst"].items():
        for files, calls in zip(v["shard_files"], v["shard_calls"]):
            shards_rows.append({"arm": arm, "rep": rep, "inst": inst.split("__")[0], "files": files, "calls": calls})

# 输出报告
lines = []
A = lines.append
A("# 21+ 三次重复：多维波动分析")
A("")
A("> 数据：AACR iterF91-108 的 21+ 桶，4 实例 / 53 GT；control（5 文件/片）×3、hybrid（lite 10 文件/片）×3。")
A("> 评分：三模型 2/3 多数（与单判官三次平均结论一致）；成本取自生成结果 JSON。")
A("")
A("## 1. arm × rep 总表")
A("")
A("| arm/rep | P | R | B | 生成 | 命中 | 覆盖 GT | token | 时长 | 片数 | toolCalls | budget 未覆盖 | no-signal |")
A("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for (arm, rep) in ARMS:
    r = rep_agg[(arm, rep)]
    A("| %s-rep%d | %.1f%% | %.1f%% | %.1f%% | %d | %d | %d/%d | %.2fM | %.0fs | %d | %d | %d | %d |" % (
        arm, rep, r["P"] * 100, r["R"] * 100, r["B"] * 100, r["gen"], r["hits"], r["covered"], r["gt"],
        r["tokens"] / 1e6, r["duration"], r["shards"], r["toolCalls"], r["budget"], r["noSignal"]))
A("")

A("## 2. 波动分解（三次重复）")
A("")
A("| 指标 | control 均值 | control 极差 | control sd | hybrid 均值 | hybrid 极差 | hybrid sd | 臂间差 |")
A("|---|---:|---:|---:|---:|---:|---:|---:|")
for key, label, pct in [
    ("B", "B", True), ("R", "R", True), ("P", "P", True),
    ("gen", "生成条数", False), ("covered", "覆盖 GT", False),
    ("tokens", "token", False), ("duration", "时长(s)", False),
    ("toolCalls", "toolCalls", False), ("budget", "budget 未覆盖 hunk", False),
    ("noSignal", "no-signal hunk", False),
]:
    vals = {}
    for arm in ("control", "hybrid"):
        xs = [rep_agg[(arm, r)][key] for r in (1, 2, 3)]
        vals[arm] = (statistics.mean(xs), max(xs) - min(xs), statistics.stdev(xs))
    fmt = (lambda x: "%.1f%%" % (x * 100)) if pct else (lambda x: "%.0f" % x)
    if key == "tokens":
        fmt = lambda x: "%.2fM" % (x / 1e6)
    A("| %s | %s | %s | %s | %s | %s | %s | %s |" % (
        label, fmt(vals["control"][0]), fmt(vals["control"][1]), fmt(vals["control"][2]),
        fmt(vals["hybrid"][0]), fmt(vals["hybrid"][1]), fmt(vals["hybrid"][2]),
        fmt(vals["hybrid"][0] - vals["control"][0])))
A("")

A("## 3. 逐实例（2/3 多数）")
A("")
A("| 实例 | GT | control B（三次） | hybrid B（三次） | control 覆盖 | hybrid 覆盖 |")
A("|---|---:|---|---|---|---|")
for inst in INSTS:
    cb = [rep_agg[(a, r)] for a, r in []]
    cvals = []
    hvals = []
    ccov = []
    hcov = []
    for rep in (1, 2, 3):
        for arm, bs, cs in (("control", cvals, ccov), ("hybrid", hvals, hcov)):
            v = data[(arm, rep)]["per_inst"][inst]["maj"]
            P = v["hits"] / v["gen"] if v["gen"] else 0
            R = len(v["covered"]) / v["gt"] if v["gt"] else 0
            B = 2 * P * R / (P + R) if P + R else 0
            bs.append(B)
            cs.append(len(v["covered"]))
    A("| %s | %d | %s | %s | %s | %s |" % (
        inst.split("__")[0], data[("control", 1)]["per_inst"][inst]["maj"]["gt"],
        " / ".join("%.1f%%" % (x * 100) for x in cvals),
        " / ".join("%.1f%%" % (x * 100) for x in hvals),
        " / ".join(str(x) for x in ccov),
        " / ".join(str(x) for x in hcov)))
A("")

A("逐实例均值与臂间差：")
A("")
A("| 实例 | GT | control 均值 B | hybrid 均值 B | ΔB |")
A("|---|---:|---:|---:|---:|")
for inst in INSTS:
    means = {}
    for arm in ("control", "hybrid"):
        bs = []
        for rep in (1, 2, 3):
            v = data[(arm, rep)]["per_inst"][inst]["maj"]
            P = v["hits"] / v["gen"] if v["gen"] else 0
            R = len(v["covered"]) / v["gt"] if v["gt"] else 0
            bs.append(2 * P * R / (P + R) if P + R else 0)
        means[arm] = statistics.mean(bs)
    A("| %s | %d | %.1f%% | %.1f%% | %+.1fpp |" % (
        inst.split("__")[0], data[("control", 1)]["per_inst"][inst]["maj"]["gt"],
        means["control"] * 100, means["hybrid"] * 100,
        (means["hybrid"] - means["control"]) * 100))
A("")

A("## 4. GT 稳定性（三次重复）")
A("")
A("| arm | 3 次都覆盖 | 2 次 | 1 次 | 0 次 | 并集覆盖 | 交集覆盖 | 单次均值 |")
A("|---|---:|---:|---:|---:|---|---|---:|")
for arm in ("control", "hybrid"):
    st = gt_stability[arm]
    h = st["hist"]
    mean_cov = statistics.mean([rep_agg[(arm, r)]["covered"] for r in (1, 2, 3)])
    A("| %s | %d | %d | %d | %d | %d/%d（%.1f%%） | %d/%d（%.1f%%） | %.1f |" % (
        arm, h.get(3, 0), h.get(2, 0), h.get(1, 0), h.get(0, 0),
        st["union"], st["gt"], st["union"] / st["gt"] * 100,
        st["inter"], st["gt"], st["inter"] / st["gt"] * 100, mean_cov))
A("")
A("逐实例：")
A("")
A("| 实例 | GT | control 3/2/1/0 | control 并集 | hybrid 3/2/1/0 | hybrid 并集 |")
A("|---|---:|---|---:|---|---:|")
for inst in INSTS:
    cells = []
    for arm in ("control", "hybrid"):
        sets = [{(inst, g) for g in data[(arm, r)]["per_inst"][inst]["maj"]["covered"]} for r in (1, 2, 3)]
        gt = data[(arm, 1)]["per_inst"][inst]["maj"]["gt"]
        hist = Counter(sum(1 for s in sets if (inst, g) in s) for g in range(gt))
        cells.append("%d/%d/%d/%d" % (hist.get(3, 0), hist.get(2, 0), hist.get(1, 0), hist.get(0, 0)))
        cells.append(str(len(set().union(*sets))))
    A("| %s | %d | %s | %s | %s | %s |" % (
        inst.split("__")[0], data[("control", 1)]["per_inst"][inst]["maj"]["gt"],
        cells[0], cells[1], cells[2], cells[3]))
A("")

A("## 5. 分片维度")
A("")
A("| arm | 片数 | 每片文件 | 每片调用（中位） | 每文件调用 | 片级最大调用 |")
A("|---|---:|---:|---:|---:|---:|")
for arm in ("control", "hybrid"):
    rows = [x for x in shards_rows if x["arm"] == arm]
    calls = [x["calls"] for x in rows]
    files = [x["files"] for x in rows]
    A("| %s | %d | %.1f | %.0f | %.1f | %d |" % (
        arm, len(rows), statistics.mean(files), statistics.median(calls),
        sum(calls) / sum(files), max(calls)))
A("")

A("## 6. 成本维度（三次均值）")
A("")
A("| arm | input | output | cache read | 合计 | 每实例 |")
A("|---|---:|---:|---:|---:|---:|")
for arm in ("control", "hybrid"):
    ins = outs = caches = toks = 0
    for rep in (1, 2, 3):
        for v in data[(arm, rep)]["per_inst"].values():
            ins += v["input"]; outs += v["output"]; caches += v["cache"]; toks += v["tokens"]
    A("| %s | %.2fM | %.2fM | %.2fM | %.2fM | %.2fM |" % (
        arm, ins / 3 / 1e6, outs / 3 / 1e6, caches / 3 / 1e6, toks / 3 / 1e6, toks / 3 / 4 / 1e6))
A("")

A("## 7. 判官维度")
A("")
A("| arm/rep | deepseek B | glm B | MiniMax B | 2/3 B |")
A("|---|---:|---:|---:|---:|")
for (arm, rep) in ARMS:
    row = []
    for m in MODELS:
        s = find_metrics(os.path.join(adir(arm, rep), "judge-" + m), m)["summary"]
        row.append(s["balanced_score"])
    A("| %s-rep%d | %.1f%% | %.1f%% | %.1f%% | %.1f%% |" % (
        arm, rep, row[0] * 100, row[1] * 100, row[2] * 100, rep_agg[(arm, rep)]["B"] * 100))
A("")

A("## 8. 相关性（n=6，仅作方向参考）")
A("")
A("| 变量 | 与 B 的 Pearson r |")
A("|---|---:|")
for key, label in [
    ("covered", "覆盖 GT"), ("gen", "生成条数"), ("budget", "budget 未覆盖 hunk"),
    ("toolCalls", "toolCalls"), ("shards", "片数"), ("tokens", "token"), ("duration", "时长"),
]:
    xs = [rep_agg[(a, r)][key] for a, r in ARMS]
    ys = [rep_agg[(a, r)]["B"] for a, r in ARMS]
    mx, my = statistics.mean(xs), statistics.mean(ys)
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    den = math.sqrt(sum((x - mx) ** 2 for x in xs) * sum((y - my) ** 2 for y in ys))
    r = num / den if den else 0.0
    A("| %s | %+.2f |" % (label, r))
A("")

A("## 9. 归因")
A("")
A("- 波动的主项是**GT 覆盖**，不是判官也不是成本：B 与覆盖 GT 的 r=+0.94、与 budget 未覆盖 hunk 的 r=−0.73；与 token（r=+0.09）、toolCalls（r=+0.20）几乎无关。")
A("- 三次运行的稳定核心很小：control 只有 9/53（17%）的 GT 三次都覆盖，并集 24/53（45.3%）；hybrid 交集 9、并集 20。单次 17 个，说明**单次运行只覆盖能力集合的约 70%**，多跑一次能补到并集。")
A("- 臂间差是**实例特异**的：hybrid 在 microsoft −11.5pp、ollama −10.2pp，但在 lvgl +4.1pp、gofr +5.8pp；总体 −1.9pp 是两种相反效果的抵消，不能概括为“10 文件更差”。")
A("- hybrid rep2 的低值有明确机制：片数少 → 总补漏容量少（16 片 × 8 = 128 请求），`budget` 未覆盖 hunk 升到 168（三次最高），gofr 单实例就有 44 个。")
A("- 判官不是主项：三模型 95% 的匹配对是 3-0；2/3 与单判官均值差 0.2–0.5pp。")
A("- 成本稳定：token/时长的三次波动远小于 B 的波动（token sd 1.01M/0.42M）；10 文件/片省 31% token、34% 时长。")
A("")

md = "\n".join(lines)
os.makedirs(OUT_DIR, exist_ok=True)
with io.open(os.path.join(OUT_DIR, "20261208-21plus-variance-analysis.md"), "w", encoding="utf-8") as f:
    f.write(md)
with io.open(os.path.join(OUT_DIR, "20261208-21plus-variance-analysis.json"), "w", encoding="utf-8") as f:
    json.dump({
        "rep_agg": {f"{a}-rep{r}": v for (a, r), v in rep_agg.items()},
        "gt_stability": gt_stability,
        "shards": shards_rows,
        "per_inst": {f"{a}-rep{r}": {i: {k: v for k, v in x.items() if k not in ("maj",)} | {"covered": len(x["maj"]["covered"]), "covered_gt": sorted(x["maj"]["covered"]), "gen": x["maj"]["gen"], "hits": x["maj"]["hits"], "gt": x["maj"]["gt"]} for i, x in d["per_inst"].items()} for (a, r), d in data.items()},
    }, f, ensure_ascii=False, indent=2)
print(md)
