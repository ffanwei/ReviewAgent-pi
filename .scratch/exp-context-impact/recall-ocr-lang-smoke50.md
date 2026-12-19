# recall + OCR 全量语言清单 smoke50（2026-12-01）

- **假设**：`promptMode=recall` 放宽全局类型禁令后，再把 OCR 的 64 份语言/文件类型清单完整注入 Phase 5，可补 Rust/PHP/Svelte/Shell 与拼写/死代码/重复代码等缺口，提高 recall。
- **口径**：iterF91-108 前 50 条 / 321 GT；3 轮真实判官（deepseek-v4-pro）；同配置仅增加 `limits.languageRules`。
- **三组**：
  - `default`：`promptMode=default`，无语言清单；
  - `recall`：`promptMode=recall`，无语言清单；
  - `ocr-lang`：`promptMode=recall` + `languageRules.mr=true` + `profile=ocr`（64 份中文全量清单，digest `af23169b7f82`）。
- **复算**：`.scratch/exp-context-impact/analyze_ocr_lang_smoke50.py`

## 1. 结果

| 口径 | P | R | B | generated | hits | covered GT |
|---|---:|---:|---:|---:|---:|---:|
| default | **43.58** | 25.65 | 32.29 | 179 | 78.0 | 82.33 |
| recall | 33.64 | **36.24** | **34.89** | 324 | 109.0 | 116.33 |
| recall + OCR 全量语言 | 29.39 | 31.57 | 30.44 | 313 | 92.0 | 101.33 |
| Δ（ocr-lang − recall） | **−4.25pp** | **−4.67pp** | **−4.45pp** | −11 | −17 | −15.0 |

- 相对 `recall`，**P/R/B 全降**；相对 `default`，R +5.92pp 但 B **−1.85pp**。
- 不是“多报噪声导致 P 降”：`generated` 反而少 11 条，`hits` 少 17 条，说明完整清单把模型推向了**更保守/更少候选**，而不是更宽。
- 审计确认 50/50 条都在请求中出现 `<rules for=...>`，digest 与配置一致，不是未注入。

### tips 投影

| 口径 | P | R | B | generated | covered GT | dropped |
|---|---:|---:|---:|---:|---:|---:|
| recall | **40.38** | **28.76** | **33.59** | 213 | 92.33 | 111 |
| recall + OCR 全量语言 | 36.55 | 25.76 | 30.21 | 207 | 82.67 | 106 |
| Δ | −3.83pp | −3.00pp | −3.38pp | −6 | −9.7 | −5 |

## 2. GT 类型覆盖（any-round，多标签）

| 类型 | total | default | recall | ocr-lang | Δ（ocr−recall） |
|---|---:|---:|---:|---:|---:|
| other | 102 | 24 | 36 | 34 | −2 |
| error | 88 | 21 | 28 | 21 | **−7** |
| null | 81 | 20 | 28 | 23 | **−5** |
| maintainability | 36 | 5 | 11 | 11 | 0 |
| contract | 35 | 10 | 16 | 13 | −3 |
| style/doc | 34 | 10 | 14 | 10 | **−4** |
| perf | 30 | 5 | 10 | 9 | −1 |
| concurrency | 18 | 9 | 8 | 9 | +1 |
| resource | 16 | 5 | 5 | 6 | +1 |
| test | 14 | 4 | 7 | 7 | 0 |
| security | 9 | 1 | 3 | 3 | 0 |
| pre-existing | 2 | 0 | 1 | 1 | 0 |

- 损失集中在 error / null / contract / style；多个完整清单里的「精确优先 / 上下文不明确时保持沉默 / 不要报调用方已排除的边界」压过了 recall 模式。
- 增加的语言覆盖没有兑现：Rust 9→8、PHP 0→0、Svelte 1→1、Shell 0→0；`resource`/`concurrency` 各 +1 是唯一正项。

## 3. 按变更文件扩展名

