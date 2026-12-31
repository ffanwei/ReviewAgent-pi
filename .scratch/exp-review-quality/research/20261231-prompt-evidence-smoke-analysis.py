#!/usr/bin/env python3
"""Prompt evidence-format smoke analysis (2026-12-31).

Compares the 8-PR real AACR smoke run made with the updated evidence prompt
against the same 8 PRs' prior round-1 run (old prompt). Runs the compiled
new evidence-grounding implementation on both sets of final audit findings and
reports evidence format compliance + grounding status.
"""
from __future__ import annotations

import collections
import glob
import importlib.util
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

RES = Path(__file__).resolve().parent
BENCH = Path(__file__).resolve().parents[3] / "bench/reviewAgent-bench"
IIDS = [
    "browser-use__browser-use@72f1585",
    "comfyanonymous__ComfyUI@b55c224",
    "immich-app__immich@7e2009f",
    "cline__cline@419534c",
    "alibaba__spring-ai-alibaba@3555a95",
    "keycloak__keycloak@805c204",
    "gofr-dev__gofr@2c0c099",
    "bitcoin__bitcoin@4ba2e48",
]
NEW_DIR = Path(os.environ.get("SMOKE_NEW_DIR", str(BENCH / "work/aacr/results/v2_1/reviewpi/20261231-prompt-evidence-smoke-baselinecfg")))
OLD_DIR = BENCH / "work/aacr/results/v2_1/reviewpi/20261230-p-gateway-v41-full139-nofilter-r1"
EVIDENCE_REFERENCE = re.compile(r"^(.*?):(\d+)(?:-(\d+))?(?:\s*(?:—|–|-|:|：)\s*|\s+)(.+)$", re.S)
LINE_REFERENCE = re.compile(r"^\s*line\s+(\d+)(?:-(\d+))?\s*[:：]?\s*(.+)$", re.I | re.S)
REF_ONLY = re.compile(r"^.*?:\d+(?:-\d+)?$", re.S)
CJK = re.compile(r"[\u4e00-\u9fff]")
HUNK = re.compile(r"hunk|diff\s*(?:中|里|删除|新增)|删除行|新增行|被删除|旧代码|原\s*`", re.I)


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


rec = load_mod("rec", RES / "20261231-evidence-grounding-recompute.py")
attr = rec.attr


def classify_entry(entry):
    t = str(entry or "").strip()
    if EVIDENCE_REFERENCE.match(t):
        body = EVIDENCE_REFERENCE.match(t).group(4)
        if CJK.search(body):
            return "ref_body_contains_cjk"
        return "ref_with_body"
    if REF_ONLY.match(t):
        return "ref_only_no_body"
    if HUNK.search(t):
        return "hunk_or_deleted_prose"
    return "prose_unstructured"


def cited_path_of(entry):
    t = str(entry or "").strip()
    if LINE_REFERENCE.match(t):
        return None
    m = EVIDENCE_REFERENCE.match(t)
    return (m.group(1) or "").strip() if m and (m.group(1) or "").strip() else None


def load_run(label, directory):
    rows = []
    pr_rows = []
    for iid in IIDS:
        fp = directory / f"{iid}.json"
        if not fp.exists():
            continue
        result = json.load(open(fp, encoding="utf-8"))
        audit_path = result.get("audit_path")
        audit = json.load(open(audit_path, encoding="utf-8")) if audit_path else {}
        findings = audit.get("findings") or []
        pr_rows.append({
            "iid": iid, "findings": len(result.get("review_output") or []),
            "audit_findings": len(findings),
            "audit_evidenceGrounding": audit.get("evidenceGrounding"),
        })
        for f in findings:
            rows.append({
                "label": label, "iid": iid, "feature": f,
                "evidence": [str(x) for x in (f.get("evidence") or [])],
                "repo": result.get("repo"), "base": result.get("base_commit"),
                "head": result.get("head_commit"),
            })
    return rows, pr_rows


