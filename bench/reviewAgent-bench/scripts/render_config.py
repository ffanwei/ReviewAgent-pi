"""Render a runnable JSONC config from a template, filling secrets from .env.

The checked-in templates keep `reviewer.apiKey` empty. This script replaces it
with REVIEWER_API_KEY (never printed) and optionally overrides baseUrl/model.
Comments and trailing commas are preserved; this is a text substitution, not a
JSON parse.

Usage:
  python scripts/render_config.py --template configs/crb-current-balanced.json \
      --out work/configs/crb-current-balanced.json
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402


def read_dotenv(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export ") :]
        key, _, value = line.partition("=")
        out[key.strip()] = value.strip().strip("'\"")
    return out


def pick(dotenv: dict[str, str], name: str) -> str:
    return (os.getenv(name) or dotenv.get(name) or "").strip()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    template = Path(args.template)
    out = Path(args.out)
    if not template.exists():
        raise SystemExit(f"missing template: {template}")

    dotenv = read_dotenv(paths.ENV_FILE)
    api_key = pick(dotenv, "REVIEWER_API_KEY")
    if not api_key:
        raise SystemExit(f"REVIEWER_API_KEY is empty (set it in {paths.ENV_FILE} or the environment)")

    text = template.read_text(encoding="utf-8")
    text, n = re.subn(r'("apiKey"\s*:\s*)"[^"]*"', lambda m: m.group(1) + '"' + api_key + '"', text, count=1)
    if n != 1:
        raise SystemExit(f"could not find reviewer.apiKey in {template}")

    base_url = pick(dotenv, "REVIEWER_BASE_URL")
    if base_url:
        text, n = re.subn(r'("baseUrl"\s*:\s*)"[^"]*"', lambda m: m.group(1) + '"' + base_url + '"', text, count=1)
        if n != 1:
            raise SystemExit(f"could not find reviewer.baseUrl in {template}")

    model = pick(dotenv, "REVIEW_MODEL")
    if model:
        text, n = re.subn(r'("default"\s*:\s*)"[^"]*"', lambda m: m.group(1) + '"' + model + '"', text, count=1)
        if n != 1:
            raise SystemExit(f"could not find model.default in {template}")

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(f"wrote {out} (apiKey=set, baseUrl={'set' if base_url else 'template'}, model={model or 'template'})")


if __name__ == "__main__":
    main()
