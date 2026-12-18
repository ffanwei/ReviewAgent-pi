#!/usr/bin/env bash
# RM-02 期中判官：只评 rep1 四臂（39 主集），边生成边判。
# 每个臂先等生成 done 标记，再跑三判官；输出到 <arm>/judge-<model>/。
# 正式全量判官仍用 judge-rm02.sh（会覆盖这里的输出）。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a
. ./.env
set +a

ROOT="results/iterF91-108/reviewpi"
RUNLOG="rm02-run.log"
LOG="rm02-judge-rep1.log"
MODELS=("deepseek-v4-pro" "MiniMax-M3.1-Flash" "qwen3.8-flash")

wait_done() {
  local dir="$1"
  while ! grep -q "done $dir exit=" "$RUNLOG"; do
    sleep 30
  done
}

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

for arm in precision balanced recall combo; do
  dir="20261214-rm02-$arm-rep1"
  wait_done "$dir"
  judge_one "$dir" "data/iterF91-108-c14def.jsonl"
done

echo "=== $(date -Is) RM-02 rep1 judging done ===" >>"$LOG"
