# RQ-16 讨论

## 2026-12-28 · 初始立项（来自 v2.1 语言对比分析）

- 来源：2026-12-28 AACR v2.1 可运行集（139 PR / 805 GT）语言对比分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`。
- 证据：Python RP 32.8/31.4/32.1 vs OCR 42.6/42.9/42.8（B −10.7）；JavaScript 36.4/20.0/25.8 vs 32.3/35.0/33.6（−7.8）；TypeScript 36.0/28.8/32.0 vs 34.0/42.4/37.8（−5.8）。三者均无 lite PR。
- 现象：TS/JS 精准率不低于 OCR，差距几乎全在召回；Python P、R 都低。历史上 TS 在旧 108 也落后（−11.6），Python/JS 在旧 108 分别为 +0.3 / +2.4。
- 待办：见 ticket.md。
