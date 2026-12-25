"""Recover file/line anchors for CRB golden comments from GitHub PR review comments.

The shipped golden_comments JSON has only comment/severity/category. Human PR
review comments carry path/line/diff_hunk, so we fetch them (one request per
PR) after the GitHub rate-limit window resets, match each golden comment to
its most similar human comment, and classify the anchor:

  - test file? (same rules as review-pi test-file.ts)
  - anchor line inside a changed line of a hunk / on a context line / outside
    all hunk ranges

Writes gt-anchor-analysis.json + gt-anchor-summary.md.
"""
from __future__ import annotations

import difflib
import glob
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

SRC_BENCH = str(paths.DATA_ROOT)
OUT = str(paths.WORK / "gt-anchors")
GOLDEN = str(paths.CRB_ROOT / "golden_comments")
API = "https://api.github.com"
UA = "crb-gt-anchor"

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


def api(url: str) -> tuple[dict | list, dict]:
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": UA})
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.load(r), dict(r.headers)


def wait_for_reset() -> None:
    d, _ = api(f"{API}/rate_limit")
    reset = d["resources"]["core"]["reset"]
    remaining = d["resources"]["core"]["remaining"]
    wait = max(0, reset - int(time.time()) + 10)
    if remaining < 55:
        print(f"rate remaining={remaining}, waiting {wait}s for reset", flush=True)
        time.sleep(wait)
    else:
        print(f"rate remaining={remaining}, no wait", flush=True)


def task_id(item: dict) -> str:
    raw = f"crb_{item['owner']}_{item['repo']}_{item['id']}"
    return re.sub(r"[^A-Za-z0-9_.-]", "_", raw)


def normalize(text: str) -> str:
    text = re.sub(r"<[^>]+>", " ", text or "")
    text = re.sub(r"\[!\[.*?\]\(.*?\)\]\(.*?\)", " ", text)
    text = re.sub(r"[\s`*_#>|\-]+", " ", text.lower())
    return text.strip()


def extract_snippets(text: str) -> set[str]:
    return {s.strip().lower() for s in re.findall(r"`([^`]{3,120})`", text or "")}


