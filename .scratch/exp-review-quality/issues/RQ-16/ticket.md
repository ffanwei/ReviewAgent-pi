# RQ-16（语言）Python / TypeScript / JavaScript 召回差距

- 来源：2026-12-28 AACR v2.1 可运行集（139 PR / 805 GT）语言对比分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`；历史 108 对照 `research/20261228-hist108-language-repair-ocr.md`。
- 证据（v2.1 可运行集，review-pi 12-27 precision 默认档 vs OCR v1.14.13，P/R/B）：
  - Python（18 PR / 70 GT）：RP 32.8/31.4/32.1 vs OCR 42.6/42.9/42.8（B −10.7；P −9.8、R −11.5）。
  - JavaScript（8 PR / 60 GT）：RP 36.4/20.0/25.8 vs OCR 32.3/35.0/33.6（B −7.8；P +4.1、R −15.0）。
  - TypeScript（19 PR / 139 GT）：RP 36.0/28.8/32.0 vs OCR 34.0/42.4/37.8（B −5.8；P +2.0、R −13.6）。
  - 三种语言均无 lite PR，差距与 lite 无关；C++ 另有专门的大 PR 问题（RQ-14/RQ-15），Go 的落后来自 2 条 lite PR（RQ-14）。
- 历史对照（旧 108，旧构建）：TS −11.6 B、Python +0.3、JS +2.4；TS 在两套数据上都落后，Python/JS 只在 v2.1 落后。
- 待分析：按语言拆「文件未被检视 / 同行未覆盖 / 未命中」的召回欠账；对照 OCR 命中的参考意见类型（设计/健壮性、测试、软建议）与 precision 档取舍；检查 TS/JS 与 Python 的检视提示词与规则覆盖。
- 验证：每个方案至少 3 轮（运行间波动约 2.5 Balanced 点），按语言报告 P/R/B 与 GT 覆盖，同时检查其他语言不回退。
- 验收：上述语言的 B 差距缩小或追平的对照报告；若无法缩小，说明根因与取舍依据。
