"""Offline chunk simulation for C-14 (no raw-GT join).

For each instance in iterF91-108-large43.jsonl:
- parse its diff into file blocks / hunks (same "never split a hunk" unit);
- simulate 4/6/8-file packing with a 60k char cap;
- check every GT anchor (path + from/to line) is inside a hunk of exactly one chunk.

No model calls, no raw positive_samples join.
"""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
DATASET = f"{EVAL}/data/iterF91-108-large43.jsonl"
DIFFS = f"{EVAL}/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108/.reviewpi/diff"


def parse_blocks(diff: str):
    lines = diff.split("\n")
    starts = [i for i, line in enumerate(lines) if line.startswith("diff --git ")]
    blocks = []
    for n, start in enumerate(starts):
        end = starts[n + 1] if n + 1 < len(starts) else len(lines)
        text = "\n".join(lines[start:end])
        m = re.match(r"^diff --git a/(.*?) b/(.*)$", lines[start])
        if not m or m.group(2) == "/dev/null":
            continue
        path = m.group(2)
        hunks = []
        for line in lines[start:end]:
            hm = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", line)
            if hm:
                hunks.append((int(hm.group(1)), int(hm.group(2) or 1)))
        if hunks:
            blocks.append({"path": path, "chars": len(text) + 1, "hunks": hunks})
    return blocks


def pack(blocks, max_files: int, max_chars: int):
    chunks = []
    current = []
    paths = set()
    chars = 0
    for block in blocks:
        new_file = block["path"] not in paths
        char_break = bool(current) and chars + block["chars"] > max_chars
        file_break = bool(current) and new_file and len(paths) >= max_files
        if char_break or file_break:
            chunks.append(current)
            current = []
            paths = set()
            chars = 0
        current.append(block)
        paths.add(block["path"])
        chars += block["chars"]
    if current:
        chunks.append(current)
    return chunks


def in_hunk(hunks, line: int) -> bool:
    return any(start <= line <= start + count - 1 for start, count in hunks)


def bucket(n: int) -> str:
    if n <= 5:
        return "1-5"
    if n <= 10:
        return "6-10"
    if n <= 20:
        return "11-20"
    return "21+"


def main() -> None:
    rows = [json.loads(line) for line in open(DATASET, encoding="utf-8") if line.strip()]
    for max_files in (4, 6, 8):
        stats = defaultdict(lambda: defaultdict(float))
        for row in rows:
            inst = row["instance_id"]
            diff = open(f"{DIFFS}/{inst}.diff", encoding="utf-8", errors="replace").read()
            blocks = parse_blocks(diff)
            chunks = pack(blocks, max_files, 60_000)
            file_to_chunk = {}
            for ci, chunk in enumerate(chunks):
                for b in chunk:
                    file_to_chunk.setdefault(b["path"], ci)
            b = bucket(len({x["path"] for x in blocks}))
            stats[b]["instances"] += 1
            stats[b]["chunks"] += len(chunks)
            for ref in row.get("reference_comments") or []:
                gt_path = ref["path"]
                start = ref.get("start_line") or 0
                end = ref.get("end_line") or start
                stats[b]["gt"] += 1
                ci = file_to_chunk.get(gt_path)
                if ci is None:
                    stats[b]["gt_missing_file"] += 1
                    continue
                hunks = [h for blk in chunks[ci] for h in blk["hunks"] if blk["path"] == gt_path]
                if in_hunk(hunks, start) or in_hunk(hunks, end):
                    stats[b]["gt_in_hunk"] += 1
                else:
                    stats[b]["gt_file_not_hunk"] += 1
        print(f"\n## {max_files} files/chunk, 60k chars")
        print("| bucket | inst | chunks/inst | GT | in hunk | file-not-hunk | missing file |")
        print("|---|---:|---:|---:|---:|---:|---:|")
        for b in ("6-10", "11-20", "21+"):
            s = stats.get(b)
            if not s or not s["instances"]:
                continue
            n = s["instances"]
            gt = s["gt"] or 1
            print(
                f"| {b} | {int(n)} | {s['chunks']/n:.1f} | {int(s['gt'])} | "
                f"{100*s['gt_in_hunk']/gt:.1f}% | {100*s['gt_file_not_hunk']/gt:.1f}% | "
                f"{int(s['gt_missing_file'])} |"
            )


if __name__ == "__main__":
    main()
