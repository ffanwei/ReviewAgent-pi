# RQ-07（H7）判分/产品口径统一（reviews_all vs reviews_eval）

- 来源：CRB 根因分析 §8/§9 H7
- 假设：官方判分读 `reviews_all.json`（全量 findings），产品实际提交走 `reviews_eval.json`（confidence≥0.5 + genericReview），两者口径不一致；对外报数需明确。
- 证据（offline 过滤现有匹配）：precision 334→306 findings，P 32.4→34.1 / R 56.1→53.8 / F2 48.9→48.2（core 31.5→33.3 / 58.9→57.0 / 50.2→49.9）；balanced 409→360，P 28.4→30.9 / R 62.4→59.5 / F2 50.4→50.2（core 27.7→30.1 / 65.8→62.7 / 51.6→51.5）；recall 515→419，P 23.7→28.0 / R 65.3→61.3 / F2 48.4→49.5（core 22.9→27.2 / 68.4→64.6 / 49.0→50.6）。
- 验证：确定对外主口径与双轨报告模板；确认 bench 脚本/报告注明读取文件；必要时调整配置使“评的就是发的”。
- 验收：口径说明、报告模板/脚本调整（不改产品行为）与归档更新。

## 结论（2026-12-31）

- 读取口径与双轨报告已固定（`bench/reviewAgent-bench/README.md` / `CLAUDE.md`：评测读 `reviews_all.json`，`reviews_eval.json` 为呈现层近似口径）；benchmark 脚本与报告注明读取口径，confidence 扫描归档。状态：DONE。

