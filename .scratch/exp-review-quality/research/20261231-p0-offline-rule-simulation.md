# P0 离线规则模拟：生产默认 vs P3 可读维护治理 vs 高可信分层（2026-12-31）

> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；复用已有官方 judge 结果与 audit verdict，**不重跑模型/judge**。
> 口径：三轮均值；AACR P/R/B=官方 finding 级匹配（B=2PR/(P+R)）；CRB 为 core profile candidate 级口径（candidate→finding 近似映射）。生产默认配置（当前代码默认 `confidence.min=0.5`、`genericReview.suppress.rules=[P3 可读性/可维护]`）：中文 tips/MCP 等效第 2 行，英文 reviews_en/stdout 等效第 3 行（`genericReview` 只作用于呈现层）；P0 方案把抑制放到所有通道。
> 说明：CRB 的 finding 数按 finding 对象计，P/F1/F2 为 candidate 级；H-Standard/H-Strict 需要 audit verdict（verified 排除约 5% 补漏未验证项）。

## 1. 场景对比（三轮均值）

| 场景 | AACR P/R/B | AACR findings/轮 | AACR hits/轮 | CRB core P/R/F1/F2 | CRB findings/轮 |
|---|---|---:|---:|---|---:|
| 基线 raw（评测口径 conf=0） | 32.9/38.1/35.3 | 836.0 | 274.7 | 22.1/74.5/34.1/50.6 | 578.3 |
| 生产默认 · tips/MCP（conf>=0.5 + 抑制P3可读维护） | 37.9/28.3/32.4 | 530.7 | 201.3 | 27.8/66.7/39.3/52.1 | 414.0 |
| 生产默认 · reviews_en/stdout（conf>=0.5，未抑制） | 33.3/35.2/34.2 | 763.0 | 253.7 | 23.3/72.6/35.2/51.0 | 539.0 |
| P0-A · 全通道抑制P3可读维护（conf>=0.5，同 tips 规则扩到 findings） | 37.9/28.3/32.4 | 530.7 | 201.3 | 27.8/66.7/39.3/52.1 | 414.0 |
| P0-A+ · 全通道抑制全部可读维护（conf>=0.5，敏感性） | 38.8/26.3/31.4 | 486.0 | 188.3 | 27.5/60.8/37.9/48.9 | 377.3 |
| 全通道 conf>=0.6 + 抑制P3可读维护 | 39.7/21.6/28.0 | 383.3 | 152.0 | 34.1/56.3/42.4/49.8 | 288.3 |
| P0-B · H-Standard（高可信扩展：P0–P2） | 42.9/15.5/22.8 | 263.3 | 113.0 | 39.9/43.7/41.7/42.9 | 185.0 |
| P0-C · H-Strict（高可信标签：P0–P1） | 45.7/7.3/12.6 | 116.7 | 53.3 | 59.4/18.6/28.3/21.5 | 55.7 |
| 敏感性 · H-Wide（P0–P3 + 仅排除P3可读维护） | 41.6/17.5/24.6 | 295.0 | 122.7 | 39.3/50.6/44.2/47.8 | 219.0 |

## 2. 相对当前生产默认的影响

- 生产默认 reviews_en/stdout → tips/MCP（仅呈现抑制生效）：AACR P +4.6 / B -1.8 / findings -232.3；CRB P +4.5 / F2 +1.1 / findings -125.0。
- 生产默认 reviews_en/stdout → P0-A 全通道抑制P3可读维护（conf0.5 不变）：AACR P +4.6 / B -1.8 / findings -232.3；CRB P +4.5 / F2 +1.1 / findings -125.0。
- P0-A → P0-A+ 全通道抑制全部可读维护（敏感性）：AACR P +0.9 / B -1.0 / findings -44.7；CRB P -0.3 / F2 -3.2 / findings -36.7。
- P0-A → 全通道 conf>=0.6 + 抑制P3可读维护：AACR P +1.8 / B -4.4 / findings -147.4；CRB P +6.3 / F2 -2.3 / findings -125.7。
- P0-A → H-Standard 高可信扩展（conf0.6+verified+none+非可读+P0–P2）：AACR P +5.0 / B -9.6 / findings -267.4；CRB P +12.1 / F2 -9.2 / findings -229.0。
- P0-A → H-Strict 高可信标签（P0–P1）：AACR P +7.8 / B -19.8 / findings -414.0；CRB P +31.6 / F2 -30.6 / findings -358.3。
- P0-A → H-Wide（P0–P3，仅排除P3可读维护）：AACR P +3.7 / B -7.8 / findings -235.7；CRB P +11.5 / F2 -4.3 / findings -195.0。

## 3. 分语言输出（三轮均值，P 与 findings/轮）

