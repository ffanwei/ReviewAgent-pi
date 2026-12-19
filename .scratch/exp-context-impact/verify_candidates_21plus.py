"""Verify C-arm 21+ candidates with 1-hop context.

Input: 21plus_12_manifest.json (4 internal + 8 CRB).
For every finding, build a compact evidence pack (file context, diff hunk,
1-hop rg matches for identifiers) and ask the production flash model to
keep/drop/revise. Writes verified findings in the native schema of each set.
"""
from __future__ import annotations

import concurrent.futures
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path("D:/Project/ReviewAgent-pi")
BENCH = ROOT / ".scratch/exp-context-impact"
MANIFEST = BENCH / "21plus_12_manifest.json"
CONFIG = Path(os.path.expanduser("~/.PiAgent/benchmark-c14-base.json"))
OUT = BENCH / "candidate-verification"
EVAL = Path("D:/Project/bench/aacr-bench/evaluation")
sys.path.insert(0, str(EVAL))
from aacr_reviewpi_bridge import ensure_repo  # noqa: E402
from schema import load_instances  # noqa: E402


def client_and_model():
    cfg = json.load(open(CONFIG, encoding="utf-8"))
    reviewer = cfg["reviewer"]
    from openai import OpenAI
    return OpenAI(base_url=reviewer["baseUrl"], api_key=reviewer["apiKey"]), cfg["model"]["default"]


def finding_text(f: dict) -> str:
    parts = [
        f.get("title"), f.get("summary"), f.get("description"),
        f.get("failure_scenario"),
    ]
    ev = f.get("evidence")
    if isinstance(ev, list):
        parts.extend(str(x) for x in ev)
    tips = f.get("tips") or {}
    if isinstance(tips, dict):
        parts.append(tips.get("review"))
    return "\n".join(str(x) for x in parts if x)


def read_file(repo: Path, rel: str) -> str:
    p = repo / rel.replace("\\", "/")
    if not p.is_file():
        return ""
    try:
        return p.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""


def line_context(text: str, line: int, radius: int = 50, cap: int = 7000) -> str:
    lines = text.splitlines()
    if not lines:
        return ""
    idx = max(0, min(len(lines) - 1, line - 1))
    start, end = max(0, idx - radius), min(len(lines), idx + radius + 1)
    out = "\n".join(f"{i+1:5d} {lines[i]}" for i in range(start, end))
    return out[-cap:]


def diff_hunk(diff_text: str, rel: str, cap: int = 5000) -> str:
    marker = f"diff --git a/{rel} b/{rel}"
    start = diff_text.find(marker)
    if start < 0:
        # allow renamed file headers
        m = re.search(rf"(?m)^diff --git a/.* b/{re.escape(rel)}$", diff_text)
        if not m:
            return ""
        start = m.start()
    nxt = diff_text.find("\ndiff --git ", start + 1)
    block = diff_text[start:nxt if nxt >= 0 else len(diff_text)]
    return block[-cap:]


def identifiers(text: str) -> list[str]:
    skip = {
        "this", "that", "with", "from", "when", "then", "than", "into", "over",
        "code", "line", "file", "does", "not", "will", "would", "should", "could",
        "true", "false", "null", "none", "return", "value", "values", "error",
        "function", "method", "class", "object", "string", "number", "array",
    }
    found = []
    for tok in re.findall(r"[A-Za-z_][A-Za-z0-9_]{3,40}", text):
        if tok.lower() in skip:
            continue
        if len(tok) < 5:
            continue
        if tok not in found:
            found.append(tok)
    # Prefer camelCase / snake_case / ALL_CAPS identifiers over plain words.
    found.sort(key=lambda t: (0 if ("_" in t or any(c.isupper() for c in t[1:])) else 1, -len(t)))
    return found[:2]


def search(repo: Path, tokens: list[str]) -> str:
    chunks = []
    for tok in tokens:
        try:
            p = subprocess.run(
                ["rg", "-n", "-m", "3", "--no-heading", "--color", "never", "--fixed-strings", tok, str(repo)],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=8,
            )
            out = (p.stdout or "").strip()
            if out:
                chunks.append(f"## {tok}\n" + "\n".join(out.splitlines()[:3]))
        except Exception:
            continue
    return "\n\n".join(chunks)[:3000]


