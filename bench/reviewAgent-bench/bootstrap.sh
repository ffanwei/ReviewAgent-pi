#!/usr/bin/env bash
# Bootstrap the CRB harness on Linux/macOS/Git Bash.
#
#   ./bootstrap.sh
#   SMOKE=1 ./bootstrap.sh          # one-PR generation + judge smoke (spends tokens)
#   FORCE_DATA=1 ./bootstrap.sh     # re-extract the data bundle
#
# review-pi defaults to the enclosing ReviewAgent-pi checkout when this harness
# lives under bench/reviewAgent-bench; set REVIEW_PI_ROOT to target a branch worktree.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
export PYTHONUTF8=1

for cmd in git node; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "required command not found: $cmd" >&2; exit 1; }
done

if command -v python3 >/dev/null 2>&1; then
  SYSTEM_PY=python3
elif command -v python >/dev/null 2>&1; then
  SYSTEM_PY=python
else
  echo "python3/python not found" >&2
  exit 1
fi

if [ ! -d .venv ]; then
  echo "creating .venv ..."
  "$SYSTEM_PY" -m venv .venv
fi
VENV_PY="$ROOT/.venv/bin/python"
[ -x "$VENV_PY" ] || { echo "missing $VENV_PY" >&2; exit 1; }

echo "installing Python dependencies ..."
"$VENV_PY" -m pip install --upgrade pip
"$VENV_PY" -m pip install -r requirements.txt

if [ -f vendor/reviewbench/package.json ] && [ ! -f vendor/reviewbench/node_modules/tsx/dist/cli.mjs ]; then
  if command -v npm >/dev/null 2>&1; then
    echo "installing ReviewBench judge dependencies (npm ci) ..."
    (cd vendor/reviewbench && npm ci --no-audit --no-fund)
  else
    echo "npm not found; ReviewBench judge deps not installed (run npm ci in vendor/reviewbench)" >&2
  fi
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "created .env from .env.example - fill REVIEWER_API_KEY / JUDGE_* before running" >&2
fi

DATA_ARGS=(scripts/extract_data.py)
if [ "${FORCE_DATA:-0}" = "1" ]; then DATA_ARGS+=(--force); fi
echo "verifying/extracting data bundle ..."
"$VENV_PY" -X utf8 "${DATA_ARGS[@]}"

echo
echo "preflight:"
if ! "$VENV_PY" -X utf8 scripts/doctor.py; then
  echo "doctor reported failures; fill .env and rerun: .venv/bin/python scripts/doctor.py" >&2
fi

if [ "${SMOKE:-0}" = "1" ]; then
  echo
  echo "running one-PR smoke ..."
  "$VENV_PY" -X utf8 scripts/smoke.py
fi

echo
echo "bootstrap done."
