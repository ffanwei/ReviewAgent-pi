#!/usr/bin/env bash
# RM-02 分组前后对比：precision + test 排除，关闭五文件分片（每个 PR 一整批）。
# 主集 39 × 3 reps + 21+ 4 实例 × 1 rep；每套生成后立即三判官。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a
. ./.env
set +a

BIN="D:/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode/packages/review-pi/bin/review-pi.js"
ROOT="results/iterF91-108/reviewpi"
CONFIG="benchmark-rm02-precision-skip-nosplit.jsonc"
LOG="rm02-nosplit.log"
JLOG="rm02-nosplit-judge.log"
CONC="${CONC:-6}"
MODELS=("deepseek-v4-pro" "MiniMax-M3.1-Flash" "qwen3.8-flash")

gen_set() {
  local dir="$1" dataset="$2"
  echo "=== $(date -Is) gen start $dir ===" >>"$LOG"
  ./.venv/Scripts/python.exe -X utf8 aacr_reviewpi_bridge.py \
    --dataset "$dataset" \
    --results-dir "$ROOT/$dir" \
    --config "$CONFIG" \
    --review-pi-bin "$BIN" \
    --concurrency "$CONC" \
    --timeout-minutes 60 >>"$LOG" 2>&1
  echo "=== $(date -Is) gen done $dir exit=$? ===" >>"$LOG"
}

judge_one() {
  local dir="$1" dataset="$2"
  local D="$ROOT/$dir"
  if [ ! -d "$D" ]; then
    echo "=== $(date -Is) skip missing $dir ===" >>"$JLOG"
    return 0
  fi
  for model in "${MODELS[@]}"; do
    local OUT="$D/judge-$model"
    if [ "${FORCE_JUDGE:-0}" != "1" ] && compgen -G "$OUT/metrics_*.json" >/dev/null; then
      echo "=== $(date -Is) skip judged $model $dir ===" >>"$JLOG"
      continue
    fi
    rm -rf "$OUT"
    mkdir -p "$OUT"
    for f in "$D"/*.json; do
      case "$(basename "$f")" in metrics_*) ;; *) cp "$f" "$OUT/" ;; esac
    done
    local TM=disabled MT=8000
    if [ "$model" != "deepseek-v4-pro" ]; then TM=default; MT=16000; fi
    echo "=== $(date -Is) judge $model $dir ===" >>"$JLOG"
    JUDGE_MODEL="$model" JUDGE_THINKING_MODE="$TM" JUDGE_MAX_TOKENS="$MT" \
      ./.venv/Scripts/python.exe -X utf8 -m pipeline run --stage eval --reviewer claude \
      --dataset "$dataset" --results-dir "$OUT" --eval-rounds 1 >>"$JLOG" 2>&1
    echo "=== $(date -Is) judge $model $dir exit=$? ===" >>"$JLOG"
  done
}

for rep in 1 2 3; do
  dir="20261215-rm02-nosplit-rep$rep"
  gen_set "$dir" "data/iterF91-108-c14def.jsonl"
  judge_one "$dir" "data/iterF91-108-c14def.jsonl"
done

dir="20261215-rm02-nosplit-21plus-rep1"
gen_set "$dir" "data/iterF91-108-21plus.jsonl"
judge_one "$dir" "data/iterF91-108-21plus.jsonl"

echo "=== $(date -Is) RM-02 nosplit done ===" >>"$LOG"
