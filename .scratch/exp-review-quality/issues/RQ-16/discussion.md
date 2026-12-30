# RQ-16 讨论

## 2026-12-28 · 初始立项（来自 v2.1 语言对比分析）

- 来源：2026-12-28 AACR v2.1 可运行集（139 PR / 805 GT）语言对比分析，报告 `research/20261228-aacr-v21-language-vs-ocr-lite.md`。
- 证据：Python RP 32.8/31.4/32.1 vs OCR 42.6/42.9/42.8（B −10.7）；JavaScript 36.4/20.0/25.8 vs 32.3/35.0/33.6（−7.8）；TypeScript 36.0/28.8/32.0 vs 34.0/42.4/37.8（−5.8）。三者均无 lite PR。
- 现象：TS/JS 精准率不低于 OCR，差距几乎全在召回；Python P、R 都低。历史上 TS 在旧 108 也落后（−11.6），Python/JS 在旧 108 分别为 +0.3 / +2.4。
- 待办：见 ticket.md。

## 2026-12-30 · 官方 flash 三轮分语言对比 OCR 更新

- 归档：`bench/reviewAgent-bench/results/2026-12-30-aacr-v21-official-flash-3rounds/`；下图为三轮不过滤均值 vs OCR v1.14.13（历史网关模型、不跳测试）：
- 胜出：csharp +11.6pp（P 48.9/R 34.8/B 40.2 vs 41.7/21.7/28.6）、php +10.1pp（38.7 vs 28.6）、java +7.4pp（29.0 vs 21.6）、c +6.2pp（35.9 vs 29.7）、javascript +3.8pp（37.4 vs 33.6；12-28 曾落后 −7.8pp，已翻正）。
- 接近/落后：cpp −0.5pp（29.0 vs 29.5）、go −1.2pp（38.6 vs 39.9）；typescript −3.0pp（P 33.3 / R 36.5 vs OCR 34.0 / 42.4，差距仍在召回）、python −4.4pp（P 30.8 / R 51.0 vs OCR 42.6 / 42.9，召回反超但精确率低 11.8pp）、rust −9.9pp（P 19.9 / R 42.4 vs OCR 33.3 / 40.9，精确率低 13.4pp）。
- 成本：所有语言 tokens / tools / 耗时均低于 OCR；token 占比 30%（javascript）–84%（python），rust 71%，其余 33–54%。
- 稳定性：typescript / java / cpp 最稳；python、typescript 三轮 B 波动小；rust、csharp 波动最大（且小样本）。后续优先级仍为 ts/python/rust 的召回与精确率短板。
