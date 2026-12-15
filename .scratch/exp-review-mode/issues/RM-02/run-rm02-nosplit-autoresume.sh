#!/usr/bin/env bash
# RM-02 无分片对比自动恢复：失败后等 10 分钟，并发 6 → 4 → 2 重试。
set -u
cd /d/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode
SERIAL=".scratch/exp-review-mode/issues/RM-02/run-rm02-nosplit.sh"
LOG="/d/Project/bench/aacr-bench/evaluation/rm02-nosplit-autoresume.log"
CONCS=(6 4 2)

for i in "${!CONCS[@]}"; do
  c="${CONCS[$i]}"
  echo "=== $(date -Is) attempt $((i + 1))/${#CONCS[@]} CONC=$c ===" >>"$LOG"
  CONC="$c" bash "$SERIAL"
  rc=$?
  echo "=== $(date -Is) attempt $((i + 1)) exit=$rc ===" >>"$LOG"
  if [ "$rc" -eq 0 ]; then
    echo "=== $(date -Is) all done ===" >>"$LOG"
    exit 0
  fi
  if [ "$i" -lt $((${#CONCS[@]} - 1)) ]; then
    echo "=== $(date -Is) sleep 600s before retry CONC=${CONCS[$((i + 1))]} ===" >>"$LOG"
    sleep 600
  fi
done
echo "=== $(date -Is) all attempts failed ===" >>"$LOG"
exit 1