| 场景 | 集 | 语言 P / findings/轮 |
|---|---|---|
| 生产默认 tips/MCP | AACR | c:35.6/66.3, cpp:32.5/101.7, csharp:59.3/10.0, go:46.7/62.3, java:32.9/66.0, javascript:45.8/37.0, php:57.2/12.7, python:36.3/66.7, rust:28.6/18.7, typescript:39.3/89.3 |
| 生产默认 tips/MCP | CRB | go:33.6/58.3, java:25.7/63.3, python:21.3/82.7, typescript:32.4/109.3, ruby:27.4/100.3 |
| P0-A 全通道抑制P3可读维护 | AACR | c:35.6/66.3, cpp:32.5/101.7, csharp:59.3/10.0, go:46.7/62.3, java:32.9/66.0, javascript:45.8/37.0, php:57.2/12.7, python:36.3/66.7, rust:28.6/18.7, typescript:39.3/89.3 |
| P0-A 全通道抑制P3可读维护 | CRB | go:33.6/58.3, java:25.7/63.3, python:21.3/82.7, typescript:32.4/109.3, ruby:27.4/100.3 |
| H-Standard | AACR | c:40.4/33.0, cpp:37.1/47.7, csharp:68.9/4.3, go:46.0/33.0, java:40.3/27.7, javascript:51.8/20.0, php:76.7/4.0, python:48.7/37.0, rust:26.9/8.7, typescript:39.7/48.0 |
| H-Standard | CRB | go:44.2/28.7, java:40.9/17.0, python:32.6/32.3, typescript:45.2/60.0, ruby:37.3/47.0 |
| H-Strict | AACR | c:42.7/20.3, cpp:37.5/24.0, csharp:33.3/1.3, go:51.1/14.3, java:51.3/11.0, javascript:44.4/5.3, php:100.0/2.3, python:61.3/15.3, rust:12.2/4.7, typescript:40.6/18.0 |
| H-Strict | CRB | go:60.3/8.3, java:65.0/6.7, python:56.5/9.0, typescript:62.1/19.7, ruby:54.9/12.0 |

## 4. 逐轮稳定性（P/B 或 P/F2）

| 场景 | AACR r1 P/B | AACR r2 P/B | AACR r3 P/B | CRB r1 P/F2 | CRB r2 P/F2 | CRB r3 P/F2 |
|---|---|---|---|---|---|---|
| 基线 raw（评测口径 conf=0） | 32.8/35.1 | 34.1/36.6 | 31.7/34.1 | 22.0/50.5 | 20.6/46.9 | 23.9/54.4 |
| 生产默认 · tips/MCP（conf>=0.5 + 抑制P3可读维护） | 37.8/31.9 | 39.0/33.6 | 37.0/31.8 | 28.2/52.9 | 26.2/48.7 | 29.1/54.7 |
| 生产默认 · reviews_en/stdout（conf>=0.5，未抑制） | 33.3/34.2 | 34.3/35.4 | 32.1/33.0 | 23.8/51.8 | 21.4/47.3 | 24.5/53.8 |
| P0-A · 全通道抑制P3可读维护（conf>=0.5，同 tips 规则扩到 findings） | 37.8/31.9 | 39.0/33.6 | 37.0/31.8 | 28.2/52.9 | 26.2/48.7 | 29.1/54.7 |
| P0-A+ · 全通道抑制全部可读维护（conf>=0.5，敏感性） | 38.6/31.1 | 40.0/31.9 | 37.7/31.1 | 28.1/50.3 | 26.9/47.2 | 27.6/49.3 |
| 全通道 conf>=0.6 + 抑制P3可读维护 | 40.5/28.0 | 39.3/27.6 | 39.2/28.4 | 33.7/49.7 | 32.9/46.1 | 35.5/53.6 |
| P0-B · H-Standard（高可信扩展：P0–P2） | 44.1/23.1 | 40.9/21.2 | 43.6/24.1 | 40.0/43.4 | 39.5/40.3 | 40.3/44.9 |
| P0-C · H-Strict（高可信标签：P0–P1） | 43.7/12.2 | 46.2/12.8 | 47.4/12.7 | 54.5/21.8 | 67.4/22.9 | 56.2/19.9 |
| 敏感性 · H-Wide（P0–P3 + 仅排除P3可读维护） | 42.1/24.6 | 41.0/23.8 | 41.7/25.4 | 37.9/46.5 | 39.4/45.1 | 40.7/51.9 |

## 5. 结论

- 生产默认的通道差异：当前 `genericReview.suppress` 只在 tips/MCP 生效，`reviews_en/stdout` 仍保留 P3 可读/可维护；若生产用户读的是后者，看到的就是第 3 行（conf>=0.5 未抑制），误报会明显更重要。
- **通道结论**：当前生产默认的 tips/MCP 已抑制 P3 可读/可维护，而 reviews_en/stdout 没有；因此 P0-A 对 tips/MCP 输出没有变化，只对英文 findings/stdout 生效：AACR P +4.6pp、输出 −232.3 条/轮（763→531，−30%）；CRB P +4.5pp、F2 +1.1pp、输出 −125.0 条/轮（539→414，−23%）。若生产误报投诉来自 tips/MCP，P0-A 不会直接缓解，需要看 H-Standard/H-Strict 或更高阈值。
- P0-A+（全通道抑制**全部**可读/可维护，而不只 P3）相对 P0-A 的增益很小（AACR P +0.9、B −1.0、−44.7 条/轮；CRB P −0.3、F2 −3.2），不建议扩大到全部可读/可维护。
- P0-B H-Standard 输出量约为 `conf0.6` 的一半，AACR P 仍 <50%，只能做“主列表/高可信扩展”候选；P0-C H-Strict 更严格但量少且召回低。**不要把 H-Strict/H-Standard 直接替代全部输出**；在暂未拿到生产误报样本前，也不要把默认 confidence 从 0.5 直接改成 0.6。
- 语言分层显示：AACR Rust/C++/TS 等语言在 P3 可读维护抑制后仍低于 H-Standard 平均水平；H-Standard/H-Strict 的绝对 P 在语言间波动大，语言继续作为监控维度，不按小样本语言单独设阈值。
- 离线近似口径，不重跑模型/judge；生产最终决策仍需生产误报样本或灰度反馈。
