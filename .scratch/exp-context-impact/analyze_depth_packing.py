"""V1 离线分箱模拟：现行 G 装箱 vs 深浅分箱（11–20 的 21 实例）。

只做结构性指标，不调用模型：
- 每实例的路径深度（added+removed）、GT 锚点；
- 现行 G 的片组成（直接读 audit 的 shards[] + phaseLog profile）；
- 混装片、按平均深度误判的片、GT 落在误判片的数量；
- 深浅分箱后的片数、GT 分布、强边切断率（近似 import 边）；
- 200 文件外推片数。
"""
from __future__ import annotations

import glob
import json
import math
import os
import re
import subprocess
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
DATASET = f"{EVAL}/data/iterF91-108-large11-20.jsonl"
G = f"{EVAL}/results/iterF91-108/reviewpi/20261202-c14-g-large11-20"
THRESHOLD = 20
SHALLOW_CAP = 10
DEEP_CAP = 4
MAX_CHARS = 60_000


def git(repo: str, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "core.longpaths=true", *args],
        cwd=repo, capture_output=True, text=True, encoding="utf-8", errors="replace",
    ).stdout


def parse_diff(diff: str) -> dict[str, dict]:
    """path -> {added, removed, chars, blocks}"""
    files: dict[str, dict] = {}
    current: dict | None = None
    for line in diff.split("\n"):
        if line.startswith("diff --git "):
            m = re.search(r" b/(.+)$", line)
            path = m.group(1) if m else ""
            current = files.setdefault(path, {"added": 0, "removed": 0, "chars": 0, "blocks": []})
            current["blocks"].append(line)
            continue
        if current is None:
            continue
        current["blocks"].append(line)
        current["chars"] += len(line) + 1
        if line.startswith("+") and not line.startswith("+++"):
            current["added"] += 1
        elif line.startswith("-") and not line.startswith("---"):
            current["removed"] += 1
    for f in files.values():
        f["text"] = "\n".join(f.pop("blocks"))
    return files


def changed(diff: str) -> dict[str, dict]:
    # git diff 输出可能把同一路径拆成多个块（rename/复制）；按路径合并。
    out: dict[str, dict] = {}
    for block in re.split(r"(?=^diff --git )", diff, flags=re.M):
        if not block.startswith("diff --git "):
            continue
        m = re.search(r" b/(.+)$", block.split("\n", 1)[0])
        path = m.group(1) if m else ""
        if path not in out:
            out[path] = {"added": 0, "removed": 0, "chars": 0, "text": ""}
        f = out[path]
        f["chars"] += len(block) + 1
        f["text"] += block
        for line in block.split("\n"):
            if line.startswith("+") and not line.startswith("+++"):
                f["added"] += 1
            elif line.startswith("-") and not line.startswith("---"):
                f["removed"] += 1
    return out


def depth(f: dict) -> int:
    return f["added"] + f["removed"]


def pack(
    files: list[str], depths: dict[str, int], chars: dict[str, int], cap: int, max_chars: int
) -> list[list[str]]:
    shards, cur, used = [], [], 0
    for p in files:
        add = chars.get(p, 0) + 1
        if cur and (len(cur) >= cap or used + add > max_chars):
            shards.append(cur)
            cur, used = [], 0
        cur.append(p)
        used += add
    if cur:
        shards.append(cur)
    return shards


def g_shards(case: str) -> list[dict]:
    ap = glob.glob(f"{G}/.reviewpi/tasks/{case}/audit/*.json")
    ap = [p for p in ap if "/shards/" not in p.replace(os.sep, "/")]
    if not ap:
        return []
    agg = json.load(open(ap[0], encoding="utf-8"))
    out = []
    for s in agg.get("shards") or []:
        cand = glob.glob(f"{G}/.reviewpi/tasks/{case}/audit/shards/**/{s['runId']}.json", recursive=True)
        if not cand:
            continue
        sa = json.load(open(cand[0], encoding="utf-8"))
        log = {x["phase"]: x["requestCount"] for x in (sa.get("phaseLog") or [])}
        out.append({
            "index": s["index"],
            "paths": list(s.get("filePaths") or []),
            "chars": s.get("chars", 0),
            "profile": "full" if (log.get("Change Understanding") or 0) > 0 else "lite",
        })
    return out


def imports(path: str, text: str, changed_paths: set[str]) -> set[str]:
    """近似强边：import/include/require/from 行里出现另一个变更文件的路径或 basename。"""
    edges: set[str] = set()
    lines = [l for l in text.split("\n") if re.search(r"\b(import|require|include|from|use)\b", l)]
    for other in changed_paths:
        if other == path:
            continue
        base = os.path.splitext(os.path.basename(other))[0]
        stem = os.path.splitext(other)[0]
        for line in lines:
            if other in line or stem in line or re.search(rf"\b{re.escape(base)}\b", line):
                edges.add(other)
                break
    return edges


