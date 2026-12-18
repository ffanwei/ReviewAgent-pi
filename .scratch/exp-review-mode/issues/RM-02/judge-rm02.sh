#!/usr/bin/env bash
# RM-02 判官：每套生成结果跑三判官（deepseek-v4-pro / MiniMax-M3.1-Flash / qwen3.8-flash）。
# 在 39×3 + 69×1 生成完成后执行。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a
. ./.env
set +a

ROOT="results/iterF91-108/reviewpi"
LOG="rm02-judge.log"
MODELS=("deepseek-v4-pro" "MiniMax-M3.1-Flash" "qwen3.8-flash")

judge_one() {
  local dir="$1"
  local dataset="$2"
  local D="$ROOT/$dir"
  if [ ! -d "$D" ]; then
    echo "=== $(date -Is) skip missing $dir ===" >>"$LOG"
    return 0
  fi
  for model in "${MODELS[@]}"; do
    local OUT="$D/judge-$model"
    rm -rf "$OUT"
    mkdir -p "$OUT"
    for f in "$D"/*.json; do
      case "$(basename "$f")" in
        metrics_*) ;;
        *) cp "$f" "$OUT/" ;;
      esac
    done
    local TM=disabled
    local MT=8000
    if [ "$model" != "deepseek-v4-pro" ]; then
      TM=default
      MT=16000
    fi
    echo "=== $(date -Is) judge $model $dir ===" >>"$LOG"
    JUDGE_MODEL="$model" JUDGE_THINKING_MODE="$TM" JUDGE_MAX_TOKENS="$MT" \
      ./.venv/Scripts/python.exe -X utf8 -m pipeline run --stage eval --reviewer claude \
      --dataset "$dataset" --results-dir "$OUT" --eval-rounds 1 >>"$LOG" 2>&1
    echo "=== $(date -Is) judge $model $dir exit=$? ===" >>"$LOG"
  done
}

for rep in 1 2 3; do
  for arm in precision balanced recall combo; do
    judge_one "20261214-rm02-$arm-rep$rep" "data/iterF91-108-c14def.jsonl"
  done
done

for arm in precision balanced recall combo; do
  judge_one "20261214-rm02-small-$arm" "data/iterF91-108-small69.jsonl"
done

echo "=== $(date -Is) RM-02 judging all done ===" >>"$LOG"
