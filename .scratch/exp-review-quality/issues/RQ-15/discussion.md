# RQ-15 讨论

## 2026-12-28 · 初始立项（来自 v2.1 大 C++ PR / lite 拆分分析）

- 来源：2026-12-28 v2.1 大 C++ PR / lite 拆分分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`、`research/20261228-hist108-cpp-vs-ocr.md`。
- 证据：FreeCAD@e596925（3 文件、725 变更行、21 GT）走 full 单遍；review-pi findings 0；audit `truncated=true`、`truncationReasons=["MODEL_MAX_TOKENS_REACHED"]`，7 个 hunk 全部 `output-truncated`。OCR 覆盖 10/21 GT（B 42.3），review-pi 0/21。
- 背景：v2.1 C++ 参考意见中 21 条落在 `output-truncated` hunk，全部集中在 6 条大 C++ PR。
- 待办：见 ticket.md。
