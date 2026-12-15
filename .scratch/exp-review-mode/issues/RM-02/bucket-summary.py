#!/usr/bin/env python3
"""RM-02 文件数桶汇总：1-5 / 6-10 / 11-20 / 21-30 / 31+。

桶边界按整数、不重叠：1-5, 6-10, 11-20, 21-30, 31+。
主集 39 用 3 rep 均值；小集 69 与 21+ 4 实例各 1 rep。
"""
from __future__ import annotations

import glob
import json
import os
import statistics as st
from pathlib import Path

ROOT = Path("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi")
MODELS = ["deepseek-v4-pro", "MiniMax-M3.1-Flash", "qwen3.8-flash"]
ARMS = ["precision", "balanced", "recall", "combo", "precision-skip"]
BUCKETS = [("1-5", 1, 5), ("6-10", 6, 10), ("11-20", 11, 20), ("21-30", 21, 30), ("31+", 31, 10**9)]


def bucket_of(n: int) -> str:
    for name, lo, hi in BUCKETS:
        if lo <= n <= hi:
            return name
    return "?"


def diff_counts(diff_dir: Path) -> dict[str, int]:
    out = {}
    for f in glob.glob(str(diff_dir / "*.diff")):
        with open(f, encoding="utf-8", errors="ignore") as h:
            out[Path(f).stem] = sum(1 for line in h if line.startswith("diff --git "))
    return out


def latest_metrics(judge_dir: Path) -> dict | None:
    fs = glob.glob(str(judge_dir / "metrics_*.json"))
    return json.load(open(max(fs, key=os.path.getmtime), encoding="utf-8")) if fs else None


def majority(metrics: list[dict], keep: set[str]) -> dict | None:
    if len(metrics) < 3:
        return None
    by = [{r["instance_id"]: r for r in m.get("eval_res", [])} for m in metrics]
    expected = generated = matched = covered = present = 0
    for inst in sorted(keep):
        if any(inst not in b for b in by):
            continue
        rows = [b[inst] for b in by]
        comments = [r.get("comments", []) for r in rows]
        gens = [r.get("generated_comments", []) for r in rows]
        if len({len(x) for x in comments}) != 1 or len({len(x) for x in gens}) != 1:
            continue
        present += 1
        expected += len(comments[0])
        generated += len(gens[0])
        for i in range(len(comments[0])):
            if sum(bool(c[i].get("file_semantic_match")) for c in comments) >= 2:
                covered += 1
        for i in range(len(gens[0])):
            if sum(bool(g[i].get("hit_new_gt")) for g in gens) >= 2:
                matched += 1
    p = matched / generated if generated else 0.0
    r = covered / expected if expected else 0.0
    b = 0.0 if p + r == 0 else 2 * p * r / (p + r)
    return {"n": present, "gt": expected, "gen": generated, "covered": covered,
            "p": p, "r": r, "b": b}


def arm_tokens(arm_dir: Path, keep: set[str]) -> int:
    total = 0
    for f in glob.glob(str(arm_dir / "*.json")):
        try:
            x = json.load(open(f, encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            continue
        if x.get("instance_id") in keep:
            total += sum(v for v in (x.get("token_usage") or {}).values() if isinstance(v, (int, float)))
    return total


def main() -> None:
    # 实例 -> 文件数
    counts: dict[str, int] = {}
    counts.update(diff_counts(ROOT / "20261214-rm02-precision-rep1/.reviewpi/diff"))
    counts.update(diff_counts(ROOT / "20261214-rm02-small-precision/.reviewpi/diff"))
    counts.update(diff_counts(ROOT / "20261215-rm02-21plus-precision-rep1/.reviewpi/diff"))

    groups = {
        "1-5": {i for i, n in counts.items() if bucket_of(n) == "1-5"},
        "6-10": {i for i, n in counts.items() if bucket_of(n) == "6-10"},
        "11-20": {i for i, n in counts.items() if bucket_of(n) == "11-20"},
        "21-30": {i for i, n in counts.items() if bucket_of(n) == "21-30"},
        "31+": {i for i, n in counts.items() if bucket_of(n) == "31+"},
    }

    # 每个桶只取真正包含其样本的数据源，避免把空 rep 当 0 平均。
    def dirs_for(bucket: str, arm: str) -> list[str]:
        if bucket in ("6-10", "11-20"):
            return [f"20261214-rm02-{arm}-rep{r}" for r in (1, 2, 3)]
        if bucket == "1-5":
            return [f"20261214-rm02-small-{arm}"]
        return [f"20261215-rm02-21plus-{arm}-rep1"]

    lines = ["# RM-02 文件数桶汇总（自动生成）", "",
             "桶：1-5 / 6-10 / 11-20 / 21-30 / 31+（整数、不重叠）。",
             "主集 39 为 3 rep 均值；小集 69 与 21+ 4 实例为 1 rep。", ""]
    lines += ["| 桶 | n | GT | 臂 | rep | P | R | B | 意见 | covered | token/rep(M) |",
              "|---|---:|---:|---|---|---:|---:|---:|---:|---:|---:|"]
    for bname, _, _ in BUCKETS:
        keep = groups[bname]
        if not keep:
            continue
        for arm in ARMS:
            vals = []
            toks = []
            for d in dirs_for(bname, arm):
                dpath = ROOT / d
                if not dpath.is_dir():
                    continue
                ms = [latest_metrics(dpath / f"judge-{m}") for m in MODELS]
                if any(x is None for x in ms):
                    continue
                rec = majority(ms, keep)  # type: ignore[arg-type]
                if rec is None:
                    continue
                vals.append(rec)
                toks.append(arm_tokens(dpath, keep))
            if not vals:
                continue
            p = st.mean(v["p"] for v in vals) * 100
            r = st.mean(v["r"] for v in vals) * 100
            b = st.mean(v["b"] for v in vals) * 100
            gen = st.mean(v["gen"] for v in vals)
            cov = st.mean(v["covered"] for v in vals)
            tok = st.mean(toks) / 1e6 if toks else 0
            n = vals[0]["n"]
            gt = vals[0]["gt"]
            lines.append(f"| {bname} | {n} | {gt} | {arm} | {len(vals)} | {p:.1f} | {r:.1f} | {b:.1f} | "
                         f"{gen:.0f} | {cov:.0f} | {tok:.1f} |")
        lines.append("")

    out = Path(__file__).resolve().parent / "rm02-bucket-summary.md"
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
