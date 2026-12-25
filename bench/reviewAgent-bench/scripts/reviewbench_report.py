"""Summarize ReviewBench run + judge output into an archived report.

Reads `work/reviewbench/runs/<arm>/{run-summary.json,scoring/results.json,scoring/results.details.json}`
and writes `results/YYYY-MM-DD-reviewbench-<arm>/{summary.json,report.md}`.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

RB_WORK = paths.REVIEWBENCH_WORK


def f1(p, r):
    if p is None or r is None:
        return None
    return 0.0 if (p + r) == 0 else 2 * p * r / (p + r)


def fmt(v):
    return "—" if v is None else f"{v * 100:.1f}%"


def metrics_line(label: str, m: dict) -> str:
    gp, gr = m.get("grounded_precision"), m.get("grounded_recall")
    ap, ar = m.get("augmented_precision"), m.get("augmented_recall")
    return (
        f"| {label} | {fmt(gp)} | {fmt(gr)} | {fmt(f1(gp, gr))} | "
        f"{fmt(ap)} | {fmt(ar)} | {fmt(f1(ap, ar))} | "
        f"{m.get('candidate_count', 0)} / {m.get('golden_tp_count', 0)} | "
        f"{m.get('matched_tp_count', 0)}/{m.get('matched_count', 0)} | "
        f"{m.get('unmatched_tp_count', 0)}/{m.get('unmatched_count', 0)} |"
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="Archive a ReviewBench report")
    ap.add_argument("--arm", required=True)
    ap.add_argument("--date", default=dt.date.today().isoformat())
    ap.add_argument("--out-dir", default=None)
    args = ap.parse_args()

    arm_dir = RB_WORK / "runs" / args.arm
    scoring = arm_dir / "scoring" / "results.json"
    details_path = arm_dir / "scoring" / "results.details.json"
    run_summary_path = arm_dir / "run-summary.json"
    if not scoring.exists():
        raise SystemExit(f"missing judge results: {scoring}")
    results = json.loads(scoring.read_text(encoding="utf-8"))
    details = json.loads(details_path.read_text(encoding="utf-8")) if details_path.exists() else []
    run_summary = json.loads(run_summary_path.read_text(encoding="utf-8")) if run_summary_path.exists() else {}

    out_dir = Path(args.out_dir).resolve() if args.out_dir else (paths.ROOT / "results" / f"{args.date}-reviewbench-{args.arm}")
    out_dir.mkdir(parents=True, exist_ok=True)

    macro = results.get("macro") or {}
    micro = results.get("micro") or {}
    eval_config = results.get("eval_config") or {}
    summary = {
        "benchmark": "ReviewBench",
        "arm": args.arm,
        "review_pi_root": run_summary.get("review_pi_root"),
        "review_pi_cli": run_summary.get("review_pi_cli"),
        "config": run_summary.get("config"),
        "run": {k: run_summary.get(k) for k in ("items", "ok", "failed", "timeout")},
        "judge": eval_config,
        "pr_count": results.get("pr_count"),
        "macro": macro,
        "micro": micro,
        "candidate_usage": results.get("candidate_usage"),
        "corpus_stats": results.get("corpus_stats"),
        "per_pr": results.get("per_pr"),
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [
        f"# ReviewBench · {args.arm}",
        "",
        f"- 日期：{args.date}",
        f"- review-pi：`{run_summary.get('review_pi_root', '?')}`",
        f"- config：`{run_summary.get('config', '?')}`",
        f"- 运行：{run_summary.get('items', '?')} 个 PR，ok {run_summary.get('ok', '?')} / failed {run_summary.get('failed', '?')} / timeout {run_summary.get('timeout', '?')}",
        f"- judge：matcher `{eval_config.get('matcher_model', '?')}` / classifier `{eval_config.get('classifier_model', '?')}`",
        f"- golden hash：`{str(eval_config.get('golden_hash', ''))[:16]}` · PR set hash：`{str(eval_config.get('evaluated_prs_hash', ''))[:16]}`",
        "- 口径：ReviewBench 官方 judge（语义匹配 + 未匹配项分类）；本地 judge 模型不等于官方榜单 Claude Sonnet 5，分数仅作内部口径。",
        "",
        "## 指标",
        "",
        "| 口径 | Grounded P | Grounded R | Grounded F1 | Augmented P | Augmented R | Augmented F1 | candidates / golden TPs | matched TP / matched | unmatched TP / unmatched |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
        metrics_line("Macro", macro.get("overall") or {}),
        metrics_line("Micro", micro.get("overall") or {}),
    ]
    for title, key in (("按严重级（Macro）", "by_severity"), ("按类别（Macro）", "by_category")):
        block = macro.get(key) or {}
        if block:
            lines += ["", f"## {title}", "", "| 分层 | Grounded P | Grounded R | Grounded F1 | Augmented P | Augmented R | Augmented F1 | candidates / golden TPs | matched TP / matched | unmatched TP / unmatched |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
            for name, m in sorted(block.items()):
                lines.append(metrics_line(name, m))
    lines += ["", "## 逐 PR", "", "| PR | candidates | golden TPs | grounded P | grounded R | augmented P | augmented R |", "|---|---:|---:|---:|---:|---:|---:|"]
    for pr in results.get("per_pr") or []:
        m = (pr.get("metrics") or {}).get("overall") or {}
        lines.append(
            f"| {pr.get('pr_key')} | {m.get('candidate_count', 0)} | {m.get('golden_tp_count', 0)} | "
            f"{fmt(m.get('grounded_precision'))} | {fmt(m.get('grounded_recall'))} | "
            f"{fmt(m.get('augmented_precision'))} | {fmt(m.get('augmented_recall'))} |"
        )
    (out_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out_dir / 'report.md'} and {out_dir / 'summary.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
