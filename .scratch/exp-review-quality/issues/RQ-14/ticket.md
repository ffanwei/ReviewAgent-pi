# RQ-14（大 MR）lite 档在超过 20 个文件的 MR 上召回偏低

- 来源：2026-12-28 AACR v2.1 可运行集（139 PR / 805 GT）语言与 lite 拆分分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`。
- 触发规则：`limits.lite.mode=auto`、`dispatchFiles > 20`（`limits.lite.minFiles=20`；`minChangedLines=0` 不按行数触发）。139 个 PR 里 6 个走 lite：3 个 C++ 大 PR、2 个 Go、1 个 C。
- 证据（review-pi 12-27 precision 默认档 vs OCR v1.14.13，P/R/B）：
  - lite 组 6 PR / 78 GT：RP 29.7/30.8/30.2 vs OCR 35.4/42.3/38.6（B −8.4pp）；full 组 133 PR / 727 GT：RP 37.1/25.9/30.5 vs OCR 32.4/32.3/32.4（B −1.9pp）。
  - C++ 3 条 lite 大 PR：ClickHouse@3eee886（31 文件）、FreeCAD@a050e42（35 文件）、FreeCAD@eb761fd（25 文件）→ RP 13.2/21.9/16.4 vs OCR 23.1/34.4/27.6；分片普遍 `TOOL_BUDGET_EXHAUSTED`，参考意见所在 hunk 因 budget 未检视：a050e42 69 个、eb761fd 49 个、3eee886 29 个。
  - Go 2 条 lite PR：microsoft/typescript-go@b970689、ollama@b6002f6 → RP 33.3/20.0/25.0 vs OCR 63.6/32.0/42.6；Go 其余 14 条 full PR RP 42.5 vs OCR 39.2（领先），Go 整体落后 1.6pp 全部来自 lite。
  - C 的 1 条 lite PR（lvgl@e526b2a）：RP 57.1/57.1/57.1 vs OCR 41.4/66.7/51.1，lite 并非必然差。
- 机制：lite 跳过 Phase 1–4、只跑 Phase 5/6、固定 1 轮、禁用 `review.get_diff`；工具预算 `limits.toolBudget.lite`（5 文件/片约 48 calls）低于 `fullShard`（约 64 calls），`perFileCap` 6 vs `perFileCapFull` 10；探索计划为确定性 lite 计划。
- 可尝试修复：提高 lite 工具预算或让 lite 沿用 fullShard 预算；按语言/变更量调整触发（如 C++ 大 PR 不走 lite、或调 `minFiles`）；加强 lite 的确定性计划与 Phase 5 提示词；对照「lite 关 / lite 开」同配置多轮。
- 验证：同配置至少 3 轮（运行间波动约 2.5 Balanced 点），分别报告 lite 子集与全量的 P/R/B、未检视 hunk 比例、token 与耗时。
- 验收：lite 调整方案在 lite 子集与全量上的对照报告，以及是否保留/调整 auto 触发阈值的决定。
