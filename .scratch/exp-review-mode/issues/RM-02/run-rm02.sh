#!/usr/bin/env bash
# RM-02 全量生成：39 主集 × 3 reps × 4 臂 + 69 小集 × 1 rep × 4 臂。
# 串行执行：bridge 共享 repo 检出，不能并发跑同一实例。
# 断点续跑：bridge 缺省跳过已成功样本；重跑同一结果目录即可。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a
. ./.env
set +a

BIN="D:/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode/packages/review-pi/bin/review-pi.js"
ROOT="results/iterF91-108/reviewpi"
LOG="rm02-run.log"
CONC=10

run_set() {
  local arm="$1"
  local rep="$2"
  local dataset="$3"
  local dir="$4"
  echo "=== $(date -Is) start $dir (arm=$arm rep=$rep) ===" >>"$LOG"
  ./.venv/Scripts/python.exe -X utf8 aacr_reviewpi_bridge.py \
    --dataset "$dataset" \
    --results-dir "$ROOT/$dir" \
    --config "benchmark-rm02-$arm.jsonc" \
    --review-pi-bin "$BIN" \
    --concurrency "$CONC" \
    --timeout-minutes 60 >>"$LOG" 2>&1
  echo "=== $(date -Is) done $dir exit=$? ===" >>"$LOG"
}

for rep in 1 2 3; do
  for arm in precision balanced recall combo; do
    run_set "$arm" "$rep" "data/iterF91-108-c14def.jsonl" "20261214-rm02-$arm-rep$rep"
  done
done

for arm in precision balanced recall combo; do
  run_set "$arm" 1 "data/iterF91-108-small69.jsonl" "20261214-rm02-small-$arm"
done

echo "=== $(date -Is) RM-02 generation all done ===" >>"$LOG"
