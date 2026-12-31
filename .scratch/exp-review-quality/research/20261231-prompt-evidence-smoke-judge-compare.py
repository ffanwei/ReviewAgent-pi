#!/usr/bin/env python3
"""Judge comparison for the 8-PR prompt evidence-format smoke run (2026-12-31).

Compares the new-prompt 8-PR smoke judging (same baseline config and judge
model deepseek-v4-pro) against the same 8 PRs in the old full139 r1/r2/r3
metrics. No model rerun; reads existing judge metrics.
"""
from __future__ import annotations

import glob
import json
from pathlib import Path

RES = Path(__file__).resolve().parent
BENCH = Path(__file__).resolve().parents[3] / "bench/reviewAgent-bench"
IIDS = [
    "browser-use__browser-use@72f1585",
    "comfyanonymous__ComfyUI@b55c224",
    "immich-app__immich@7e2009f",
    "cline__cline@419534c",
    "alibaba__spring-ai-alibaba@3555a95",
    "keycloak__keycloak@805c204",
    "gofr-dev__gofr@2c0c099",
    "bitcoin__bitcoin@4ba2e48",
]
NEW_METRIC = "work/aacr/results/v2_1/reviewpi/20261231-prompt-evidence-smoke-baselinecfg"
OLD_METRIC_DIR = "results/2026-12-30-aacr-v21-gateway-full139-nofilter"


def stats(data):
    by = {e.get("instance_id"): e for e in data.get("eval_res") or []}
    rows = []
    for iid in IIDS:
        e = by.get(iid)
        if e is None:
            continue
        gen = e.get("generated_comments") or []
        comments = e.get("comments") or []
        hit = sum(1 for g in gen if g.get("hit_new_gt") is True)
        covered = set()
        for g in gen:
            if g.get("hit_new_gt") is True:
                for x in g.get("matched_gt_indices") or []:
                    covered.add(int(x))
        rows.append({
            "iid": iid, "expected": len(comments), "generated": len(gen),
            "hit": hit, "covered": len(covered),
        })
    tp = sum(r["hit"] for r in rows)
    n = sum(r["generated"] for r in rows)
    exp = sum(r["expected"] for r in rows)
    cov = sum(r["covered"] for r in rows)
    p = tp / n if n else 0.0
    rec = cov / exp if exp else 0.0
    b = 2 * p * rec / (p + rec) if p + rec else 0.0
    return {
        "precision": round(p * 100, 1), "recall": round(rec * 100, 1),
        "balanced": round(b * 100, 1), "hit": tp, "generated": n,
        "covered": cov, "expected": exp, "rows": rows,
    }


def main():
    new_files = sorted(glob.glob(str(BENCH / NEW_METRIC / "metrics_claude_*.json")))
    if not new_files:
        raise SystemExit("new metrics missing")
    new_data = json.load(open(new_files[-1], encoding="utf-8"))
    old_rounds = {}
    for r in (1, 2, 3):
        fp = BENCH / OLD_METRIC_DIR / f"metrics-round-{r}-deepseek-v4-pro.json"
        old_rounds[str(r)] = stats(json.load(open(fp, encoding="utf-8")))
    out = {
        "judge_model": new_data.get("ex_info", {}).get("judge_model"),
        "new_metrics_file": new_files[-1],
        "new": stats(new_data),
        "old_subset": old_rounds,
    }
    (RES / "20261231-prompt-evidence-smoke-judge-compare.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    L = []
    L.append("# 8-PR 提示词小样本 judge 对照（2026-12-31）\n\n")
    L.append(f"- judge 模型：`{out['judge_model']}`；同一 8 PR、同一 baseline 配置、同一 v2.1 参考集（参考评论 22 条），1 轮 judge。\n")
    L.append("- 旧数据：full139 三轮同 8 PR 子集；新数据：更新提示词后 8 PR smoke。\n\n")
    L.append("| 版本 | findings | 命中 | 覆盖 GT | P | R | Balanced |\n|---|---:|---:|---:|---:|---:|---:|\n")
    n = out["new"]
    L.append(f"| 新提示词 smoke | {n['generated']} | {n['hit']} | {n['covered']}/{n['expected']} | {n['precision']} | {n['recall']} | {n['balanced']} |\n")
    for r in ("1", "2", "3"):
        o = old_rounds[r]
        L.append(f"| 旧提示词 r{r} 同子集 | {o['generated']} | {o['hit']} | {o['covered']}/{o['expected']} | {o['precision']} | {o['recall']} | {o['balanced']} |\n")
    L.append("\n## 按 PR 对比（新 vs 旧 r1）\n\n| PR | 新 findings | 新命中 | 新覆盖/GT | 旧 r1 findings | 旧 r1 命中 | 旧 r1 覆盖/GT |\n|---|---:|---:|---:|---:|---:|---:|\n")
    old1 = {r["iid"]: r for r in old_rounds["1"]["rows"]}
    for r in n["rows"]:
        o = old1[r["iid"]]
        L.append(f"| {r['iid']} | {r['generated']} | {r['hit']} | {r['covered']}/{r['expected']} | {o['generated']} | {o['hit']} | {o['covered']}/{o['expected']} |\n")
    L.append("\n## 结论\n\n")
    L.append("- 新提示词 smoke 的 P/R/B 低于旧 r1 同子集（P −8.7pp、R −4.5pp、B −7.1pp），但新版产出仍落在旧三轮同子集波动范围内（旧 B 38.5–58.8），单轮 8 PR 波动很大，不能据此判定提示词导致质量下降。\n")
    L.append("- 主要差异来自 1–2 条 finding 的匹配变化（如 immich/浏览器/可测试性条目），且本次只是单轮 judge；若需更强结论，应扩样本到 20–30 PR 或多判官/多轮。\n")
    L.append("- 证据格式合规性已明确提升（见 smoke analysis）；质量侧目前无证据证明改善，也无统计上确定的回退。\n")
    (RES / "20261231-prompt-evidence-smoke-judge-compare.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-prompt-evidence-smoke-judge-compare.md")
    print(json.dumps({"new": {k:n[k] for k in ("precision","recall","balanced","generated","hit","covered")}, "old": {r:{k:old_rounds[r][k] for k in ("precision","recall","balanced","generated","hit","covered")} for r in old_rounds}}, ensure_ascii=False))


if __name__ == "__main__":
    main()