def main() -> None:
    rows = []
    totals = defaultdict(int)
    for line in open(DATASET, encoding="utf-8"):
        if not line.strip():
            continue
        inst = json.loads(line)
        case = inst["instance_id"]
        repo = f"{EVAL}/repo/{inst['repo'].replace('/', '__')}"
        base = git(repo, "merge-base", inst["base_commit"], inst["head_commit"]).strip()
        if not base:
            continue
        diff = git(repo, "diff", "--no-color", "--unified=3", base, inst["head_commit"])
        files = changed(diff)
        if not files:
            continue
        depths = {p: depth(f) for p, f in files.items()}
        chars = {p: f["chars"] for p, f in files.items()}
        shallow = [p for p in files if depths[p] <= THRESHOLD]
        deep = [p for p in files if depths[p] > THRESHOLD]
        order = list(files.keys())

        # GT 锚点按路径计数
        gt = defaultdict(int)
        for c in inst.get("reference_comments") or []:
            p = str(c.get("path") or "").replace("\\", "/")
            if p:
                gt[p] += 1

        gs = g_shards(case)
        mixed = misrouted = gt_mis = 0
        for s in gs:
            cls = {("shallow" if depths.get(p, 0) <= THRESHOLD else "deep") for p in s["paths"]}
            if len(cls) > 1:
                mixed += 1
                totals["mixed"] += 1
            avg = sum(depths.get(p, 0) for p in s["paths"]) / max(1, len(s["paths"]))
            routed = "full" if avg > THRESHOLD else "lite"
            has_deep = any(depths.get(p, 0) > THRESHOLD for p in s["paths"])
            if (routed == "lite" and has_deep) or (routed == "full" and not has_deep):
                misrouted += 1
                totals["misrouted"] += 1
                gt_mis += sum(gt.get(p, 0) for p in s["paths"])
                totals["gt_mis"] += sum(gt.get(p, 0) for p in s["paths"])

        # 现行：实际 G 片
        cur_shards = [set(s["paths"]) for s in gs]
        # 深浅分箱：类内保持 diff 顺序
        dp = pack([p for p in order if p in shallow], depths, chars, SHALLOW_CAP, MAX_CHARS) + pack(
            [p for p in order if p in deep], depths, chars, DEEP_CAP, MAX_CHARS
        )
        dp_shards = [set(s) for s in dp]

        # 强边（近似 import）
        cset = set(files)
        edges: set[tuple[str, str]] = set()
        for p, f in files.items():
            for q in imports(p, f["text"], cset):
                edges.add(tuple(sorted((p, q))))
        # 去掉高被引枢纽（度 > 5）
        deg = defaultdict(int)
        for a, b in edges:
            deg[a] += 1
            deg[b] += 1
        edges = {(a, b) for a, b in edges if deg[a] <= 5 and deg[b] <= 5}
        cur_cut = sum(1 for a, b in edges if not any(a in s and b in s for s in cur_shards))
        dp_cut = sum(1 for a, b in edges if not any(a in s and b in s for s in dp_shards))

        rows.append({
            "case": case, "files": len(files), "shallow": len(shallow), "deep": len(deep),
            "gt": sum(gt.values()), "gt_mis": gt_mis,
            "g_shards": len(gs), "mixed": mixed, "misrouted": misrouted,
            "dp_shards": len(dp), "edges": len(edges), "cur_cut": cur_cut, "dp_cut": dp_cut,
        })
        totals["files"] += len(files); totals["shallow"] += len(shallow); totals["deep"] += len(deep)
        totals["gt"] += sum(gt.values()); totals["g_shards"] += len(gs)
        totals["dp_shards"] += len(dp); totals["edges"] += len(edges)
        totals["cur_cut"] += cur_cut; totals["dp_cut"] += dp_cut

    print("# V1 离线分箱模拟（11–20，21 实例）\n")
    print("| 实例 | 文件 | 浅/深 | GT | 现行片 | 混装 | 误判 | 分箱片 | 强边 | 现行切断 | 分箱切断 |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for r in rows:
        print(f"| {r['case']} | {r['files']} | {r['shallow']}/{r['deep']} | {r['gt']} | "
              f"{r['g_shards']} | {r['mixed']} | {r['misrouted']} | {r['dp_shards']} | {r['edges']} | "
              f"{r['cur_cut']} | {r['dp_cut']} |")
    print("\n## 汇总\n")
    print(f"- 文件：{totals['files']}（浅 {totals['shallow']} / 深 {totals['deep']}）")
    print(f"- 现行 G 片：{totals['g_shards']}；混装片 {totals['mixed']}；按平均深度误判 {totals['misrouted']}；误判片覆盖 GT {totals['gt_mis']}/{totals['gt']}")
    print(f"- 分箱片：{totals['dp_shards']}（现行 {totals['g_shards']}）")
    print(f"- 强边（近似 import，已去度>5 枢纽）：{totals['edges']}；现行切断 {totals['cur_cut']}；分箱切断 {totals['dp_cut']}")
    if totals["edges"]:
        print(f"- 切断率：现行 {100*totals['cur_cut']/totals['edges']:.1f}% / 分箱 {100*totals['dp_cut']/totals['edges']:.1f}%")

    # 200 文件外推：用观察到的浅比例与平均字符
    ratio = totals["shallow"] / max(1, totals["files"])
    for n in (200,):
        sh = round(n * ratio)
        dp_sh = math.ceil(sh / SHALLOW_CAP) + math.ceil((n - sh) / DEEP_CAP)
        print(f"- 200 文件外推（浅比例 {ratio:.0%}）：浅 {sh} + 深 {n-sh} → {dp_sh} 片（上限 24）")


if __name__ == "__main__":
    main()