def main():
    new_rows, new_pr = load_run("new", NEW_DIR)
    old_rows, old_pr = load_run("old", OLD_DIR)
    all_rows = new_rows + old_rows
    blob_ids, blobs = {}, []

    def blob_id(text):
        if text is None:
            return None
        if text in blob_ids:
            return blob_ids[text]
        idx = len(blobs)
        blobs.append(text)
        blob_ids[text] = idx
        return idx

    def get_text(row, path):
        p = rec.path_norm(path)
        if not p:
            return None
        text = attr.aacr_file_text(row["repo"], row["head"], p)
        if text is not None and len(text.encode("utf-8")) > 2_000_000:
            return None
        return text

    records = []
    for idx, row in enumerate(all_rows):
        f = row["feature"]
        file_text = get_text(row, f.get("file"))
        evidence = row["evidence"]
        cited = {}
        for e in evidence:
            cp = cited_path_of(e)
            if not cp or cp in cited:
                continue
            text = get_text(row, cp)
            if text is not None:
                cited[cp] = blob_id(text)
        records.append({
            "id": idx, "file": f.get("file"), "evidence": evidence,
            "fileBlob": blob_id(file_text), "citedFull": cited, "citedDiff": cited,
        })
    payload = {"minMatchChars": 30, "blobs": blobs, "records": records}
    tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
    try:
        json.dump(payload, tmp, ensure_ascii=False)
        tmp.close()
        cp = subprocess.run(
            ["node", str(RES / "20261231-evidence-grounding-recompute.mjs"), tmp.name],
            capture_output=True, text=True, encoding="utf-8", timeout=300,
        )
        if cp.returncode != 0:
            raise RuntimeError(cp.stderr[:2000])
        results = json.loads(cp.stdout)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
    if attr.BLOB_READER is not None:
        attr.BLOB_READER.close()
    for row, res in zip(all_rows, results):
        row["status"] = res["full"]["status"]

    out = {
        "sample": IIDS,
        "new_pr": new_pr, "old_pr": old_pr,
        "labels": {},
    }
    for label, rows in (("new", new_rows), ("old", old_rows)):
        entry_types = collections.Counter()
        finding_types = collections.Counter()
        statuses = collections.Counter()
        ev_total = 0
        findings_with_ref_body = 0
        findings_all_ref_body = 0
        for row in rows:
            evs = row["evidence"]
            ev_total += len(evs)
            kinds = [classify_entry(e) for e in evs]
            entry_types.update(kinds)
            has_ref_body = any(k == "ref_with_body" for k in kinds)
            all_ref_body = bool(kinds) and all(k == "ref_with_body" for k in kinds)
            if has_ref_body:
                findings_with_ref_body += 1
            if all_ref_body:
                findings_all_ref_body += 1
            if all_ref_body:
                ftype = "all_entries_ref_body"
            elif has_ref_body:
                ftype = "mixed_ref_and_nonstandard"
            else:
                ftype = "no_ref_body"
            finding_types[ftype] += 1
            statuses[row["status"]] += 1
        out["labels"][label] = {
            "prs": len({r["iid"] for r in rows}),
            "findings": len(rows),
            "evidence_entries": ev_total,
            "findings_with_ref_body": findings_with_ref_body,
            "findings_all_ref_body": findings_all_ref_body,
            "finding_format": dict(finding_types),
            "entry_format": dict(entry_types),
            "grounding": dict(statuses),
            "nonstandard_examples": [
                {
                    "iid": r["iid"], "file": r["feature"].get("file"),
                    "line": r["feature"].get("line"), "rule": r["feature"].get("rule"),
                    "status": r["status"],
                    "evidence": r["evidence"],
                }
                for r in rows
                if any(classify_entry(e) != "ref_with_body" for e in r["evidence"])
            ],
        }
    out["counts_by_iid"] = {
        "new": {r["iid"]: r["findings"] for r in new_pr},
        "old_r1": {r["iid"]: r["findings"] for r in old_pr},
    }
    (RES / "20261231-prompt-evidence-smoke-analysis-baselinecfg.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    L = []
    L.append("# 真实小样本提示词证据格式验证（2026-12-31）\n\n")
    L.append("样本：8 个 AACR PR（8 种仓库/语言），使用更新后提示词与 `evidence.mode=warn`，不重跑旧数据。旧对照为同一 8 PR 的 r1 旧提示词结果。\n\n")
    L.append("| 指标 | new prompt | old prompt |\n|---|---:|---:|\n")
    for key, title in [
        ("findings", "findings 数"), ("evidence_entries", "evidence 条目数"),
        ("findings_with_ref_body", "至少一条标准 path:line — code 的 finding"),
        ("findings_all_ref_body", "全部 evidence 为标准格式的 finding"),
    ]:
        L.append(f"| {title} | {out['labels']['new'][key]} | {out['labels']['old'][key]} |\n")
    for label in ("new", "old"):
        L.append(f"\n## {label} prompt\n\n")
        L.append(f"- entry 格式：{dict(out['labels'][label]['entry_format'])}\n")
        L.append(f"- finding 格式：{dict(out['labels'][label]['finding_format'])}\n")
        L.append(f"- 新 grounder 状态：{dict(out['labels'][label]['grounding'])}\n")
    L.append("\n## PR findings 数（new vs old r1）\n\n| PR | new | old r1 |\n|---|---:|---:|\n")
    for iid in IIDS:
        L.append(f"| {iid} | {out['counts_by_iid']['new'].get(iid, 0)} | {out['counts_by_iid']['old_r1'].get(iid, 0)} |\n")
    L.append("\n## 非标准 evidence 样例（new）\n\n")
    for ex in out["labels"]["new"]["nonstandard_examples"][:12]:
        L.append(f"- `{ex['iid']}` {ex['rule']} `{ex['file']}:{ex['line']}` status={ex['status']}: {[str(e)[:180] for e in ex['evidence'][:2]]}\n")
    (RES / "20261231-prompt-evidence-smoke-analysis-baselinecfg.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-prompt-evidence-smoke-analysis-baselinecfg.md")
    print("new", out["labels"]["new"]["findings"], out["labels"]["new"]["entry_format"], out["labels"]["new"]["grounding"])
    print("old", out["labels"]["old"]["findings"], out["labels"]["old"]["entry_format"], out["labels"]["old"]["grounding"])


if __name__ == "__main__":
    main()
