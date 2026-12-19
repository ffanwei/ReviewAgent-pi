# -*- coding: utf-8 -*-
"""43 大 MR 逐实例：变更行数 vs 效果（A′ / E / OCR 官方口径），与文件数、深度同台对比。
行数 = git numstat merge-base..head 的 added+deleted；深度 = 行/文件（浅 ≤20 / 深 >20）。"""
import glob
import io
import json
import os
import re
import statistics as st
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
R = f"{EVAL}/results/iterF91-108/reviewpi"
A_DIR = f"{R}/20261202-c14-a-large43"
E_DIRS = [f"{R}/20261202-c14-e-large11-20", f"{R}/20261202-c14-e-large6-10-21plus"]
O91 = f"{EVAL}/results/iterF91/ocr/ocr-full-rejudge-20261130"
O17F = glob.glob(f"{EVAL}/results/iterF91-ocr-missing17/ocr/*/metrics_ocr_*.json")
DS = f"{EVAL}/data/iterF91-108-large43.jsonl"


def instance_metrics(row):
    comments = [c for c in (row.get("comments") or []) if c.get("note")]
    generated = row.get("generated_comments") or []
    hits = sum(1 for g in generated if g.get("hit_new_gt") is True)
    covered = sum(1 for c in comments if c.get("file_semantic_match") is True)
    return {"hits": hits, "gen": len(generated), "cov": covered, "exp": len(comments)}


def arm_metrics(dirs, ids):
    by_round = {}
    for d in ([dirs] if isinstance(dirs, str) else dirs):
        for p in sorted(glob.glob(os.path.join(d, "metrics_claude_*_round_*.json"))):
            m = re.search(r"_round_(\d+)\.json$", p)
            if not m:
                continue
            rn = int(m.group(1))
            data = json.load(io.open(p, encoding="utf-8"))
            for row in data.get("eval_res") or []:
                if row.get("instance_id") in ids:
                    by_round.setdefault(rn, {})[row["instance_id"]] = instance_metrics(row)
    out = {}
    insts = set().union(*[set(v) for v in by_round.values()]) if by_round else set()
    for i in insts:
        ms = [by_round[r][i] for r in sorted(by_round) if i in by_round[r]]
        out[i] = {k: st.mean(m[k] for m in ms) for k in ("hits", "gen", "cov", "exp")}
    return out


def ocr_metrics(ids):
    by_round = {}
    for p in sorted(glob.glob(os.path.join(O91, "metrics_ocr_*_round_*.json"))):
        rn = int(re.search(r"_round_(\d+)\.json$", p).group(1))
        data = json.load(io.open(p, encoding="utf-8"))
        for row in data.get("eval_res") or []:
            if row.get("instance_id") in ids:
                by_round.setdefault(rn, {})[row["instance_id"]] = instance_metrics(row)
    for p in O17F:
        data = json.load(io.open(p, encoding="utf-8"))
        for row in data.get("eval_res") or []:
            if row.get("instance_id") in ids:
                by_round.setdefault(1, {})[row["instance_id"]] = instance_metrics(row)
    out = {}
    insts = set().union(*[set(v) for v in by_round.values()])
    for i in insts:
        ms = [by_round[r][i] for r in sorted(by_round) if i in by_round[r]]
        out[i] = {k: st.mean(m[k] for m in ms) for k in ("hits", "gen", "cov", "exp")}
    return out


def prb(m):
    P = m["hits"] / m["gen"] if m["gen"] else 0
    Rr = m["cov"] / m["exp"] if m["exp"] else 0
    return P, Rr, (2 * P * Rr / (P + Rr) if P + Rr else 0)


def spearman(xs, ys):
    pairs = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
    if len(pairs) < 5:
        return None
    rx = {v: r for r, v in enumerate(sorted(set(x for x, _ in pairs)))}
    ry = {v: r for r, v in enumerate(sorted(set(y for _, y in pairs)))}
    a = [rx[x] for x, _ in pairs]
    b = [ry[y] for _, y in pairs]
    ma, mb = st.mean(a), st.mean(b)
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    da = sum((x - ma) ** 2 for x in a)
    db = sum((y - mb) ** 2 for y in b)
    return num / (da * db) ** 0.5 if da and db else None


ids, base, head = [], {}, {}
for line in io.open(DS, encoding="utf-8"):
    d = json.loads(line)
    ids.append(d["instance_id"])
    base[d["instance_id"]] = d["base_commit"]
    head[d["instance_id"]] = d["head_commit"]

A = arm_metrics(A_DIR, set(ids))
E = arm_metrics(E_DIRS, set(ids))
O = ocr_metrics(set(ids))

# 行数 / 文件数（merge-base numstat）
lines, files = {}, {}
for i in ids:
    rp = os.path.join(EVAL, "repo", i.split("@")[0])
    if not os.path.isdir(rp):
        lines[i] = files[i] = None
        continue
    try:
        mb = subprocess.run(["git", "-C", rp, "merge-base", base[i], head[i]],
                            capture_output=True, text=True, timeout=30).stdout.strip()
        out = subprocess.run(["git", "-C", rp, "diff", "--numstat", mb, head[i]],
                             capture_output=True, text=True, timeout=60).stdout
    except Exception:
        lines[i] = files[i] = None
        continue
    L = F = 0
    for ln in out.splitlines():
        parts = ln.split("\t")
        if len(parts) < 3:
            continue
        if parts[0] == "-":
            continue
        L += int(parts[0]) + int(parts[1])
        F += 1
    lines[i], files[i] = L, F

