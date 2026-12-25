"""Side-by-side comparison of the two CRB arms (balanced+skip vs precision+noskip)."""
from __future__ import annotations

import argparse
import json
import statistics as st
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

BENCH = paths.WORK
A = BENCH / "crb-official-report-summary.json"
B = BENCH / "arms/precision-noskip/crb-precision-noskip-report-summary.json"
OUT = BENCH / "arms/precision-noskip/crb-two-arm-comparison.md"

PROFILES = ("strict", "core", "all")
BUCKETS = ("1", "2-10", "11-20", "21+", "ALL")


def d(prev: float, cur: float) -> str:
    return f"{(cur - prev) * 100:+.1f}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--a", default=str(A), help="A-arm *-summary.json")
    ap.add_argument("--b", default=str(B), help="B-arm *-summary.json")
    ap.add_argument("--out", default=str(OUT), help="output .md path")
    args = ap.parse_args()
    a_path, b_path, out = Path(args.a), Path(args.b), Path(args.out)
    a = json.load(open(a_path, encoding="utf-8"))
    b = json.load(open(b_path, encoding="utf-8"))
    models = a["judges"]
    lines = []
    add = lines.append
    add("# CRB 两臂对比：balanced+跳测试 vs precision+不跳测试")
    add("")
    add("> A = `reviewPriority.mr=balanced` + `testFiles.skip=true`")
    add("> B = `reviewPriority.mr=precision` + `testFiles.skip=false`")
    add("> 其余参数完全一致（mrSkip/boundary 放宽、maxShards=40、init 缺省、deepseek-v4-flash、rep1）。")
    add("> 官方代码判分，三判官各自报分、不平均。**两变量同时变化，差值不能单独归因。**")
    add("")
    add("## 1. 总体成绩（A → B，括号内为 Δ，pp）")
    add("")
    add("| judge | profile | P | R | F1 | F2 |")
    add("|---|---|---|---|---|---|")
    for m in models:
        for prof in PROFILES:
            x = a["models"][m]["overall"][prof]
            y = b["models"][m]["overall"][prof]
            add(
                f"| {m} | {prof} | {100*x['precision']:.1f} → {100*y['precision']:.1f} ({d(x['precision'], y['precision'])}) | "
                f"{100*x['recall']:.1f} → {100*y['recall']:.1f} ({d(x['recall'], y['recall'])}) | "
                f"{100*x['f1']:.1f} → {100*y['f1']:.1f} ({d(x['f1'], y['f1'])}) | "
                f"{100*x['fbeta']:.1f} → {100*y['fbeta']:.1f} ({d(x['fbeta'], y['fbeta'])}) |"
            )
    add("")
    add("## 2. 三判官中位数（仅参考）")
    add("")
    add("| profile | A P/R/F1/F2 | B P/R/F1/F2 | ΔF1 | ΔF2 |")
    add("|---|---|---|---|---|")
    for prof in PROFILES:
        def med(arm):
            vals = [arm["models"][m]["overall"][prof] for m in models]
            return {k: st.median(v[k] for v in vals) for k in ("precision", "recall", "f1", "fbeta")}
        x, y = med(a), med(b)
        add(
            f"| {prof} | {100*x['precision']:.1f}/{100*x['recall']:.1f}/{100*x['f1']:.1f}/{100*x['fbeta']:.1f} | "
            f"{100*y['precision']:.1f}/{100*y['recall']:.1f}/{100*y['f1']:.1f}/{100*y['fbeta']:.1f} | "
            f"{d(x['f1'], y['f1'])} | {d(x['fbeta'], y['fbeta'])} |"
        )
    add("")
    add("## 3. 按文件数桶（all profile，F1 / F2）")
    add("")
    add("| bucket | judge | A F1/F2 | B F1/F2 | ΔF1 | ΔF2 |")
    add("|---|---|---|---|---|---|")
    for bkt in BUCKETS:
        for m in models:
            x = a["models"][m]["buckets"][bkt]["all"]
            y = b["models"][m]["buckets"][bkt]["all"]
            add(
                f"| {bkt} | {m} | {100*x['f1']:.1f}/{100*x['fbeta']:.1f} | "
                f"{100*y['f1']:.1f}/{100*y['fbeta']:.1f} | {d(x['f1'], y['f1'])} | {d(x['fbeta'], y['fbeta'])} |"
            )
    add("")
    add("## 4. 成本")
    add("")
    add("| 臂 | PRs | findings | token | 均时(s) |")
    add("|---|---:|---:|---:|---:|")
    for label, arm in (("A balanced+skip", a), ("B precision+noskip", b)):
        t = arm["cost"]["total"]
        add(f"| {label} | {t['prs']} | {t['findings']} | {t['tokens']:,} | {t['seconds']/max(t['prs'],1):.0f} |")
    add("")
    add("## 5. 读法")
    add("")
    add("- B 相对 A：precision 上升、recall 下降；三判官 F1 的方向与幅度见上表。")
    add("- F2（更重召回）的方向与 F1 可能相反；以 F2 为目标时不要只看 F1。")
    add("- **归因限制**：priority 与 test-skip 同时改变；要拆单变量需另跑 `balanced+不跳测试` 和 `precision+跳测试` 两臂。")
    add("- 官方 step3 错误数与测试路径 findings 见各自报告。")
    add("")
    report = "\n".join(lines) + "\n"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(report, encoding="utf-8")
    json.dump({"A": a, "B": b}, open(out.with_suffix(".json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(report)
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