| 扩展名 | total | default | recall | ocr-lang | Δ（ocr−recall） |
|---|---:|---:|---:|---:|---:|
| .ts | 67 | 12 | 22 | 19 | −3 |
| .js | 42 | 11 | 13 | 9 | **−4** |
| .py | 41 | 12 | 20 | 16 | **−4** |
| .java | 36 | 14 | 15 | 12 | −3 |
| .c | 33 | 10 | 10 | 13 | **+3** |
| .go | 26 | 9 | 14 | 15 | +1 |
| .rs | 24 | 9 | 9 | 8 | −1 |
| .cpp | 13 | 2 | 5 | 3 | −2 |
| .cs | 9 | 1 | 5 | 2 | −3 |
| .h | 6 | 0 | 1 | 1 | 0 |
| .jsx | 5 | 1 | 2 | 2 | 0 |
| .svelte | 5 | 0 | 1 | 1 | 0 |
| .tsx | 3 | 0 | 1 | 1 | 0 |
| .php | 3 | 1 | 0 | 0 | 0 |
| .yml | 2 | 1 | 0 | 1 | +1 |

- 主要损失在 TS/JS/Python/Java/C#；C 有 +3（缓冲区/内存类），Go +1，但不足以抵消。
- Rust/PHP 没有因为补了 `rust.md` / `php.md` 而提升；PHP 甚至仍为 0。

## 4. 逐条增益/损失

- 新增覆盖 19 条、丢失 35 条。
- 新增里确实有清单型收益：
  - TS 重复逻辑抽公共函数（`handleEnable`）；
  - React Hooks 适用范围（`GetTooltip` 非组件调用 `useTheme`）；
  - 重复代码（gofr `Connect` / `retryConnect`）；
  - C 缓冲区/内存释放（lvgl `lv_xml_style.c`）；
  - 测试并行执行（node `test-repl-custom-eval`）。
- 丢失里主要是 error/null/contract 与原有 recall 已抓到的项：
  - `child.on('error')` 缺失；
  - JSDoc 类型签名不一致；
  - `isFalsy(null)` 逻辑；
  - XML schema 重命名后 parser 未同步；
  - C# 边界/浮点/缓存增长类。
- 这说明完整 OCR 清单并非“只增加风格噪声”，而是**改变了候选生成策略**，把一部分真实缺陷也压掉了。

## 5. 解释

1. OCR 的完整文档大量出现“Favor precision over recall”“when context is unclear, stay silent”“do not report …”这类约束；它们与 recall 模式的方向相反。
2. 64 份文档明显更长，Phase 5 的注意力从 diff 证据转向逐条覆盖清单；但清单覆盖面变大后，模型反而更谨慎。
3. OCR 的语言清单是给 OCR 自己的 agent/工具链写的（`file_read` / `code_search`、整文件阅读、分组），与我们的 diff 锚点 + 工具模型不完全匹配；原样搬运会带来行为差异。
4. 之前 121 条归因中，严格清单缺口只有 25 条（20.7%），且其中 13 条是 `not-reached`；本次结果与“清单不是主杠杆”的判断一致。

## 6. 决定

- **不采用 OCR 全量语言清单作为 recall 模式的一部分**；`profile=ocr` 仅保留为 opt-in 实验面，默认仍 `defect`。
- 不再继续在“把 OCR 清单搬全”上投入；如后续要做，只考虑**从 OCR 摘取少量缺陷型增量**（重复代码、死代码、Hooks 适用范围、C 缓冲区），并保留 recall 的全局措辞，不能原样注入整份文档。
- **继续 C14（大 MR 边界 / hunk 覆盖）**：本次负结果再次说明剩余 OCR 差距不是提示词类型，而是大 MR 的候选到达与覆盖。
- 若要做 C-15b，建议只对 `defect` 清单增量 4 类条目，smoke50 预期收益上限约 +1–2pp；优先级低于 C14。

## 7. 限制

- 50 条 smoke，单次生成、3 轮判官；<1pp 的 B 差异不应过度解读。
- 本次只测“recall + 全量 OCR 清单”，没有单独测“默认提示 + 全量 OCR 清单”，因此不能把全部差异归因于清单；但 generated/hits 同时下降，方向明确。
- OCR 文档翻译保留原文的 tool 名称（`file_read` / `code_search`），与我们的 `review.get_file` / `review.search_code` 不完全一致；这可能是负结果的一部分，但不改变“全量清单不划算”的结论。
- 结果目录：`evaluation/results/iterF91-108/reviewpi/20261201-recall-ocr-lang-smoke50`；配置 `~/.PiAgent/benchmark-aacr-v2-recall-ocr-lang-50.json`。
