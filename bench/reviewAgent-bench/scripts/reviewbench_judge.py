"""Run the vendored ReviewBench judge on candidate findings.

Wraps `vendor/reviewbench/scripts/eval/eval.ts` (Node/tsx) with our gateway
configuration: builds an isolated `PI_CODING_AGENT_DIR/models.json` from
JUDGE_BASE_URL / JUDGE_API_KEY / JUDGE_MODEL (or REVIEWBENCH_JUDGE_* overrides)
and passes the API key via an environment variable, never on the command line.

Usage:
  python scripts/reviewbench_judge.py --arm rb-smoke --provider openai --model deepseek-v4-pro
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

RB_ROOT = paths.REVIEWBENCH_ROOT
RB_WORK = paths.REVIEWBENCH_WORK
TSX_CLI = RB_ROOT / "node_modules" / "tsx" / "dist" / "cli.mjs"
EVAL_TS = RB_ROOT / "scripts" / "eval" / "eval.ts"

PROVIDER_KEY_ENV = {
    "openai": "OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
    "google": "GEMINI_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
    "azure-openai-responses": "AZURE_OPENAI_API_KEY",
    "github-copilot": "GITHUB_TOKEN",
}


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


def pick(dotenv: dict[str, str], *names: str, default: str = "") -> str:
    for name in names:
        value = os.getenv(name) or dotenv.get(name)
        if value and value.strip():
            return value.strip()
    return default


def key_env_name(provider: str) -> str:
    if provider in PROVIDER_KEY_ENV:
        return PROVIDER_KEY_ENV[provider]
    return re.sub(r"[^A-Z0-9]+", "_", provider.upper()) + "_API_KEY"


def write_models_json(home: Path, provider: str, base_url: str, model: str, key_env: str, reasoning: bool) -> Path:
    home.mkdir(parents=True, exist_ok=True)
    payload = {
        "providers": {
            provider: {
                "baseUrl": base_url.rstrip("/"),
                "apiKey": key_env,
                "models": [
                    {
                        "id": model,
                        "name": model,
                        "reasoning": reasoning,
                        "input": ["text"],
                        "contextWindow": int(os.getenv("REVIEWBENCH_JUDGE_CONTEXT", "128000")),
                        "maxTokens": int(os.getenv("REVIEWBENCH_JUDGE_MAX_TOKENS", "8192")),
                    }
                ],
            }
        }
    }
    path = home / "models.json"
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description="Judge ReviewBench candidate findings with the vendored judge")
    ap.add_argument("--arm", required=True)
    ap.add_argument("--candidate", default=None, help="default work/reviewbench/runs/<arm>/candidates")
    ap.add_argument("--output", default=None, help="default work/reviewbench/runs/<arm>/scoring/results.json")
    ap.add_argument("--provider", default=None)
    ap.add_argument("--model", default=None)
    ap.add_argument("--repo-dir", default=str(RB_WORK / "repos"))
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--exclude-producer", action="append", default=[])
    ap.add_argument("--no-strict", action="store_true")
    ap.add_argument("--allow-empty", action="store_true")
    args = ap.parse_args()

    if not TSX_CLI.exists() or not EVAL_TS.exists():
        raise SystemExit(
            f"ReviewBench judge dependencies missing under {RB_ROOT}; run `npm ci` in vendor/reviewbench"
        )
    dotenv = read_dotenv(paths.ENV_FILE)
    provider = args.provider or pick(dotenv, "REVIEWBENCH_JUDGE_PROVIDER", default="openai")
    model = args.model or pick(dotenv, "REVIEWBENCH_JUDGE_MODEL", "JUDGE_MODEL", default="hy4-flash")
    base_url = pick(dotenv, "REVIEWBENCH_JUDGE_BASE_URL", "JUDGE_BASE_URL")
    api_key = pick(dotenv, "REVIEWBENCH_JUDGE_API_KEY", "JUDGE_API_KEY")
    if not base_url or not api_key:
        raise SystemExit("missing judge gateway config: set JUDGE_BASE_URL / JUDGE_API_KEY in .env (or env)")

    arm_dir = RB_WORK / "runs" / args.arm
    candidate = Path(args.candidate).resolve() if args.candidate else (arm_dir / "candidates")
    output = Path(args.output).resolve() if args.output else (arm_dir / "scoring" / "results.json")
    if not candidate.exists():
        raise SystemExit(f"candidate path not found: {candidate}")
    output.parent.mkdir(parents=True, exist_ok=True)

    key_env = key_env_name(provider)
    reasoning = pick(dotenv, "REVIEWBENCH_JUDGE_REASONING", default="true").lower() not in ("0", "false", "no", "off")
    judge_home = RB_WORK / "judge-home"
    write_models_json(judge_home, provider, base_url, model, key_env, reasoning)

    env = os.environ.copy()
    for k, v in dotenv.items():
        env.setdefault(k, v)
    env[key_env] = api_key
    env["PI_CODING_AGENT_DIR"] = str(judge_home)
    env.setdefault("PYTHONUTF8", "1")

    cmd = [
        "node", str(TSX_CLI), str(EVAL_TS),
        "--candidate", str(candidate),
        "--golden", str(RB_ROOT / "golden"),
        "--manifest", str(RB_ROOT / "corpus" / "manifest.json"),
        "--output", str(output),
        "--repo-dir", str(Path(args.repo_dir).resolve()),
        "--provider", provider,
        "--model", model,
        "--concurrency", str(args.concurrency),
    ]
    if args.limit is not None:
        cmd += ["--limit", str(args.limit)]
    for prefix in args.exclude_producer:
        cmd += ["--exclude-producer", prefix]
    if args.no_strict:
        cmd += ["--no-strict"]
    if args.allow_empty:
        cmd += ["--allow-empty"]

    print(
        f"judge provider={provider} model={model} candidate={candidate} output={output}",
        flush=True,
    )
    proc = subprocess.run(cmd, cwd=str(RB_ROOT), env=env)
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main())