valid = [i for i in ids if lines.get(i) is not None and i in A]
print(f"有效实例 {len(valid)}/43（A′ 指标 + 行数都齐）")
ls = sorted(lines[i] for i in valid)
n = len(ls)
print(f"变更行数分布：min {ls[0]} / Q1 {ls[n//4]} / 中位 {ls[n//2]} / Q3 {ls[3*n//4]} / max {ls[-1]}")


def bucket_lines(L):
    if L < 150:
        return "<150"
    if L < 400:
        return "150-400"
    if L < 900:
        return "400-900"
    return ">=900"


def bucket_files(F):
    return "6-10" if F <= 10 else ("11-20" if F <= 20 else "21+")


def fmt(x):
    return "   n/a" if x is None else f"{x:7.2f}"


print("\n== ① Spearman（逐实例，43） ==")
ba = [prb(A[i])[2] * 100 for i in valid]
ff = [files[i] for i in valid]
ll = [lines[i] for i in valid]
dd = [lines[i] / files[i] for i in valid]
print(f"{'特征':<10} {'vs A′ B':>9} {'vs E B':>9} {'vs OCR B':>9} {'vs ΔB(E−A′)':>12}")
evalid = [i for i in valid if i in E]
bE = [prb(E[i])[2] * 100 for i in evalid]
dE = [(prb(E[i])[2] - prb(A[i])[2]) * 100 for i in evalid]
ffE = [files[i] for i in evalid]
llE = [lines[i] for i in evalid]
ddE = [lines[i] / files[i] for i in evalid]
bO = [prb(O[i])[2] * 100 for i in valid if i in O]
idxO = [i for i in valid if i in O]
print(f"{'文件数':<10} {fmt(spearman(ff, ba))} {fmt(spearman(ffE, bE))} "
      f"{fmt(spearman([files[i] for i in idxO], bO))} {fmt(spearman(ffE, dE)):>12}")
print(f"{'总变更行':<10} {fmt(spearman(ll, ba))} {fmt(spearman(llE, bE))} "
      f"{fmt(spearman([lines[i] for i in idxO], bO))} {fmt(spearman(llE, dE)):>12}")
print(f"{'行/文件':<10} {fmt(spearman(dd, ba))} {fmt(spearman(ddE, bE))} "
      f"{fmt(spearman([lines[i]/files[i] for i in idxO], bO))} {fmt(spearman(ddE, dE)):>12}")


def agg(items, keyf, valf):
    out = {}
    for i in items:
        k = keyf(i)
        out.setdefault(k, []).append(valf(i))
    return {k: (st.mean(v), len(v)) for k, v in sorted(out.items())}


print("\n== ② 按变更行数桶：A′ / E / OCR 的 B ==（均值 | n）")
aL = agg(valid, lambda i: bucket_lines(lines[i]), lambda i: prb(A[i])[2] * 100)
eL = agg(evalid, lambda i: bucket_lines(lines[i]), lambda i: prb(E[i])[2] * 100)
oL = agg(idxO, lambda i: bucket_lines(lines[i]), lambda i: prb(O[i])[2] * 100)
print(f"{'行数桶':<10} {'A′ B':>12} {'E B':>12} {'OCR B':>12}")
for k in ["<150", "150-400", "400-900", ">=900"]:
    print(f"{k:<10} {aL.get(k, (0,0))[0]:>6.1f} |{aL.get(k,(0,0))[1]:>3} "
          f"{eL.get(k, (0,0))[0]:>6.1f} |{eL.get(k,(0,0))[1]:>3} "
          f"{oL.get(k, (0,0))[0]:>6.1f} |{oL.get(k,(0,0))[1]:>3}")

print("\n== ③ 同一批实例按文件数桶（交叉验证既有结论） ==")
aF = agg(valid, lambda i: bucket_files(files[i]), lambda i: prb(A[i])[2] * 100)
eF = agg(evalid, lambda i: bucket_files(files[i]), lambda i: prb(E[i])[2] * 100)
oF = agg(idxO, lambda i: bucket_files(files[i]), lambda i: prb(O[i])[2] * 100)
print(f"{'文件桶':<10} {'A′ B':>12} {'E B':>12} {'OCR B':>12}")
for k in ["6-10", "11-20", "21+"]:
    print(f"{k:<10} {aF.get(k, (0,0))[0]:>6.1f} |{aF.get(k,(0,0))[1]:>3} "
          f"{eF.get(k, (0,0))[0]:>6.1f} |{eF.get(k,(0,0))[1]:>3} "
          f"{oF.get(k, (0,0))[0]:>6.1f} |{oF.get(k,(0,0))[1]:>3}")

print("\n== ④ ΔB(E−A′) 按行数桶 / 浅深（E 的收益跟行数走还是跟文件数走） ==")
dl = agg(evalid, lambda i: bucket_lines(lines[i]), lambda i: (prb(E[i])[2] - prb(A[i])[2]) * 100)
df = agg(evalid, lambda i: bucket_files(files[i]), lambda i: (prb(E[i])[2] - prb(A[i])[2]) * 100)
dd2 = agg(evalid, lambda i: "浅(≤20行/文件)" if lines[i] / files[i] <= 20 else "深(>20行/文件)",
          lambda i: (prb(E[i])[2] - prb(A[i])[2]) * 100)
print("按行数桶: " + "  ".join(f"{k}: {v[0]:+.1f} (n={v[1]})" for k, v in dl.items()))
print("按文件桶: " + "  ".join(f"{k}: {v[0]:+.1f} (n={v[1]})" for k, v in df.items()))
print("按浅深:   " + "  ".join(f"{k}: {v[0]:+.1f} (n={v[1]})" for k, v in dd2.items()))
