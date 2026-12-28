# RQ-14 讨论

## 2026-12-28 · 初始立项（来自 v2.1 语言与 lite 拆分分析）

- 来源：2026-12-28 AACR v2.1 可运行集（139 PR / 805 GT）语言与 lite 拆分分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`。
- 现象：139 个 PR 只有 6 个走 lite（触发 `dispatchFiles > 20`）：3 C++、2 Go、1 C。lite 组 RP 29.7/30.8/30.2 vs OCR 35.4/42.3/38.6（B −8.4pp）；full 组 133 PR RP 30.5 vs OCR 32.4（B −1.9pp）。
- C++ 3 条 lite 大 PR（3eee886 31 文件 / a050e42 35 / eb761fd 25）RP 13.2/21.9/16.4 vs OCR 23.1/34.4/27.6（B −11.2pp）；6 条大 C++ PR 中另 3 条走 full 更差（B −20.6pp，见 RQ-15 与 RQ-10 discussion），所以 lite 只解释一半。
- Go 2 条 lite PR RP 33.3/20.0/25.0 vs OCR 63.6/32.0/42.6；Go 其余 14 条 full PR RP 42.5 vs OCR 39.2，整体落后 1.6pp 全部来自 lite。
- C 的 lite PR（lvgl@e526b2a）RP 57.1 vs OCR 51.1，反而领先。
- 机制：lite 跳过 Phase 1–4、固定 1 轮、工具预算更小（lite 约 48 calls/片、perFileCap 6 vs fullShard 约 64、10），分片普遍 TOOL_BUDGET_EXHAUSTED。
- 待办：见 ticket.md。
