#!/usr/bin/env python3
"""RM-02 汇总：读四臂各 rep 的三判官 metrics，输出单判官 + 2/3 多数口径。

metrics 结构（已核对）：
- `comments` = 期望 GT 意见（每实例长度 = 该实例 GT 数），`file_semantic_match`
  表示该 GT 是否被生成意见命中；
- `generated_comments` = 本次生成的意见，`hit_new_gt` 表示是否命中一条新 GT。

多数口径（与预注册「三判官 2/3 多数」对齐）：
- 按 instance_id + 下标对齐三判官（生成输入相同，下标即同一条 GT / 生成意见）；
- covered GT = ≥2/3 判官 `file_semantic_match=true` 的 GT 条数；
- matched_generated = ≥2/3 判官 `hit_new_gt=true` 的生成意见条数；
- P = matched_generated / generated，R = covered / expected，B = 2PR/(P+R)。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
from pathlib import Path

MODELS = ["deepseek-v4-pro", "MiniMax-M3.1-Flash", "qwen3.8-flash"]
ARMS = ["precision", "balanced", "recall", "combo", "precision-skip"]


def latest_metrics(judge_dir: str) -> dict | None:
    fs = glob.glob(os.path.join(judge_dir, "metrics_*.json"))
    if not fs:
        return None
    return json.load(open(max(fs, key=os.path.getmtime), encoding="utf-8"))


def harmonic(p: float, r: float) -> float:
    return 0.0 if p + r == 0 else 2 * p * r / (p + r)


def majority_metrics(metrics_by_model: dict[str, dict]) -> dict | None:
    """三判官 note 级 2/3 多数；实例/意见对不齐时跳过该实例。"""
    available = {m: x for m, x in metrics_by_model.items() if x}
    if len(available) < 3:
        return None
    by_inst: dict[str, dict[str, dict]] = {}
    for model, data in available.items():
        for r in data.get("eval_res", []):
            by_inst.setdefault(r["instance_id"], {})[model] = r

    expected = max((x.get("summary", {}).get("expected_notes", 0) for x in available.values()), default=0)
    generated = matched_generated = covered = 0
    skipped: list[str] = []

    for inst, per_model in by_inst.items():
        if len(per_model) != 3:
            skipped.append(inst)
            continue
        rows = [per_model[m] for m in MODELS]
        comments = [r.get("comments", []) for r in rows]
        gens = [r.get("generated_comments", []) for r in rows]
        if len({len(c) for c in comments}) != 1 or len({len(g) for g in gens}) != 1:
            skipped.append(inst)
            continue
        covered += sum(
            1
            for i in range(len(comments[0]))
            if sum(bool(c[i].get("file_semantic_match")) for c in comments) >= 2
        )
        generated += len(gens[0])
        matched_generated += sum(
            1
            for i in range(len(gens[0]))
            if sum(bool(g[i].get("hit_new_gt")) for g in gens) >= 2
        )

    p = matched_generated / generated if generated else 0.0
    r = covered / expected if expected else 0.0
    return {
        "expected_notes": expected,
        "generated_notes": generated,
        "matched_generated_notes": matched_generated,
        "covered_gt": covered,
        "precision": p,
        "recall": r,
        "balanced": harmonic(p, r),
        "skipped_instances": skipped,
    }


def cost_tokens(arm_dir: str) -> int:
    total = 0
    for f in glob.glob(os.path.join(arm_dir, "*.json")):
        try:
            d = json.load(open(f, encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            continue
        if not isinstance(d, dict) or "instance_id" not in d:
            continue
        u = d.get("token_usage") or {}
        if isinstance(u, dict):
            total += sum(v for v in u.values() if isinstance(v, (int, float)))
    return total


def collect(root: Path, dir_name: str) -> dict | None:
    arm_dir = root / dir_name
    if not arm_dir.is_dir():
        return None
    per_model = {}
    for model in MODELS:
        m = latest_metrics(str(arm_dir / f"judge-{model}"))
        if m:
            per_model[model] = m
    if not per_model:
        return None
    judges = {}
    for model, m in per_model.items():
        s = m.get("summary", {})
        judges[model] = {
            "precision": s.get("file_semantic_match_rate"),
            "recall": s.get("file_semantic_recall_rate"),
            "balanced": s.get("balanced_score"),
            "generated_notes": s.get("generated_notes"),
            "matched_generated_notes": s.get("matched_generated_notes"),
            "covered_gt": s.get("matched_file_semantic_notes"),
        }
    return {
        "dir": dir_name,
        "judges": judges,
        "majority": majority_metrics(per_model),
        "cost_tokens": cost_tokens(str(arm_dir)),
    }


def mean(xs: list[float]) -> float | None:
    return sum(xs) / len(xs) if xs else None


def fmt(v: float | None, pct: bool = True) -> str:
    if v is None:
        return "—"
    return f"{v * 100:.1f}" if pct else f"{v:.2f}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="results/iterF91-108/reviewpi")
    ap.add_argument("--out-dir", default=str(Path(__file__).resolve().parent))
    args = ap.parse_args()
    root = Path(args.root)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    sets: dict[str, list[tuple[str, str]]] = {"main": [], "small": [], "21plus": []}
    for rep in (1, 2, 3):
        for arm in ARMS:
            sets["main"].append((f"rep{rep}", f"20261214-rm02-{arm}-rep{rep}"))
    for arm in ARMS:
        sets["small"].append(("rep1", f"20261214-rm02-small-{arm}"))
        sets["21plus"].append(("rep1", f"20261215-rm02-21plus-{arm}-rep1"))

    data: dict[str, dict[str, dict]] = {"main": {}, "small": {}, "21plus": {}}
    for group, items in sets.items():
        for label, dir_name in items:
            if "-small-" in dir_name:
                arm = dir_name.split("-small-", 1)[1]
            elif "-21plus-" in dir_name:
                arm = dir_name.split("-21plus-", 1)[1].rsplit("-rep", 1)[0]
            else:
                arm = dir_name[len("20261214-rm02-"):].rsplit("-rep", 1)[0]
            rec = collect(root, dir_name)
            if rec:
                data[group].setdefault(arm, {})[label] = rec

    lines = ["# RM-02 汇总（自动生成）", ""]
    lines.append("多数口径：instance + comment 下标对齐，≥2/3 判官 file_semantic_match 记为命中；"
                 "P/R/B 与单判官 summary 定义对齐。")
    lines.append("")

    for group, title in (
        ("main", "主集 39（3 reps）"),
        ("small", "小集 69（1 rep，exploratory）"),
        ("21plus", "21+ 文件（1 rep，exploratory）"),
    ):
        lines += [f"## {title}", ""]
        lines += ["| 臂 | rep | 判官 | P | R | B | 生成意见 | covered | 成本(M token) |",
                  "|---|---|---|---:|---:|---:|---:|---:|---:|"]
        for arm in ARMS:
            for label in [x for x in ("rep1", "rep2", "rep3") if x in data[group].get(arm, {})]:
                rec = data[group][arm][label]
                for model in MODELS:
                    j = rec["judges"].get(model)
                    if j:
                        lines.append(
                            f"| {arm} | {label} | {model} | {fmt(j['precision'])} | {fmt(j['recall'])} | "
                            f"{fmt(j['balanced'])} | {j['generated_notes'] or '—'} | {j['covered_gt'] or '—'} | — |"
                        )
                maj = rec["majority"]
                if maj:
                    lines.append(
                        f"| **{arm}** | **{label}** | **2/3 多数** | **{fmt(maj['precision'])}** | "
                        f"**{fmt(maj['recall'])}** | **{fmt(maj['balanced'])}** | "
                        f"{maj['generated_notes']} | {maj['covered_gt']} | {rec['cost_tokens'] / 1e6:.1f} |"
                    )
        lines.append("")

        # 跨 rep 均值 + 相对 precision 的 delta
        lines += [f"### {title} · 均值与 Δ（多数口径）", ""]
        lines += ["| 臂 | reps | P | R | B | ΔP | ΔR | ΔB | 成本(M token/rep) |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
        base = data[group].get("precision", {})
        base_vals = [base[k]["majority"] for k in base if base[k].get("majority")]
        bp = mean([m["precision"] for m in base_vals])
        br = mean([m["recall"] for m in base_vals])
        bb = mean([m["balanced"] for m in base_vals])
        for arm in ARMS:
            recs = data[group].get(arm, {})
            majs = [recs[k]["majority"] for k in recs if recs[k].get("majority")]
            if not majs:
                continue
            p = mean([m["precision"] for m in majs])
            r = mean([m["recall"] for m in majs])
            b = mean([m["balanced"] for m in majs])
            cost = mean([recs[k]["cost_tokens"] for k in recs])
            dp = None if bp is None or p is None else p - bp
            dr = None if br is None or r is None else r - br
            db = None if bb is None or b is None else b - bb
            lines.append(
                f"| {arm} | {len(majs)} | {fmt(p)} | {fmt(r)} | {fmt(b)} | "
                f"{fmt(dp)} | {fmt(dr)} | {fmt(db)} | {fmt(cost / 1e6 if cost else None, pct=False)} |"
            )
        lines.append("")

    (out_dir / "rm02-summary.json").write_text(
        json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (out_dir / "rm02-summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out_dir / 'rm02-summary.md'}")


if __name__ == "__main__":
    main()
