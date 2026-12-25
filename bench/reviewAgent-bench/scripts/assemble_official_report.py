"""Assemble the RM-04 report from official CRB evaluations.

Reads official/results/<model>/evaluations.json (produced by official step3)
and reuses the official analysis.score_profiles functions for all scoring.
Bucket views filter evaluations by PR file count and call the same official
score_tools again.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

BENCH = paths.WORK
STAGE = BENCH / "official"
OFFLINE = paths.CRB_ROOT
sys.path.insert(0, str(OFFLINE))
from analysis.score_profiles import PROFILE_CATEGORIES, _load_golden_categories, score_tools  # noqa: E402

MODELS = ["deepseek-v4-pro", "hy4-flash", "MiniMax-M3.1-Flash"]
PROFILES = ("strict", "core", "all")
BUCKETS = ("1", "2-10", "11-20", "21+", "ALL")
TOOL = "review-pi"
TEST_DIRS = {"test", "tests", "__tests__", "spec", "specs"}
TEST_PATTERNS = [
    re.compile(r"[^/]*Tests?\.(?:java|kt|kts|scala|cs|groovy)$"),
    re.compile(r"[^/]*\.(?:test|spec)\.(?:[cm]?[jt]sx?)$", re.I),
    re.compile(r"test_.*\.py$"),
    re.compile(r".*_test\.py$"),
    re.compile(r".*_test\.go$"),
    re.compile(r".*_(?:spec|test)\.rb$"),
]


def is_test_path(path: str) -> bool:
    segs = [s for s in (path or "").replace("\\", "/").split("/") if s]
    if not segs:
        return False
    if any(s.lower() in TEST_DIRS for s in segs[:-1]):
        return True
    return any(p.search(segs[-1]) for p in TEST_PATTERNS)


def bucket_of(files: int) -> str:
    if files <= 1:
        return "1"
    if files <= 10:
        return "2-10"
    if files <= 20:
        return "11-20"
    return "21+"


def load_results(results_dir: Path) -> dict[str, dict]:
    out = {}
    for path in glob.glob(str(results_dir / "*.json")):
        payload = json.load(open(path, encoding="utf-8"))
        out[payload["instance_id"]] = payload
    return out


def tool_metrics(evaluations: dict, cats: dict[str, str], profile: str) -> dict | None:
    res = score_tools(evaluations, cats, profile, 2.0)
    return res.get(TOOL)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage-dir", default=str(STAGE))
    ap.add_argument("--results-dir", default=str(BENCH / "results"))
    ap.add_argument("--models", nargs="*", default=MODELS)
    ap.add_argument("--label", default="现行方案 balanced + 跳过测试")
    ap.add_argument("--config-note", default="`reviewPriority.mr=balanced` + `testFiles.skip=true`")
    ap.add_argument("--gen-model", default="deepseek-v4-flash")
    ap.add_argument("--out", default=str(BENCH / "crb-official-report.md"))
    args = ap.parse_args()
    stage = Path(args.stage_dir)
    results_dir = Path(args.results_dir)
    models_list = args.models
    golden_cats = _load_golden_categories(stage / "results")
    results = load_results(results_dir)
    url_files = {row.get("url"): row.get("files") or 0 for row in results.values()}
    url_bucket = {u: bucket_of(f) for u, f in url_files.items() if u}

    models: dict[str, dict] = {}
    missing = []
    for model in models_list:
        path = stage / "results" / model.strip().replace("/", "_") / "evaluations.json"
        if not path.exists():
            missing.append(str(path))
            continue
        evaluations = json.load(open(path, encoding="utf-8"))
        overall = {prof: tool_metrics(evaluations, golden_cats, prof) for prof in PROFILES}
        buckets = {}
        for b in BUCKETS:
            if b == "ALL":
                subset = evaluations
            else:
                subset = {
                    url: ev for url, ev in evaluations.items() if url_bucket.get(url) == b
                }
            buckets[b] = {prof: tool_metrics(subset, golden_cats, prof) for prof in PROFILES}
        errors = sum(
            (ev.get("errors_count") or 0)
            for pr in evaluations.values()
            for ev in pr.values()
        )
        models[model] = {"overall": overall, "buckets": buckets, "errors": errors, "reviews": len(evaluations)}
    if missing:
        print("missing evaluations:")
        for m in missing:
            print(" ", m)
        raise SystemExit(1)

    status: dict[str, int] = {}
    skipped = 0
    test_file_findings = 0
    for row in results.values():
        status[row.get("status", "failed")] = status.get(row.get("status", "failed"), 0) + 1
        if row.get("skip"):
            skipped += 1
        for f in row.get("findings") or []:
            if is_test_path(str(f.get("file") or "")):
                test_file_findings += 1

    costs = {}
    total = {"prs": 0, "findings": 0, "tokens": 0, "seconds": 0}
    for row in results.values():
        b = bucket_of(row.get("files") or 0)
        c = costs.setdefault(b, {"prs": 0, "findings": 0, "tokens": 0, "seconds": 0})
        c["prs"] += 1
        c["findings"] += len(row.get("findings") or [])
        c["tokens"] += sum((row.get("token_usage") or {}).values())
        c["seconds"] += row.get("duration_seconds") or 0
    for c in costs.values():
        for k in total:
            total[k] += c[k]

    lines = []
    add = lines.append
    add(f"# CRB offline 50 PR · {args.label} · 官方 judge 管线（RM-04）")
    add("")
    add(f"> 生成：`config init` 缺省 + {args.config_note} +")
    add("> `mrSkip=null` + `boundary.maxFiles/maxDiffLines=null` + `split.maxShards=40`；")
    add(f"> 模型 `{args.gen_model}`，rep1。")
    add(">")
    add("> 判分：**官方 offline 代码原样**（step2 抽取 → step2_5 去重 → step3 匹配 →")
    add("> `analysis/score_profiles.py`），每个判官各跑一遍；判官模型换成")
    add("> " + " / ".join(models_list) + "。")
    add("")
    errors_line = ", ".join(f"{m}={models[m]['errors']}" for m in models_list)
    add(f"- 生成状态：ok={status.get('ok',0)} failed={status.get('failed',0)} timeout={status.get('timeout',0)}；skip={skipped}")
    add(f"- 测试路径 findings = {test_file_findings}")
    add(f"- 官方 step3 错误数：{errors_line}")
    add("")
    add("## 1. 总体成绩（官方 profile，β=2）")
    add("")
    add("| judge | profile | P | R | F1 | F2 | TP / FP / FN |")
    add("|---|---|---|---|---|---|---|")
    for model in models_list:
        for prof in PROFILES:
            m = models[model]["overall"][prof]
            add(f"| {model} | {prof} | {100*m['precision']:.1f} | {100*m['recall']:.1f} | {100*m['f1']:.1f} | {100*m['fbeta']:.1f} | {m['tp']} / {m['fp']} / {m['fn']} |")
    add("")
    add("## 2. 按文件数桶（官方 all profile，β=2）")
    add("")
    add("| bucket | judge | P | R | F1 | F2 | TP / FP / FN |")
    add("|---|---|---|---|---|---|---|")
    for b in BUCKETS:
        for model in models_list:
            m = models[model]["buckets"][b]["all"]
            add(f"| {b} | {model} | {100*m['precision']:.1f} | {100*m['recall']:.1f} | {100*m['f1']:.1f} | {100*m['fbeta']:.1f} | {m['tp']} / {m['fp']} / {m['fn']} |")
    add("")
    add("## 3. 成本")
    add("")
    add("| bucket | PRs | findings | token | 均时(s) |")
    add("|---|---|---|---|---|")
    for b in ("1", "2-10", "11-20", "21+"):
        c = costs.get(b, {"prs": 0, "findings": 0, "tokens": 0, "seconds": 0})
        add(f"| {b} | {c['prs']} | {c['findings']} | {c['tokens']:,} | {c['seconds']/max(c['prs'],1):.0f} |")
    add(f"| ALL | {total['prs']} | {total['findings']} | {total['tokens']:,} | {total['seconds']/max(total['prs'],1):.0f} |")
    add("")
    add("## 4. 口径说明")
    add("")
    add("- 官方 TP 按命中的 golden 计；FP = 未命中任何 golden 的候选；")
    add("- profile 为官方 matched-excluded 口径（命中被排除类别的候选不奖不罚）；")
    add("- 判官模型与官方榜单（Claude Opus 4.5 / Sonnet 4.5 / GPT-5.2）不同，分数不可与榜单直接横比；")
    add("- step2 会用判官模型把 review-pi finding 重新抽取为候选，措辞可能与原文不同。")
    add("")

    report = "\n".join(lines) + "\n"
    out = Path(args.out)
    out.write_text(report, encoding="utf-8")
    json.dump(
        {"judges": models_list, "models": models, "cost": {"buckets": costs, "total": total},
         "sanity": {"status": status, "skipped": skipped, "test_file_findings": test_file_findings}},
        open(out.parent / (out.stem + "-summary.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2,
    )
    print(report)
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
