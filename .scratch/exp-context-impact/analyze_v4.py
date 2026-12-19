"""V4a/V4b vs E：池化、配对、深/浅分片拆解、成本。

关键：深/混装片在 V4a/V4b 中与 E 完全同配置（六阶段 + 全工具），
它们的差是单次生成噪声的对照；浅片才是处理效应。
"""
from __future__ import annotations

import glob
import json
import os
import re
import subprocess
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
R = f"{EVAL}/results/iterF91-108/reviewpi"
DATASET = f"{EVAL}/data/iterF91-108-large11-20.jsonl"
E = f"{R}/20261202-c14-e-large11-20"
ARMS = {
    "V4a": f"{R}/20261202-c14-v4a-large11-20",
    "V4b": f"{R}/20261202-c14-v4b-large11-20",
}
THRESHOLD = 20


def git(repo: str, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "core.longpaths=true", *args],
        cwd=repo, capture_output=True, text=True, encoding="utf-8", errors="replace",
    ).stdout


def instances() -> list[dict]:
    return [json.loads(l) for l in open(DATASET, encoding="utf-8") if l.strip()]


def depths(inst: dict) -> dict[str, int]:
    repo = f"{EVAL}/repo/{inst['repo'].replace('/', '__')}"
    base = git(repo, "merge-base", inst["base_commit"], inst["head_commit"]).strip()
    diff = git(repo, "diff", "--no-color", "--unified=3", base, inst["head_commit"])
    out: dict[str, int] = {}
    for block in re.split(r"(?=^diff --git )", diff, flags=re.M):
        if not block.startswith("diff --git "):
            continue
        m = re.search(r" b/(.+)$", block.split("\n", 1)[0])
        path = m.group(1) if m else ""
        n = sum(
            1
            for line in block.split("\n")
            if (line.startswith("+") and not line.startswith("+++"))
            or (line.startswith("-") and not line.startswith("---"))
        )
        out[path] = out.get(path, 0) + n
    return out


def labels(arm: str, case: str, dep: dict[str, int]) -> dict[str, str]:
    root = f"{arm}/.reviewpi/tasks/{case}/audit"
    ap = [p for p in glob.glob(root + "/*.json") if "/shards/" not in p.replace(os.sep, "/")]
    if not ap:
        return {}
    agg = json.load(open(ap[0], encoding="utf-8"))
    out: dict[str, str] = {}
    for s in agg.get("shards") or []:
        paths = s.get("filePaths") or []
        label = "shallow" if paths and all(dep.get(p, 0) <= THRESHOLD for p in paths) else "deep"
        for p in paths:
            out[p] = label
    return out


def rounds(arm: str, want: set[str]) -> list[dict]:
    by: dict[int, dict] = defaultdict(dict)
    for p in glob.glob(arm + "/metrics_claude_*round_*.json"):
        rn = int(re.search(r"_round_(\d+)\.json$", p).group(1))
        for row in json.load(open(p, encoding="utf-8")).get("eval_res") or []:
            if row.get("instance_id") in want:
                by[rn][row["instance_id"]] = row
    return [by[k] for k in sorted(by) if by[k]]


def met(row: dict) -> tuple[int, int, int, int]:
    cs = [c for c in (row.get("comments") or []) if c.get("note")]
    gs = row.get("generated_comments") or []
    return (
        sum(1 for g in gs if g.get("hit_new_gt") is True),
        len(gs),
        sum(1 for c in cs if c.get("file_semantic_match") is True),
        len(cs),
    )


def per(rs: list[dict], want: set[str]) -> dict[str, tuple[float, float, float]]:
    out = {}
    for i in want:
        vs = [met(r[i]) for r in rs if i in r]
        if not vs:
            continue
        g = sum(v[1] for v in vs)
        h = sum(v[0] for v in vs)
        e = sum(v[3] for v in vs)
        c = sum(v[2] for v in vs)
        P = h / g if g else 0
        Rr = c / e if e else 0
        out[i] = (P, Rr, 2 * P * Rr / (P + Rr) if P + Rr else 0)
    return out


def pooled(rs: list[dict], want: set[str]) -> dict[str, float]:
    a = [0, 0, 0, 0]
    for r in rs:
        for i in want:
            if i in r:
                v = met(r[i])
                for k in range(4):
                    a[k] += v[k]
    n = len(rs) or 1
    P = a[0] / a[1] if a[1] else 0
    Rr = a[2] / a[3] if a[3] else 0
    return {"P": P, "R": Rr, "B": 2 * P * Rr / (P + Rr) if P + Rr else 0, "gen": a[1] / n, "cov": a[2] / n}


