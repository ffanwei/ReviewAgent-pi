#!/usr/bin/env bash
# RM-02 自动恢复包装器：串行流水线异常退出后等 10 分钟，逐级降低生成并发重试。
# 退出码 0 视为全流程完成；非 0 按 10 → 6 → 4 → 2 并发重试，最多 4 次。
set -u
cd /d/Project/ReviewAgent-pi/.claude/worktrees/exp-review-mode
SERIAL=".scratch/exp-review-mode/issues/RM-02/run-rm02-serial.sh"
LOG="/d/Project/bench/aacr-bench/evaluation/rm02-autoresume.log"
CONCS=(10 6 4 2)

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
