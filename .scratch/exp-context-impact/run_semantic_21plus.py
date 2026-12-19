"""One-off experiment: OCR-style semantic grouping on the 4 internal 21+ MRs.

For each instance:
  1. parse the full diff into per-file blocks;
  2. ask the LLM to group changed files into semantic clusters (max 10/group),
     using OCR's grouping prompt shape (metadata only, no diff content);
  3. run each group as its own A-prime review on the real repository;
  4. merge the group findings into one benchmark result file.

This does not change product defaults; it is an experimental arm.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

EVAL = Path("D:/Project/bench/aacr-bench/evaluation")
sys.path.insert(0, str(EVAL))

from aacr_reviewpi_bridge import (  # noqa: E402
    DEFAULT_REVIEW_PI_BIN,
    ensure_repo,
    log,
    make_diff,
    map_findings,
    read_usage,
    run,
    write_result,
)
from repo_utils import clean_worktree  # noqa: E402
from schema import load_instances  # noqa: E402

ROOT = Path("D:/Project/ReviewAgent-pi")
DATASET = EVAL / "data/iterF91-108-three-21plus.jsonl"
REPO_DIR = EVAL / "repo"
OUT = EVAL / "results/iterF91-108/reviewpi/20261204-c14-s-semantic-21plus"
CONFIG = Path(os.path.expanduser("~/.PiAgent/benchmark-c14-base.json"))
NODE = "node"
TIMEOUT = 2700
GROUP_MAX = 10
GROUP_CONCURRENCY = 2

GROUP_SYSTEM = """You are a file grouping assistant for code review. Group changed files into semantically related clusters that should be reviewed together.

Files in the same group typically:
- Belong to the same module/feature
- Have producer/consumer relationships (e.g. interface and implementation)
- Are i18n/config variants of the same resource (e.g. message_en.properties and message_zh.properties)
- Share the same directory and work together on a single concern

Each file in the list is prefixed with a zero-based index in brackets, e.g. `[0] MODIFIED   path/to/file (+12/-3)`. Refer to files by that integer index, never by path.

