#!/usr/bin/env bash
# RM-02 21+ 文件补充集：4 个实例（23/24/37/53 文件）× 5 臂 × 1 rep（exploratory）。
# 先生成五臂，再依次三判官；生成与判官不重叠。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a
. ./.env
set +a

BIN="D:/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode/packages/review-pi/bin/review-pi.js"
ROOT="results/iterF91-108/reviewpi"
DATASET="data/iterF91-108-21plus.jsonl"
LOG="rm02-21plus.log"
JLOG="rm02-21plus-judge.log"
CONC="${CONC:-4}"
ARMS=(precision balanced recall combo precision-skip)
MODELS=("deepseek-v4-pro" "MiniMax-M3.1-Flash" "qwen3.8-flash")

gen_set() {
  local arm="$1" dir="$2"
  echo "=== $(date -Is) gen start $dir (arm=$arm) ===" >>"$LOG"
  ./.venv/Scripts/python.exe -X utf8 aacr_reviewpi_bridge.py \
    --dataset "$DATASET" \
    --results-dir "$ROOT/$dir" \
    --config "benchmark-rm02-$arm.jsonc" \
    --review-pi-bin "$BIN" \
    --concurrency "$CONC" \
    --timeout-minutes 60 >>"$LOG" 2>&1
  echo "=== $(date -Is) gen done $dir exit=$? ===" >>"$LOG"
}

judge_one() {
  local dir="$1"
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
      --dataset "$DATASET" --results-dir "$OUT" --eval-rounds 1 >>"$JLOG" 2>&1
    echo "=== $(date -Is) judge $model $dir exit=$? ===" >>"$JLOG"
  done
}

for arm in "${ARMS[@]}"; do
  gen_set "$arm" "20261215-rm02-21plus-$arm-rep1"
done
for arm in "${ARMS[@]}"; do
  judge_one "20261215-rm02-21plus-$arm-rep1"
done

echo "=== $(date -Is) aggregate ===" >>"$LOG"
./.venv/Scripts/python.exe -X utf8 \
  "D:/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode/.scratch/exp-review-mode/issues/RM-02/aggregate-rm02.py" \
  --root "$ROOT" >>"$LOG" 2>&1
echo "=== $(date -Is) RM-02 21plus supplement done ===" >>"$LOG"
