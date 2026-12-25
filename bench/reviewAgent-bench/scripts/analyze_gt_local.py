"""Local-only GT anchor inference for CRB (v2).

Golden comments carry no location, so we infer from the PR diff:
  1. file tokens in the comment matched against diff file paths -> file anchor;
  2. explicit "line N" references -> changed/context inside that file;
  3. code identifiers / backticked snippets searched in added/deleted/context
     lines -> changed/context anchor;
  4. tokens that exist in the comment but nowhere in the diff ->
     symbol-not-in-diff (outside the changed hunks by proxy);
  5. no code token -> no-location.

Test-file status comes from the anchored path (same rules as review-pi).
"""
from __future__ import annotations

import glob
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

SRC = str(paths.DATA_ROOT)
GOLDEN = str(paths.CRB_ROOT / "golden_comments")
OUT = str(paths.WORK / "gt-local-anchors-v2.json")

TEST_DIRS = {"test", "tests", "__tests__", "spec", "specs"}
TEST_PATTERNS = [
    re.compile(r"[^/]*Tests?\.(?:java|kt|kts|scala|cs|groovy)$"),
    re.compile(r"[^/]*\.(?:test|spec)\.(?:[cm]?[jt]sx?)$", re.I),
    re.compile(r"test_.*\.py$"),
    re.compile(r".*_test\.py$"),
    re.compile(r".*_test\.go$"),
    re.compile(r".*_(?:spec|test)\.rb$"),
]
EXT = r"(?:ts|tsx|js|jsx|mjs|cjs|java|kt|kts|scala|cs|groovy|py|go|rb|properties|sql|yml|yaml|json|xml|md|html|css|scss|less|sass|proto|gradle|toml|sh|tf|h|hpp|c|cc|cpp)"
FILE_RE = re.compile(r"(?<![\w./-])((?:[\w.-]+/)*[\w.-]+\." + EXT + r")(?![\w./-])")
IDENT_RE = re.compile(r"[A-Za-z_$][A-Za-z0-9_$.]{4,}")
LINE_RE = re.compile(r"\bline\s+(\d+)\b", re.I)
STOP = set(
    "the and this that with from have will would should could into when then than there their they them these those for not are was were been being has had does did but can may might must also only more most such other some what which while because about after before over under between within without using used use code function file files line lines change changes changed issue issues bug bugs test tests review comment comments value values error errors true false none object string array number default data config"
    .split()
)


def is_test_path(path: str) -> bool:
    segs = [s for s in (path or "").replace("\\", "/").split("/") if s]
    if not segs:
        return False
    if any(s.lower() in TEST_DIRS for s in segs[:-1]):
        return True
    return any(p.search(segs[-1]) for p in TEST_PATTERNS)


