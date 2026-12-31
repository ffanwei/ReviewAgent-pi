#!/usr/bin/env python3
"""Analyze judge labels for Phase 6 refuted candidates (full139 3 rounds)."""
from __future__ import annotations
import collections, glob, json, sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[2] / "bench/reviewAgent-bench"
ROOTS = [f"work/aacr/results/v2_1/refuted-judge/20261231-full139-r{r}" for r in (1, 2, 3)]

def main():
    out = {"rounds": {}, "by_reason": {}, "by_severity": {}, "examples": []}
    total = collections.Counter()
    reason = collections.defaultdict(lambda: collections.Counter())
    sev = collections.defaultdict(lambda: collections.Counter())
    cov_union = set(); pairs = 0; mismatches = 0
    for idx, root in enumerate(ROOTS, start=1):
        mf = sorted(glob.glob(str(BENCH / root / "metrics_claude_*.json")))[-1]
        m = json.load(open(mf, encoding="utf-8"))
        rc = collections.Counter()
        for e in m.get("eval_res") or []:
            iid = e["instance_id"]
            res = json.load(open(BENCH / root / f"{iid}.json", encoding="utf-8"))
            outs = res.get("review_output") or []
            gens = e.get("generated_comments") or []
            if len(outs) != len(gens):
                mismatches += 1
                continue
            for o, g in zip(outs, gens):
                if o.get("file") != g.get("path") or int(o.get("line") or 0) != int(g.get("from_line") or 0):
                    # order mismatch fallback: locate by path/line/note
                    cands = [x for x in gens if x.get("path") == o.get("file") and int(x.get("from_line") or 0) == int(o.get("line") or 0)]
                    if not cands:
                        mismatches += 1
                        continue
                    g = cands[0]
                hit = bool(g.get("hit_new_gt"))
                reason_code = o.get("reasonCode") or "none"
                severity = o.get("severity") or "unknown"
                pairs += 1
                total["total"] += 1; total["hit"] += hit
                reason[reason_code]["total"] += 1; reason[reason_code]["hit"] += hit
                sev[severity]["total"] += 1; sev[severity]["hit"] += hit
                rc["total"] += 1; rc["hit"] += hit
                if hit:
                    for x in g.get("matched_gt_indices") or []:
                        cov_union.add((idx, iid, int(x)))
                    if len(out["examples"]) < 8:
                        out["examples"].append({
                            "round": idx, "iid": iid, "reasonCode": reason_code,
                            "file": o.get("file"), "line": o.get("line"),
                            "title": str(o.get("summary") or "")[:120],
                        })
        out["rounds"][str(idx)] = dict(rc)
    # add matched_generated_notes summary from metrics (authoritative precision numerator)
    out["total"] = dict(total)
    out["pairs"] = pairs
    out["mismatches"] = mismatches
    out["unique_gt_covered"] = len(cov_union)
    for k, c in sorted(reason.items(), key=lambda kv: -kv[1]["total"]):
        out["by_reason"][k] = {"total": c["total"], "hit": c["hit"],
                               "precision": round(c["hit"] / max(1, c["total"]) * 100, 1)}
    for k, c in sorted(sev.items()):
        out["by_severity"][k] = {"total": c["total"], "hit": c["hit"],
                                 "precision": round(c["hit"] / max(1, c["total"]) * 100, 1)}
    # retained baseline precision from official unfiltered metrics
    out["retained_precision"] = {}
    for r in (1, 2, 3):
        m = json.load(open(BENCH / f"results/2026-12-30-aacr-v21-official-flash-3rounds/metrics-round-{r}-unfiltered-deepseek-v4-pro.json", encoding="utf-8"))
        gen = sum(len(e.get("generated_comments") or []) for e in m["eval_res"])
        hit = sum(sum(1 for g in e.get("generated_comments") or [] if g.get("hit_new_gt")) for e in m["eval_res"])
        out["retained_precision"][str(r)] = {"generated": gen, "hit": hit, "precision": round(hit / max(1, gen) * 100, 1)}
    (HERE / "20261231-rq11-refuted-judge-analysis.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    L = ["# RQ-11 阶段六驳回候选判官补标（full139 三轮）\n\n",
         "数据：full139 官方 flash 三轮 audit 中 `verification.verdicts[pass=false]` 的候选，按原 VerificationPack 提取为 AACR result 目录后用 deepseek-v4-pro 单轮 judge；映射按提取顺序与 metrics generated_comments 对齐。\n\n",
         "| 轮次 | 驳回候选 | 命中 GT | 精确率 |\n|---|---:|---:|---:|\n"]
    for r in ("1", "2", "3"):
        x = out["rounds"][r]
        L.append(f"| r{r} | {x['total']} | {x['hit']} | {x['hit']/max(1,x['total'])*100:.1f}% |\n")
    t = out["total"]
    L.append(f"| **合计** | **{t['total']}** | **{t['hit']}** | **{t['hit']/max(1,t['total'])*100:.1f}%** |\n\n")
    L.append(f"- 提取/映射对齐失败 {out['mismatches']} 条；匹配 GT 指数覆盖 {out['unique_gt_covered']} 个（三轮去重）。\n\n")
    L.append("## 按 reasonCode\n\n| reasonCode | 总数 | 命中 | 精确率 |\n|---|---:|---:|---:|\n")
    for k, v in out["by_reason"].items():
        L.append(f"| {k} | {v['total']} | {v['hit']} | {v['precision']}% |\n")
    L.append("\n## 按 severity\n\n| severity | 总数 | 命中 | 精确率 |\n|---|---:|---:|---:|\n")
    for k, v in out["by_severity"].items():
        L.append(f"| {k} | {v['total']} | {v['hit']} | {v['precision']}% |\n")
    L.append("\n## 对照：保留候选精确率（官方 unfiltered judge）\n\n| 轮次 | findings | 命中 | 精确率 |\n|---|---:|---:|---:|\n")
    for r in ("1", "2", "3"):
        v = out["retained_precision"][r]
        L.append(f"| r{r} | {v['generated']} | {v['hit']} | {v['precision']}% |\n")
    L.append("\n## 结论\n\n")
    L.append(f"- 阶段六驳回候选补标精确率 {t['hit']}/{t['total']} = {t['hit']/max(1,t['total'])*100:.1f}%，与保留候选的官方 unfiltered 精确率约 31.3–32.1% 基本一致：在该口径下驳回没有区分度，硬丢会损失约三分之一的真实命中候选。\n")
    L.append("- 按 reasonCode 分层：`out_of_hunk` 命中率最低（8/36=22.2%）可作为硬丢的主要保留项，但仍有 8 条命中；`impossible_failure_path` 最高（22/51=43.1%），`wrong_claim` 32.7%、`evidence_insufficient` 28.6%、`not_introduced` 26.1%，均不应无条件硬丢，建议降权保留/shadow 或二次复核。\n")
    L.append("- 按 severity：驳回候选里 P1 命中率 13/27=48.1%、P2 46/146=31.5%、P3 25/95=26.3%（P0 仅 2 条）；高严重级驳回候选的命中率并不低，不能按 severity 直接放行丢弃。\n")
    L.append("- 限制：这是生成候选后的 judge 补标，不是端到端重跑的真实 P/R/B；judge 单轮有噪声，reasonCode 由阶段六模型给出。\n")
    (HERE / "20261231-rq11-refuted-judge-analysis.md").write_text("".join(L), encoding="utf-8")
    print("wrote", HERE / "20261231-rq11-refuted-judge-analysis.md")
    print("total", dict(total), "pairs", pairs, "mismatch", mismatches)
    print("by_reason", out["by_reason"])

if __name__ == "__main__":
    main()