def parse_diff(path: str) -> dict:
    text = open(path, encoding="utf-8", errors="ignore").read()
    files: dict[str, dict] = {}
    cur = None
    new_line = old_line = 0
    for line in text.splitlines():
        m = re.match(r"^diff --git a/(.*?) b/(.*)$", line)
        if m:
            cur = m.group(2)
            files[cur] = {"added_new": set(), "context_new": set(), "deleted_old": set(), "context_old": set()}
            continue
        m = re.match(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@", line)
        if m:
            old_line = int(m.group(1))
            new_line = int(m.group(2))
            continue
        if cur is None:
            continue
        if line.startswith("+++ ") or line.startswith("--- ") or line.startswith("diff "):
            continue
        if line.startswith("+"):
            files[cur]["added_new"].add(new_line)
            new_line += 1
        elif line.startswith("-"):
            files[cur]["deleted_old"].add(old_line)
            old_line += 1
        elif line.startswith(" "):
            files[cur]["context_new"].add(new_line)
            files[cur]["context_old"].add(old_line)
            new_line += 1
            old_line += 1
    return files


def anchor_status(files: dict, path: str, line: int | None, side: str | None) -> str:
    if not path or line is None:
        return "no-line"
    entry = files.get(path)
    if entry is None:
        # path may be a new path; try suffix match
        for p, v in files.items():
            if p.endswith("/" + path) or path.endswith("/" + p):
                entry = v
                break
    if entry is None:
        return "file-not-in-diff"
    new_side = (side or "RIGHT").upper() == "RIGHT"
    changed = entry["added_new"] if new_side else entry["deleted_old"]
    context = entry["context_new"] if new_side else entry["context_old"]
    if line in changed:
        return "changed-line"
    if line in context:
        return "context-line-in-hunk"
    return "outside-hunk"


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    stats = json.load(open(f"{SRC_BENCH}/stats.json", encoding="utf-8"))
    items = list(stats)
    print(f"instances={len(items)} (pr+commit)", flush=True)

    wait_for_reset()

    comments_by_tid = {}
    errors = []
    for i, item in enumerate(items, 1):
        tid = task_id(item)
        cache = os.path.join(OUT, "comments", tid + ".json")
        if os.path.exists(cache):
            comments_by_tid[tid] = json.load(open(cache, encoding="utf-8"))
            continue
        if item.get("kind") == "commit":
            url = f"{API}/repos/{item['owner']}/{item['repo']}/commits/{item['id']}/comments?per_page=100"
        else:
            url = f"{API}/repos/{item['owner']}/{item['repo']}/pulls/{item['id']}/comments?per_page=100"
        try:
            data, headers = api(url)
            comments_by_tid[tid] = data
            os.makedirs(os.path.join(OUT, "comments"), exist_ok=True)
            json.dump(data, open(cache, "w", encoding="utf-8"), ensure_ascii=False)
            print(f"[{i}/{len(items)}] {tid}: {len(data)} comments (remaining {headers.get('X-RateLimit-Remaining')})", flush=True)
        except Exception as e:
            errors.append((tid, f"{type(e).__name__}: {e}"))
            print(f"[{i}/{len(items)}] {tid}: FAILED {e}", flush=True)
        time.sleep(1)

    golden = {}
    for p in glob.glob(os.path.join(GOLDEN, "*.json")):
        for e in json.load(open(p, encoding="utf-8")):
            golden[e.get("original_url") or e.get("url")] = e

    url2path = {x["url"]: x["path"] for x in stats}
    diff_cache = {}
    rows = []
    for url, entry in golden.items():
        tid = task_id(next(x for x in items if x["url"] == url))
        human = comments_by_tid.get(tid, [])
        diff_path = os.path.join(SRC_BENCH, url2path.get(url, ""))
        if diff_path not in diff_cache:
            diff_cache[diff_path] = parse_diff(diff_path) if os.path.exists(diff_path) else {}
        files = diff_cache[diff_path]
        g_norm = normalize(entry.get("pr_title", "") + " ")
        for gc in entry.get("comments", []):
            text = gc.get("comment", "")
            nt = normalize(text)
            best = (0.0, None)
            for hc in human:
                ratio = difflib.SequenceMatcher(None, nt, normalize(hc.get("body", ""))).ratio()
                if ratio > best[0]:
                    best = (ratio, hc)
            ratio, hc = best
            anchor = None
            if hc and ratio >= 0.50:
                line = hc.get("line") if hc.get("line") is not None else hc.get("original_line")
                anchor = {
                    "path": hc.get("path"),
                    "line": line,
                    "side": hc.get("side"),
                    "ratio": round(ratio, 3),
                    "status": anchor_status(files, hc.get("path"), line, hc.get("side")),
                    "test": is_test_path(hc.get("path") or ""),
                }
            rows.append({
                "url": url,
                "category": gc.get("category"),
                "severity": gc.get("severity"),
                "comment": text[:240],
                "match_ratio": round(ratio, 3),
                "anchor": anchor,
            })

    matched = [r for r in rows if r["anchor"]]
    test_anchors = [r for r in matched if r["anchor"]["test"]]
    status_counts = {}
    for r in matched:
        status_counts[r["anchor"]["status"]] = status_counts.get(r["anchor"]["status"], 0) + 1
    unmatched = [r for r in rows if not r["anchor"]]

    summary = {
        "golden_total": len(rows),
        "matched_ge_0.50": len(matched),
        "matched_test_file": len(test_anchors),
        "anchor_status": status_counts,
        "fetch_errors": errors,
        "rows": rows,
    }
    json.dump(summary, open(os.path.join(OUT, "gt-anchor-analysis.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    lines = []
    add = lines.append
    add("# CRB GT location analysis (recovered from GitHub review comments)")
    add("")
    add("> 官方 golden_comments 只有 comment/severity/category，无 file/line。")
    add("> 这里抓每个 PR 的 GitHub line-level review comments，按文本相似度（≥0.50）")
    add("> 匹配回 golden，再用 PR diff 判锚点位置。匹配是启发式，非官方元数据。")
    add("")
    add(f"- golden 总数：{len(rows)}")
    add(f"- 匹配到人评锚点（ratio ≥ 0.50）：{len(matched)}")
    add(f"- 锚点在测试文件：{len(test_anchors)}")
    add(f"- 锚点状态：{json.dumps(status_counts, ensure_ascii=False)}")
    add(f"- 抓取失败：{len(errors)}")
    add("")
    add("## 测试文件锚点")
    add("")
    add("| category | severity | path | line | ratio | 评论 |")
    add("|---|---|---|---|---|---|")
    for r in test_anchors:
        a = r["anchor"]
        add(f"| {r['category']} | {r['severity']} | {a['path']} | {a['line']} | {a['ratio']} | {r['comment'][:100].replace('|','/')} |")
    add("")
    add("## 锚点状态分布")
    add("")
    add("| status | count |")
    add("|---|---|")
    for k, v in sorted(status_counts.items(), key=lambda x: -x[1]):
        add(f"| {k} | {v} |")
    add("")
    add("## 未匹配 / 无法定位")
    add("")
    add(f"{len(unmatched)} 条；其中 category 分布：")
    from collections import Counter
    add("")
    add("| category | count |")
    add("|---|---|")
    for k, v in Counter(r["category"] for r in unmatched).most_common():
        add(f"| {k} | {v} |")
    add("")

    open(os.path.join(OUT, "gt-anchor-summary.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(f"matched={len(matched)} test={len(test_anchors)} status={status_counts} errors={len(errors)}")
    print(f"wrote {OUT}/gt-anchor-summary.md")


if __name__ == "__main__":
    main()