def verify_one(client, model: str, repo: Path, diff_text: str, f: dict) -> dict:
    text = finding_text(f)
    rel = str(f.get("file") or "").replace("\\", "/")
    line = int(f.get("line") or 1)
    file_text = read_file(repo, rel)
    ctx = line_context(file_text, line) if file_text else ""
    hunk = diff_hunk(diff_text, rel)
    hits = search(repo, identifiers(text))
    prompt = f"""You are verifying a code review finding. Decide whether it should be kept.

Finding:
{text[:6000]}

Changed hunk:
{hunk}

File context around line {line}:
{ctx}

1-hop search results:
{hits or "(none)"}

Rules:
- keep: the finding describes a plausible defect in the changed code, and the context does not contradict it.
- drop: the context/search proves the concern is already handled, impossible, or about unchanged code.
- revise: the issue is real but the line/description is materially wrong.
- Do not drop merely because evidence is missing; absence of evidence is not proof.
- Be conservative: only drop with concrete contradictory evidence.

Return ONLY JSON:
{{"decision":"keep|drop|revise","confidence":0.0,"reason":"brief","revised_line":null,"revised_text":null}}"""
    try:
        resp = client.chat.completions.create(
            model=model, temperature=0,
            messages=[{"role": "user", "content": prompt}],
        )
        raw = resp.choices[0].message.content or ""
        m = re.search(r"\{.*\}", raw, re.S)
        d = json.loads(m.group(0)) if m else {}
        return {"decision": d.get("decision", "keep"), "confidence": float(d.get("confidence") or 0),
                "reason": d.get("reason", ""), "revised_line": d.get("revised_line"),
                "revised_text": d.get("revised_text")}
    except Exception as e:
        return {"decision": "keep", "confidence": 0, "reason": f"verifier-error: {type(e).__name__}: {e}"}


def main() -> None:
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    instances = {i.instance_id: i for i in load_instances(EVAL / "data/iterF91-108-three-21plus.jsonl")}
    client, model = client_and_model()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "verified").mkdir(exist_ok=True)
    log = []
    for entry in manifest:
        src, iid = entry["source"], entry["instance_id"]
        out_dir = OUT / "verified" / src
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / f"{iid}.json"
        if out_path.exists():
            try:
                if json.loads(out_path.read_text(encoding="utf-8")).get("status") == "ok":
                    print(f"[{src}] {iid}: already verified, skip", flush=True)
                    continue
            except Exception:
                pass
        repo = ensure_repo(EVAL / "repo", instances[iid]) if src == "internal" else Path(entry["repo_path"])
        diff_text = Path(entry["diff_path"]).read_text(encoding="utf-8", errors="replace")
        payload = json.load(open(entry["findings_path"], encoding="utf-8"))
        findings = payload.get(entry["findings_key"]) or []
        print(f"[{src}] {iid}: {len(findings)} findings", flush=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
            futs = [ex.submit(verify_one, client, model, repo, diff_text, f) for f in findings]
            decisions = [f.result() for f in futs]
        kept = []
        for f, d in zip(findings, decisions):
            log.append({"source": src, "instance_id": iid, "file": f.get("file"),
                        "line": f.get("line"), **d})
            if d["decision"] == "drop" and d["confidence"] >= 0.6:
                continue
            g = dict(f)
            if d["decision"] == "revise":
                if d.get("revised_line"):
                    try:
                        g["line"] = int(str(d["revised_line"]).split("-")[0].strip())
                    except Exception:
                        pass
                if d.get("revised_text"):
                    g["description"] = d["revised_text"]
                    g["summary"] = d["revised_text"]
            kept.append(g)
        out_dir = OUT / "verified" / src
        out_dir.mkdir(parents=True, exist_ok=True)
        if src == "internal":
            out = {"instance_id": iid, "status": "ok", "findings_count": len(kept),
                   "review_output": kept, "review_output_source": "verified C findings"}
        else:
            out = dict(payload)
            out["findings"] = kept
            out["findings_count"] = len(kept)
            out["verification"] = "1-hop"
        json.dump(out, open(out_dir / f"{iid}.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        print(f"[{src}] {iid}: kept {len(kept)}/{len(findings)}", flush=True)
    json.dump(log, open(OUT / "verification_log.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
