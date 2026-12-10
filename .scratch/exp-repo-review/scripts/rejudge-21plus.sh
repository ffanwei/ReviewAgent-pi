#!/usr/bin/env bash
# 21+ 子集：对 6 份生成结果（control/hybrid × rep1-3）分别用 3 个判官各重判 1 轮。
# 每份结果复制到 <arm>/judge-<model>/ 下，避免覆盖已有 deepseek 3 轮产物。
set -u
cd /d/Project/bench/aacr-bench/evaluation
set -a; . ./.env; set +a

MODELS=("deepseek-v4-pro" "glm-5.3-flash" "MiniMax-M3.1-Flash")

for arm in control hybrid; do
  for rep in 1 2 3; do
    SRC="results/iterF91-108/reviewpi/20261208-21plus-${arm}-rep${rep}"
    if [ ! -d "$SRC" ]; then echo "missing $SRC"; exit 1; fi
    for model in "${MODELS[@]}"; do
      OUT="$SRC/judge-$model"
      rm -rf "$OUT"; mkdir -p "$OUT"
      for f in "$SRC"/*.json; do
        case "$(basename "$f")" in metrics_*) ;; *) cp "$f" "$OUT/" ;; esac
      done
      echo "=== $(date -Is) judge ${arm} rep${rep} ${model} ==="
      # GLM / MiniMax 拒绝 thinking.type=disabled（400），必须走默认思考；
      # DeepSeek 保持关思考（与历史口径一致）。
      case "$model" in
        deepseek-v4-pro) TM=disabled; MT=8000 ;;
        *) TM=default; MT=16000 ;;
      esac
      JUDGE_MODEL="$model" JUDGE_THINKING_MODE="$TM" JUDGE_MAX_TOKENS="$MT" \
        ./.venv/Scripts/python.exe -m pipeline run --stage eval --reviewer claude \
        --dataset data/iterF91-108.jsonl \
        --results-dir "$OUT" \
        --eval-rounds 1
    done
  done
done
echo "=== $(date -Is) rejudge done ==="
