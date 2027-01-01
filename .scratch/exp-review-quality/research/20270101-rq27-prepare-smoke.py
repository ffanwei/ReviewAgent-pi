#!/usr/bin/env python3
"""Prepare RQ-27 mech12 dataset and same-source off/on configs without printing secrets."""
from __future__ import annotations
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
SOURCE = BENCH / "work/configs/aacr-v21-gateway-v41-rq11-shadow.jsonc"
DATASET_SOURCE = BENCH / "vendor/aacr-bench/evaluation/data/aacr_bench_v2_1_runnable.jsonl"
DATASET_OUT = BENCH / "work/aacr/datasets/rq27-mech12.jsonl"
IDS = [
    "FreeCAD__FreeCAD@870d7f5", "FreeCAD__FreeCAD@e596925",
    "google-gemini__gemini-cli@77ea28a", "comfyanonymous__ComfyUI@4dcd698",
    "microsoft__typescript-go@892b4a3", "appwrite__appwrite@710b8bd",
    "opencv__opencv@79afad9", "sveltejs__svelte@4bf1f91",
    "openai__codex@8c952af", "comfyanonymous__ComfyUI@0bb6023",
    "langflow-ai__langflow@6239290", "langflow-ai__langflow@b1cbdba",
]

def add_cc(text: str, enabled: bool) -> str:
    if '"candidateCompleteness"' in text:
        raise RuntimeError("source already contains candidateCompleteness")
    marker = "      }\n    }\n  }\n}"
    index = text.rfind(marker)
    if index < 0:
        raise RuntimeError("cannot locate final coverage repair block")
    block = (
        "      },\n"
        '      "candidateCompleteness": {\n'
        f'        "enabled": {str(enabled).lower()},\n'
        '        "maxRequests": 4,\n'
        '        "maxChars": 24000,\n'
        '        "maxExistingCandidates": 8,\n'
        '        "maxExistingCandidateChars": 6000,\n'
        '        "maxIssuesPerHunk": 3\n'
        "      }\n"
        "    }\n  }\n}"
    )
    return text[:index] + block + text[index + len(marker):]

def main() -> None:
    source = SOURCE.read_text(encoding="utf-8")
    rows = {r["instance_id"]: r for r in map(json.loads, DATASET_SOURCE.read_text(encoding="utf-8").splitlines())}
    missing = [iid for iid in IDS if iid not in rows]
    if missing:
        raise RuntimeError(f"missing ids: {missing}")
    DATASET_OUT.parent.mkdir(parents=True, exist_ok=True)
    selected = [rows[iid] for iid in IDS]
    DATASET_OUT.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in selected), encoding="utf-8")
    gt = sum(len(r.get("reference_comments") or []) for r in selected)
    outputs = {}
    for arm, enabled in (("off", False), ("on", True)):
        rendered = add_cc(source, enabled)
        template, count = re.subn(r'("apiKey"\s*:\s*)"[^"]*"', r'\1""', rendered, count=1)
        if count != 1:
            raise RuntimeError("apiKey redaction failed")
        template_path = BENCH / f"configs/aacr-v21-gateway-v41-rq27-{arm}.jsonc"
        rendered_path = BENCH / f"work/configs/aacr-v21-gateway-v41-rq27-{arm}.jsonc"
        template_path.write_text(template, encoding="utf-8")
        rendered_path.write_text(rendered, encoding="utf-8")
        outputs[arm] = template
    import difflib
    diff = [line for line in difflib.ndiff(outputs["off"].splitlines(), outputs["on"].splitlines()) if line[:1] in "+-"]
    if len(diff) != 2 or all("enabled" not in line for line in diff):
        raise RuntimeError(f"off/on differ beyond enabled: {diff}")
    print(f"dataset={DATASET_OUT} PRs={len(selected)} GT={gt}")
    print("configs=configs/aacr-v21-gateway-v41-rq27-{off,on}.jsonc (apiKey empty)")
    print("rendered=work/configs/aacr-v21-gateway-v41-rq27-{off,on}.jsonc (secret preserved, not printed)")
    print("off_on_diff=only candidateCompleteness.enabled")

if __name__ == "__main__":
    main()
