#!/usr/bin/env bash
# RM-02 串行流水线：等 rep1 judge 完成后，
#   rep1 precision-skip 生成 → 判官
#   → rep2 五臂生成 → rep2 五臂判官 → rep3 五臂生成 → rep3 五臂判官
#   → 69 小集五臂生成 → 69 小集判官 → 汇总。
# 生成与判官严格不重叠，控制网关并发。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a
. ./.env
set +a

BIN="D:/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode/packages/review-pi/bin/review-pi.js"
ROOT="results/iterF91-108/reviewpi"
RUNLOG="rm02-run.log"
JLOG="rm02-judge-serial.log"
SERIOLOG="rm02-serial.log"
CONC="${CONC:-10}"
ARMS=(precision balanced recall combo precision-skip)
MODELS=("deepseek-v4-pro" "MiniMax-M3.1-Flash" "qwen3.8-flash")

gen_set() {
  local arm="$1" rep="$2" dataset="$3" dir="$4"
  echo "=== $(date -Is) gen start $dir (arm=$arm rep=$rep) ===" >>"$SERIOLOG"
  ./.venv/Scripts/python.exe -X utf8 aacr_reviewpi_bridge.py \
    --dataset "$dataset" \
    --results-dir "$ROOT/$dir" \
    --config "benchmark-rm02-$arm.jsonc" \
    --review-pi-bin "$BIN" \
    --concurrency "$CONC" \
    --timeout-minutes 60 >>"$RUNLOG" 2>&1
  echo "=== $(date -Is) gen done $dir exit=$? ===" >>"$SERIOLOG"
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
      case "$(basename "$f")" in
        metrics_*) ;;
        *) cp "$f" "$OUT/" ;;
      esac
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

# 等 rep1 判官结束（由 judge-rm02-rep1.sh 写标记）
while ! grep -q "RM-02 rep1 judging done" rm02-judge-rep1.log 2>/dev/null; do
  sleep 30
done
echo "=== $(date -Is) rep1 judge done; start serial pipeline ===" >>"$SERIOLOG"

# rep1 补充臂：precision + testFiles.skip
gen_set "precision-skip" 1 "data/iterF91-108-c14def.jsonl" "20261214-rm02-precision-skip-rep1"
judge_one "20261214-rm02-precision-skip-rep1" "data/iterF91-108-c14def.jsonl"

for rep in 2 3; do
  for arm in "${ARMS[@]}"; do
    gen_set "$arm" "$rep" "data/iterF91-108-c14def.jsonl" "20261214-rm02-$arm-rep$rep"
  done
  for arm in "${ARMS[@]}"; do
    judge_one "20261214-rm02-$arm-rep$rep" "data/iterF91-108-c14def.jsonl"
  done
done

# 69 小集：先全部生成，再全部判官
for arm in "${ARMS[@]}"; do
  gen_set "$arm" 1 "data/iterF91-108-small69.jsonl" "20261214-rm02-small-$arm"
done
for arm in "${ARMS[@]}"; do
  judge_one "20261214-rm02-small-$arm" "data/iterF91-108-small69.jsonl"
done

echo "=== $(date -Is) aggregate ===" >>"$SERIOLOG"
./.venv/Scripts/python.exe -X utf8 \
  "D:/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode/.scratch/exp-review-mode/issues/RM-02/aggregate-rm02.py" \
  --root "$ROOT" >>"$SERIOLOG" 2>&1
echo "=== $(date -Is) RM-02 serial pipeline all done ===" >>"$SERIOLOG"