def parse_diff(path: str):
    text = open(path, encoding="utf-8", errors="ignore").read()
    files: dict[str, dict] = {}
    cur = None
    old_line = new_line = 0
    for line in text.splitlines():
        m = re.match(r"^diff --git a/(.*?) b/(.*)$", line)
        if m:
            cur = m.group(2)
            files[cur] = {
                "add": [], "del": [], "ctx": [],
                "add_lines": set(), "del_lines": set(),
                "ctx_new": set(), "ctx_old": set(),
            }
            continue
        m = re.match(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@", line)
        if m:
            old_line = int(m.group(1))
            new_line = int(m.group(2))
            continue
        if cur is None or line.startswith("+++ ") or line.startswith("--- "):
            continue
        if line.startswith("+"):
            files[cur]["add"].append(line[1:])
            files[cur]["add_lines"].add(new_line)
            new_line += 1
        elif line.startswith("-"):
            files[cur]["del"].append(line[1:])
            files[cur]["del_lines"].add(old_line)
            old_line += 1
        elif line.startswith(" "):
            files[cur]["ctx"].append(line[1:])
            files[cur]["ctx_new"].add(new_line)
            files[cur]["ctx_old"].add(old_line)
            new_line += 1
            old_line += 1
    return files


def match_file(files: dict, token: str) -> str | None:
    cands = []
    for f in files:
        if token == f or f.endswith("/" + token) or token.endswith("/" + f):
            cands.append(f)
        elif os.path.basename(f) == os.path.basename(token):
            cands.append(f)
    return cands[0] if len(cands) == 1 else None


def tokens_of(text: str) -> tuple[dict[str, float], dict[str, float]]:
    file_toks: dict[str, float] = {}
    code_toks: dict[str, float] = {}
    for t in FILE_RE.findall(text):
        file_toks[t] = max(file_toks.get(t, 0), 10.0)
    for sn in re.findall(r"`([^`]{2,160})`", text):
        sn = sn.strip()
        if 2 <= len(sn) <= 160:
            code_toks[sn] = max(code_toks.get(sn, 0), 6.0 + min(len(sn), 60) / 10)
    for t in IDENT_RE.findall(text):
        if t.lower() in STOP or len(t) < 5:
            continue
        if not (re.search(r"[A-Z]", t) or "_" in t or "$" in t or re.search(r"\d", t)):
            continue
        code_toks[t] = max(code_toks.get(t, 0), 2.0 + min(len(t), 40) / 10)
    return file_toks, code_toks


def main() -> None:
    stats = json.load(open(f"{SRC}/stats.json", encoding="utf-8"))
    url2path = {x["url"]: x["path"] for x in stats}
    golden = {}
    for p in glob.glob(os.path.join(GOLDEN, "*.json")):
        for e in json.load(open(p, encoding="utf-8")):
            golden[e.get("original_url") or e.get("url")] = e

    rows = []
    for url, e in golden.items():
        files = parse_diff(os.path.join(SRC, url2path[url]))
        for gc in e.get("comments", []):
            text = gc.get("comment", "")
            file_toks, code_toks = tokens_of(text)
            anchor = None
            reason = None

            # 1) explicit file tokens
            matched_files = [f for f in (match_file(files, t) for t in file_toks) if f]
            matched_files = list(dict.fromkeys(matched_files))
            explicit_line = LINE_RE.search(text)

            if len(matched_files) == 1:
                f = matched_files[0]
                parts = files[f]
                if explicit_line:
                    n = int(explicit_line.group(1))
                    kind = (
                        "changed" if n in parts["add_lines"] or n in parts["del_lines"]
                        else "context" if n in parts["ctx_new"] or n in parts["ctx_old"]
                        else "file-only"
                    )
                    anchor = {"file": f, "kind": kind, "evidence": f"line {n}", "test": is_test_path(f)}
                else:
                    anchor = {"file": f, "kind": "file-only", "evidence": ",".join(file_toks)[:120], "test": is_test_path(f)}

            # 2) code token search
            if anchor is None:
                hits = []
                for tok, tw in code_toks.items():
                    for f, parts in files.items():
                        for kind in ("add", "del", "ctx"):
                            if tok in "\n".join(parts[kind]):
                                weight = {"add": 3, "del": 3, "ctx": 1}[kind] * tw
                                hits.append((weight, tok, f, kind))
                hits.sort(reverse=True)
                if hits:
                    _, tok, f, kind = hits[0]
                    anchor = {
                        "file": f,
                        "kind": "changed" if kind in ("add", "del") else "context",
                        "evidence": tok,
                        "test": is_test_path(f),
                    }

            # 3) unresolved classification
            if anchor is None:
                if file_toks or code_toks:
                    reason = "symbol-not-in-diff"
                else:
                    reason = "no-location"

            rows.append({
                "url": url,
                "category": gc.get("category"),
                "severity": gc.get("severity"),
                "comment": text[:240],
                "anchor": anchor,
                "unresolved_reason": reason,
            })

    anchored = [r for r in rows if r["anchor"]]
    test_anchors = [r for r in anchored if r["anchor"]["test"]]
    kinds = Counter(r["anchor"]["kind"] for r in anchored)
    unresolved = Counter(r["unresolved_reason"] for r in rows if not r["anchor"])

    summary = {
        "golden_total": len(rows),
        "anchored": len(anchored),
        "test_file_anchors": len(test_anchors),
        "anchor_kind": dict(kinds),
        "unresolved_reason": dict(unresolved),
        "rows": rows,
    }
    json.dump(summary, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    print(f"golden={len(rows)} anchored={len(anchored)} test={len(test_anchors)} kinds={dict(kinds)} unresolved={dict(unresolved)}")
    print("\n== test-file anchors ==")
    for r in test_anchors:
        a = r["anchor"]
        print(f"{r['category']:11} {a['kind']:9} {a['file']} ev={a['evidence'][:50]!r}")
    print("\n== file-only anchors ==")
    for r in anchored:
        if r["anchor"]["kind"] == "file-only":
            a = r["anchor"]
            print(f"{r['category']:11} {a['file']} | {r['comment'][:90].replace(chr(10),' ')}")
    print("\n== context anchors ==")
    for r in anchored:
        if r["anchor"]["kind"] == "context":
            a = r["anchor"]
            print(f"{r['category']:11} {a['file']} ev={a['evidence'][:40]!r}")
    print("\n== symbol-not-in-diff ==")
    for r in rows:
        if r["unresolved_reason"] == "symbol-not-in-diff":
            print(f"- {r['category']:11} {r['comment'][:110].replace(chr(10),' ')}")
    print("\n== no-location ==")
    for r in rows:
        if r["unresolved_reason"] == "no-location":
            print(f"- {r['category']:11} {r['comment'][:110].replace(chr(10),' ')}")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
