# RQ-15（大 PR）单遍大文件输出截断（32768）导致零意见

- 来源：2026-12-28 v2.1 大 C++ PR / lite 拆分分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`、`research/20261228-hist108-cpp-vs-ocr.md`。
- 现象：FreeCAD@e596925（3 文件、725 变更行、21 GT）precision 档走 full 单遍（未分片），review-pi 输出 0 条意见；audit 显示 7 个 hunk 全为 `output-truncated`，`truncated=true`、`truncationReasons=["MODEL_MAX_TOKENS_REACHED"]`。同 PR OCR 生成 21 条、命中 8 条、覆盖 10/21 GT（B 42.3）。
- 背景：v2.1 参考意见中 C++ 有 21 条落在 `output-truncated` hunk（全部集中在 6 条大 C++ PR）；网关 `maxOutputTokens=32768`（`reviewer.maxOutputTokens=null` 时网关缺省）。
- 可尝试修复：单文件超大 hunk 拆块/分片（不切断 hunk 的前提下限制单请求 diff 体量）；截断时保留已产出的部分并续跑/分批输出；降低单请求输入或让输出预算可控；确认是否可调大 `reviewer.maxOutputTokens`；补检/重跑机制。
- 验证：在 FreeCAD@e596925 及同类 output-truncated 参考意见所在 PR 上复测，比较 findings 数、命中、output-truncated hunk 数、token。
- 验收：上述 PR 不再出现零意见/输出截断，或有明确的降级方案与说明。