Rules:
- Every file index must appear in exactly one group.
- A group may contain 1 file if it is unrelated to others.
- Maximum 10 files per group.
- The "files" field of each group is an array of the integer indices shown in brackets.
- Output ONLY a JSON array, no other text."""


def load_llm():
    cfg = json.load(open(CONFIG, encoding="utf-8"))
    reviewer = cfg.get("reviewer") or {}
    from openai import OpenAI
    return OpenAI(base_url=reviewer["baseUrl"], api_key=reviewer["apiKey"]), cfg["model"]["default"]


def diff_blocks(diff: str) -> list[dict]:
    starts = [m.start() for m in re.finditer(r"(?m)^diff --git ", diff)]
    blocks = []
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(diff)
        text = diff[start:end]
        m = re.search(r"(?m)^diff --git a/(.+?) b/(.+)$", text)
        path = m.group(2) if m else ""
        add = sum(1 for line in text.splitlines() if line.startswith("+") and not line.startswith("+++"))
        rem = sum(1 for line in text.splitlines() if line.startswith("-") and not line.startswith("---"))
        status = "MODIFIED"
        if "new file mode" in text:
            status = "ADDED"
        elif "deleted file mode" in text:
            status = "DELETED"
        blocks.append({"path": path, "text": text if text.endswith("\n") else text + "\n",
                       "add": add, "rem": rem, "status": status})
    return blocks


def parse_groups(text: str, n: int) -> list[list[int]] | None:
    m = re.search(r"\[.*\]", text, re.S)
    if not m:
        return None
    try:
        raw = json.loads(m.group(0))
    except Exception:
        return None
    if not isinstance(raw, list):
        return None
    groups = []
    seen = set()
    for g in raw:
        if not isinstance(g, dict):
            return None
        idx = g.get("files")
        if not isinstance(idx, list):
            return None
        clean = []
        for x in idx:
            if not isinstance(x, int) or x < 0 or x >= n or x in seen:
                return None
            seen.add(x)
            clean.append(x)
        if clean:
            groups.append(clean)
    if seen != set(range(n)):
        return None
    return groups


def fallback_groups(blocks: list[dict], max_files: int) -> list[list[int]]:
    groups, cur = [], []
    for i, b in enumerate(blocks):
        cur.append(i)
        if len(cur) >= max_files:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    return groups


def semantic_groups(blocks: list[dict], client, model: str) -> list[list[int]]:
    listing = "\n".join(
        f"[{i}] {b['status']:8} {b['path']} (+{b['add']}/-{b['rem']})" for i, b in enumerate(blocks)
    )
    try:
        resp = client.chat.completions.create(
            model=model,
            temperature=0,
            messages=[
                {"role": "system", "content": GROUP_SYSTEM},
                {"role": "user", "content": f"Group the following changed files:\n\n{listing}\n\nRespond with a JSON array, where \"files\" holds the integer indices."},
            ],
        )
        groups = parse_groups(resp.choices[0].message.content or "", len(blocks))
    except Exception as e:
        log(f"grouping failed: {type(e).__name__}: {e}")
        groups = None
    if not groups:
        log("grouping invalid; falling back to contiguous 10-file groups")
        return fallback_groups(blocks, GROUP_MAX)
    # OCR enforces the 10-file cap after parsing; mirror that here.
    capped = []
    for g in groups:
        for i in range(0, len(g), GROUP_MAX):
            capped.append(g[i:i + GROUP_MAX])
    return capped


def run_group(instance, repo: Path, subdiff: Path, task_id: str) -> dict:
    work = OUT / ".reviewpi"
    tasks_root = work / "tasks"
    cwd = work / "cwd" / task_id
    cwd.mkdir(parents=True, exist_ok=True)
    tasks_root.mkdir(parents=True, exist_ok=True)
    cmd = [
        NODE, str(DEFAULT_REVIEW_PI_BIN), "review",
        "--repo", str(repo),
        "--mr-diff", str(subdiff),
        "--taskId", task_id,
        "--tasks-dir", str(tasks_root),
        "--config", str(CONFIG),
        "--no-progress",
    ]
    env = os.environ.copy()
    env.setdefault("NO_COLOR", "1")
    started = time.monotonic()
    proc = run(cmd, cwd=cwd, timeout=TIMEOUT, env=env)
    duration = time.monotonic() - started
    reviews = tasks_root / task_id / "runs" / "reviews_all.json"
    findings = []
    if reviews.is_file():
        envl = json.loads(reviews.read_text(encoding="utf-8"))
        raw = envl.get("findings") if isinstance(envl, dict) else None
        findings = raw if isinstance(raw, list) else []
    usage = read_usage(tasks_root, task_id)
    return {"task_id": task_id, "status": "ok" if proc.returncode == 0 else "failed",
            "findings": findings, "duration": duration, "usage": usage,
            "stderr": (proc.stderr or "")[-1000:]}


def run_instance(instance, client, model: str) -> dict:
    repo = ensure_repo(REPO_DIR, instance)
    full_diff = OUT / ".reviewpi" / "diff" / f"{instance.safe_id}.diff"
    diff_text = make_diff(repo, instance, full_diff)
    blocks = diff_blocks(diff_text)
    groups = semantic_groups(blocks, client, model)
    log(f"{instance.instance_id}: {len(blocks)} files -> {len(groups)} groups {[len(g) for g in groups]}")

    OUT.joinpath(".reviewpi/grouping").mkdir(parents=True, exist_ok=True)
    json.dump({"blocks": [b["path"] for b in blocks], "groups": groups},
              open(OUT / ".reviewpi/grouping" / f"{instance.safe_id}.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)

    all_findings = []
    tokens = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
    duration = 0.0
    jobs = []
    for gi, idxs in enumerate(groups, start=1):
        sub = "".join(blocks[i]["text"] for i in idxs)
        subdiff = OUT / ".reviewpi" / "subdiff" / f"{instance.safe_id}__g{gi}.diff"
        subdiff.parent.mkdir(parents=True, exist_ok=True)
        subdiff.write_text(sub, encoding="utf-8")
        jobs.append((gi, subdiff, f"{instance.safe_id}__g{gi}"))

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=GROUP_CONCURRENCY) as pool:
        results = list(pool.map(lambda job: run_group(instance, repo, job[1], job[2]), jobs))
    for r in results:
        duration += r["duration"]
        u = r.get("usage") or {}
        tu = u.get("token_usage") or {}
        for k in tokens:
            tokens[k] += tu.get(k, 0) or 0
        if r["status"] == "ok":
            all_findings.extend(map_findings(r["findings"], repo))
        else:
            log(f"{instance.instance_id} group {r['task_id']} failed: {r['stderr'][-300:]}")

    # Stable dedup on file + line + title; group boundaries should not overlap paths.
    seen, merged = set(), []
    for f in all_findings:
        key = (f.get("file"), f.get("line"), (f.get("title") or "")[:120])
        if key in seen:
            continue
        seen.add(key)
        merged.append(f)

    payload = {
        "instance_id": instance.instance_id,
        "repo": instance.repo,
        "base_commit": instance.base_commit,
        "head_commit": instance.head_commit,
        "status": "ok",
        "skip_reason": None,
        "duration_seconds": round(duration, 1),
        "review_output_source": "review-pi/reviews_all.json (semantic groups)",
        "review_pi_exit_code": 0,
        "review_repo_mode": "none",
        "findings_count": len(merged),
        "review_output": merged,
        "token_usage": tokens,
        "semantic_groups": [len(g) for g in groups],
    }
    write_result(OUT / f"{instance.safe_id}.json", payload)
    log(f"{instance.instance_id}: merged findings={len(merged)} duration={duration:.0f}s tokens={sum(tokens.values())}")
    return payload


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="")
    args = parser.parse_args()
    instances = load_instances(DATASET)
    if args.only:
        want = set(args.only.split(","))
        instances = [i for i in instances if i.instance_id in want]
    client, model = load_llm()
    OUT.mkdir(parents=True, exist_ok=True)
    log(f"instances={len(instances)} model={model} out={OUT}")
    for inst in instances:
        try:
            run_instance(inst, client, model)
        except Exception as e:
            log(f"{inst.instance_id}: FAILED {type(e).__name__}: {e}")
        finally:
            try:
                clean_worktree(ensure_repo(REPO_DIR, inst))
            except Exception:
                pass


if __name__ == "__main__":
    main()