def cost(arm: str, want: set[str]) -> dict[str, float]:
    tok = tools = dur = 0.0
    n = 0
    for i in want:
        ap = [
            p for p in glob.glob(f"{arm}/.reviewpi/tasks/{i}/audit/*.json")
            if "/shards/" not in p.replace(os.sep, "/")
        ]
        if not ap:
            continue
        a = json.load(open(ap[0], encoding="utf-8"))
        tok += sum((a.get("usage") or {}).values())
        tools += a.get("toolCalls") or 0
        n += 1
        p = f"{arm}/{i}.json"
        if os.path.exists(p):
            dur += json.load(open(p, encoding="utf-8")).get("duration_seconds") or 0
    return {"tok": tok / n if n else 0, "tools": tools / n if n else 0, "dur": dur / n if n else 0}


def main() -> None:
    insts = instances()
    want = {i["instance_id"] for i in insts}
    deps = {i["instance_id"]: depths(i) for i in insts}
    # 用 E 的 shards 建 path→label；V4 与 E 片组成一致
    lab = {i["instance_id"]: labels(E, i["instance_id"], deps[i["instance_id"]]) for i in insts}

    data = {"E": rounds(E, want)}
    for name, arm in ARMS.items():
        data[name] = rounds(arm, want)

    print(f"# V4a/V4b vs E（11–20，{len(want)} 实例）\n")
    print("| 臂 | P | R | B | gen | covered | tok/实例 | tools/实例 | 时长/实例 |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for name, rs in data.items():
        if not rs:
            continue
        o = pooled(rs, want)
        c = cost(E if name == "E" else ARMS[name], want)
        print(
            f"| {name} | {100*o['P']:.1f}% | {100*o['R']:.1f}% | {100*o['B']:.1f}% | {o['gen']:.1f} | "
            f"{o['cov']:.1f} | {c['tok']/1000:.0f}k | {c['tools']:.0f} | {c['dur']:.0f} |"
        )

    base = per(data["E"], want)
    print("\n## 配对差（逐实例，pp）\n")
    print("| 臂 | ΔP | ΔR | ΔB | 胜/负/平 |")
    print("|---|---:|---:|---:|---:|")
    for name, rs in data.items():
        if name == "E":
            continue
        cur = per(rs, want)
        common = [i for i in cur if i in base]
        dp = sum(cur[i][0] - base[i][0] for i in common) / len(common)
        dr = sum(cur[i][1] - base[i][1] for i in common) / len(common)
        db = sum(cur[i][2] - base[i][2] for i in common) / len(common)
        w = sum(1 for i in common if cur[i][2] - base[i][2] > 0.005)
        l = sum(1 for i in common if cur[i][2] - base[i][2] < -0.005)
        print(f"| {name} vs E | {100*dp:+.1f} | {100*dr:+.1f} | {100*db:+.1f} | {w}/{l}/{len(common)-w-l} |")

    print("\n## 深/浅分片（深片 = 与 E 同配置的噪声对照）\n")
    print("| 臂 | 片类 | gen | hit | P | covered | expected | R |")
    print("|---|---|---:|---:|---:|---:|---:|---:|")
    for name, rs in data.items():
        if not rs:
            continue
        st = defaultdict(lambda: [0, 0, 0, 0])
        for r in rs:
            for i, row in r.items():
                m = lab[i]
                for g in row.get("generated_comments") or []:
                    k = m.get(g.get("path"), "?")
                    st[k][0] += 1
                    st[k][1] += 1 if g.get("hit_new_gt") is True else 0
                for cm in row.get("comments") or []:
                    if not cm.get("note"):
                        continue
                    k = m.get(cm.get("path"), "?")
                    st[k][3] += 1
                    st[k][2] += 1 if cm.get("file_semantic_match") is True else 0
        for k in ("deep", "shallow"):
            v = st.get(k, [0, 0, 0, 0])
            P = 100 * v[1] / v[0] if v[0] else 0
            Rr = 100 * v[2] / v[3] if v[3] else 0
            print(f"| {name} | {k} | {v[0]} | {v[1]} | {P:.1f}% | {v[2]} | {v[3]} | {Rr:.1f}% |")


if __name__ == "__main__":
    main()
