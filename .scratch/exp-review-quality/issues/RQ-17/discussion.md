# RQ-17 讨论

## 2026-12-28 · C++ 提示词消融：OCR 规则同步 + P 档范围口径 broad vs neutral

- 用户决策：同步 OCR 的 C++ 规则完善中文清单；放宽 P 档意见范围口径，去掉“不要报测试缺失、文档/注释/命名/格式类建议”等限制；只补跑 C++；先按 broad（正面列举允许类别）跑一轮，用户指出意见膨胀后改为 neutral（只去掉禁止、不正面列举、不鼓励某一类）再跑一轮。
- 配置：均以 `configs/aacr-v21-precision-coverage-repair-dsv41.jsonc` 为底（repair 开启、precision、选择层 enforce 空阈值），只改 `priorityExperiment`：
  - `configs/aacr-v21-precision-cpp-prompt-dsv41.jsonc` → `precision-broad-scope`
  - `configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc` → `precision-neutral-scope`
- 数据集：`work/aacr/datasets/aacr_bench_v2_1_cpp.jsonl`（24 C++ PR / 180 GT，由 v2.1 runnable 按 `project_main_language=C++` 过滤）。
- 结果（judge deepseek-v4-pro 单轮，C++ 24 PR）：
  - 12-27 默认：106 条 / 28 命中 / 30 GT，26.4/16.7/20.4。
  - 12-28 补漏：131 条 / 35 命中 / 38 GT，26.7/21.1/23.6。
  - round1 broad：253 条 / 64 命中 / 71 GT，25.3/39.4/30.8；token 27.73M、均时 343.9s；P3 155 条（补漏 35）、可读性 58 条（补漏 2）、可维护 79 条（补漏 39），建议关键词 118 条（补漏 45）。
  - round2 neutral：205 条 / 60 命中 / 65 GT，29.3/36.1/32.3；token 25.94M、均时 306.1s；P3 106 条、可读性 25 条、可维护 75 条，建议关键词 90 条。
  - OCR：158 条 / 45 命中 / 55 GT，28.5/30.6/29.5。
- 结论：broad 显著抬高召回（R +18.3）但意见量膨胀、P 下降 1.4；neutral 只去禁止不列举，P 回升到 29.3（比 broad +4.0、比补漏 +2.6、比 OCR +0.8），召回仍保持 36.1（比补漏 +15.0、比 OCR +5.5），B 32.3 为当前最高（比补漏 +8.7、比 OCR +2.8、比 broad +1.5）。单轮且 C++ 子集仅 180 GT，存在运行间波动（全量估计 ±2.5 B），需复测/全量验证。
- 执行备注：round1 的 `ClickHouse@40a4654` 因运行中修改源码触发 CLI 产物新鲜度检查失败一次（2.7s），touch `dist/cli/main.js` mtime 后单独重跑成功；round2 无失败。验证：typecheck/build/replay 6/6、相关测试 154 条通过、最终全量包测试 156 文件 / 1784 通过 / 1 skipped；默认路径字节未变。
- 归档：`bench/reviewAgent-bench/results/2026-12-28-aacr-v21-cpp-prompt-ablation/`；分析脚本与 JSON：`research/20261228-aacr-v21-cpp-prompt-ablation.{py,json}`。
- 后续：验证其他语言是否受益/回退（当前只补跑 C++）；决定是否将 neutral 范围口径与 OCR 同步 C++ 清单转为默认；lite / 工具调用限制 / 工具读取限制留待后续分析。

## 2026-12-28 · 转正为默认

- 用户决策：将 neutral 措辞 + OCR 同步 C++ 清单设为默认。
- 实现：`DEFAULT_LIMITS.priorityExperiment` 与 `DEFAULT_CONFIG_TEMPLATE` / `PiAgent.example.jsonc` 的缺省值改为 `precision-neutral-scope`（等价 phase6-refute-ranked-precision 的阶段六/选择层，同时启用 neutral P 档范围句、MR 中性前言与同步 OCR 的中文 C++ 清单）；`LANGUAGE_RULE_TEXTS.cpp` 直接切换为同步 OCR 版（`CPP_OCR_SYNC_RULE_TEXT` 为同一文本别名）；旧取值 `phase6-refute-ranked-precision` / `none` 保留可回滚，回放 lane 仍固定 `none` 且关闭语言规则，trace 不受影响。
- 验证：`pnpm typecheck`、`pnpm build:dist`、`pnpm test:replay` 6/6；全量 review-pi 测试 156 文件 / 1784 通过 / 1 skipped；`config init` 生成的默认配置含 `"priorityExperiment": "precision-neutral-scope"`。ADR-0157 已追加 2026-12-28 修订。

## 2026-12-29 · 多语言 OCR 清单同步、全量稳定性、repair 对照与 CRB 验证

- 用户决策与执行范围：先同步 TS/Python/Rust 并各跑语言子集，再同步 Go/Java 后补齐 Go/C/Java/JavaScript/PHP/C#，拼齐全量 139 PR；随后完整 139 PR 再跑两轮（第 2 次用于稳定性），再跑 CRB，最后补一轮 neutral 关闭 repair 的 139 PR 对照；全程并发 5（遇 OOM 按「等 5 分钟并发降 1」规则，实际未触发）。
- 实现：提交 `0586a10` 同步 TS/Python/Go/Java 中文清单到 OCR 对应规则并新增 Rust（`.rs`，prompt-only）；C 复用 `cpp` 清单，JS 复用 `typescript` 清单，PHP/C# 暂无语言规则。配置模板新增 `configs/aacr-v21-precision-cpp-prompt-neutral-norepair-dsv41.jsonc`（仅 `coverage.repair.enabled=false`）与 `configs/crb-precision-neutral-dsv41.jsonc`（neutral 配置 + CRB 口径放宽大 MR 护栏）。
- 全量 AACR v2.1（139 PR / 805 GT，neutral + repair 开启，judge `deepseek-v4-pro` 单轮）：
  - 10 语言拼接：889 条 / 290 命中 / 覆盖 319 GT，P 32.63 / R 39.63 / B **35.78**（token 104.42M，均时 226.3s）。
  - 完整单轮第 1 次：904 / 287 / 312，31.75 / 38.76 / B **34.90**（token 106.71M，均时 217.4s）。
  - 完整单轮第 2 次：867 / 279 / 311，32.18 / 38.63 / B **35.11**（token 108.58M，均时 186.7s）。
  - 三次 B 极差 0.9，完整两轮差 0.2；逐 PR 生成数相同 43/139、命中相同 70/139、覆盖相同 69/139，聚合稳定但单 PR 波动明显。
  - 对照同集合 OCR 32.73/33.29/33.01（189.79M token）：neutral 三次 B +1.9 ~ +2.8，token 约为 OCR 的 55%–57%。
- repair 对照（neutral 配置）：关闭 repair 814 / 251 / 279，30.84 / 34.66 / **32.64**（104.25M，均时 179.9s）；repair 开（第 2 次）35.11，相对关 B +2.47（P +1.34 / R +3.97），意见 +53、命中 +28、覆盖 +32，token +4.2%。
- 分语言拼接：C++ 29.3/36.1/32.3（+8.7 vs 补漏，+2.8 vs OCR）、TS 32.8/39.6/35.9（+5.2，−1.9）、Rust 28.6/50.0/36.4（+4.0，−0.4）、Python 31.0/52.9/39.1（0.0，−3.7）、Go 36.8/42.7/39.5（−2.7，−0.3）、C 32.7/37.0/34.7（+3.5，+4.9）、Java 29.9/36.3/32.8（−0.6，+11.2）、JavaScript 36.4/36.7/36.5（+3.0，+2.9）、PHP 45.0/36.0/40.0（+0.9，+11.4）、C# 56.2/39.1/46.2（+12.8，+17.6）。
- 离线过滤复核（拼接 889 条不重跑 judge）：仅 `dropReasonCodes=["style_nit"]` 为 B 36.0（+0.2，噪声内）；`confidence.min=0.5` 35.6、`minSalience>=0.3` 35.0、丢 P3 31.7、丢可维护/可读 33.2、`maxPerPr=10` 34.8、丢建议关键词 29.3；保持缺省不过滤。
- CRB offline 50 PR（neutral 配置 + CRB 护栏放宽，repair 开，`deepseek-v4-pro` 单判官）：501 findings，44.90M token，均时 200s；strict 21.8/68.3/F2 47.9、core 23.3/65.2/F2 47.9、all 24.8/64.7/F2 49.0；对 12-19 precision 基线（strict 50.9 / core 50.2 / all 48.9）strict −3.0 / core −2.3 / all +0.1，召回升、精确率降；基线为旧代码口径，非单变量对照。
- 执行备注：修改源码期间 Python 子集 7 个 PR 因 CLI 产物过期校验失败，重建 dist 后补跑全部成功（18/18）；AACR full / norepair 均 138 ok + 1 skipped（`dotnet__aspnetcore@2f372e8`，`no-reviewable-files`），0 失败。
- 验证：`pnpm typecheck` 通过；`pnpm --filter @baize/review-pi test` 156 文件 / 1785 passed / 1 skipped；`pnpm test:replay` 6/6 PASS。
- 归档：AACR `bench/reviewAgent-bench/results/2026-12-29-aacr-v21-neutral-language-full/`（report + summary + 3 份 metrics）；CRB `bench/reviewAgent-bench/results/2026-12-29-crb-precision-neutral/`（report + summary + evaluations）；README 历史表与配置表已更新；ADR-0118 / ADR-0157 已追加 2026-12-29 修订。
- 结论：neutral + 多语言清单在 AACR 全量上相对 12-28 补漏稳定提升（B 34.9–35.1 / 拼接 35.8 vs 32.5），且显著优于 OCR（33.0），repair 仍划算；CRB 上召回升精确率降，strict/core F2 较旧基线回退；RQ-17 验收完成。

## 2026-12-29 · 生产默认降噪：confidence.min=0.55 + 抑制 P3 可读性/可维护

- 背景：用户指出生产环境下 neutral 默认生成大量误报（AACR r2 平均 6.24 条/PR，P3 占 44.7%，P3 可读性/可维护占比较高），难以接受；讨论后选择以“生产降噪默认”替代“AACR B 最优默认”。
- 用户决策：先把生产默认值改为 `limits.confidence.min=0.55` + `limits.genericReview.suppress.rules=[{severities:["P3"],categories:["可读性","可维护"]}]`（含中文别名「可维护性」按「可维护」匹配）。
- 实现：
  - `packages/review-pi/src/shared/config-limits.ts`：`DEFAULT_LIMITS.confidence.min` 0→0.55；`genericReview.suppress.rules` 缺省改为 P3 可读性/可维护规则。
  - `packages/review-pi/src/shared/config.ts` 与 `PiAgent.example.jsonc`：`config init` 模板与示例同步更新（逐字节同源）。
  - `packages/review-pi/src/shared/generic-review-policy.ts`：已知中文别名「可维护性」按 canonical「可维护」匹配。
  - 测试：更新 `config.test.ts`、`config.process.test.ts`、`generic-review-policy.test.ts`、`refute-selection.test.ts`、`review-run.test.ts`；进程烟测 fixture 显式钉 `confidence.min=0` + 空抑制规则以保留既有输出断言（`bin.process.test.ts`）。
  - 文档：ADR-0140、ADR-0157 追加 2026-12-29 修订；CONTEXT.md 更新默认值与生效面说明。
- 离线效果（不重跑 judge）：
  - AACR neutral r2：867→458 条（P 32.2→40.0 / R 38.6→25.7 / B 35.1→31.3）；r1 904→480 条（P 38.5 / R 25.3 / B 30.6）；10 语言拼接 889→479 条（P 40.3 / R 26.7 / B 32.1）。CRB neutral 50 PR：501→303 条，core F2 47.9→51.7、strict 52.7、all 50.3（近似映射离线复算）。
  - 与旧生产默认（12-27，535 条 / P 36.1 / R 26.3 / B 30.5）相比意见更少、P 更高、B 略高。
- 生效面：`confidence.min` 由 findingSelection 执行（enforce 下移出 `reviews_all`）；P3 类别抑制为呈现层（中文 tips / MCP），`reviews_all` / stdout 保留全量，规则 Skill 豁免。评测/召回口径可显式设 `confidence.min: 0` 与 `genericReview.suppress.rules: []` 恢复。
- 验证：`pnpm typecheck` 通过；`pnpm --filter @baize/review-pi test` 156 文件 / 1786 passed / 1 skipped；`pnpm build:dist` + `pnpm test:replay` 6/6 PASS。

## 2026-12-29 · CRB style_nit+confidence 0.55 实测、离线过滤与 OCR token 分析归档

- 用户决策：在 CRB neutral 上实际验证 `findingSelection.dropReasonCodes=["style_nit"]` + `confidence.min=0.55`，并离线分析不同过滤条件；随后分析 AACR/CRB 过滤效果与两次 OCR token 下降机制。
- 实际 CRB 验证（新建模板 `bench/reviewAgent-bench/configs/crb-precision-neutral-style-nit-conf055-dsv41.jsonc`，在 neutral 基础上仅加上述两项过滤；50 PR 全成功）：
  - 335 findings，46.27M token，均时 197s。
  - 官方判分 `deepseek-v4-pro`：strict 30.7/67.6/F1 42.2/F2 54.5（TP94/FP212/FN45）；core 32.3/63.9/F1 42.9/F2 53.4（TP101/FP212/FN57）；all 33.1/60.7/F1 42.9/F2 52.0（TP105/FP212/FN68）。
  - 相对 CRB neutral 基线（strict/core/all F2 47.9/47.9/49.0）：strict +6.6 / core +5.5 / all +3.0；离线近似复算预测 strict 52.4 / core 52.0 / all 51.1，方向一致且实际更高（TP 更高，FP 基本一致）。
  - 归档：`bench/reviewAgent-bench/results/2026-12-29-crb-precision-neutral-style-nit-conf055/`（report、summary、evaluations）；README 结果/历史/配置表已更新。
- 离线过滤分析（不重跑 judge）：`.scratch/exp-review-quality/research/20261229-crb-neutral-filter-analysis.{py,json,md}`。CRB 单参数 `conf>=0.55` core F2 +2.2、丢 `style_nit` +2.1、丢 `style_nit+duplicate_root_cause` +2.8；AACR 拼接 `conf>=0.55` B 35.8→33.8（-2.0）、丢 `style_nit` +0.2；后续用户要求的生产默认 `confidence.min=0.55` + P3 可读性/可维护抑制在 AACR r2 为 867→458 条 / P40.0 / R25.7 / B31.3，CRB 离线 core F2 51.7（见上一节）。
- `confidence.min=0.6` 对照（AACR neutral 离线）：拼接 554 条 / P37.0 / R28.2 / B32.0；完整 r1 570 条 / 30.9，r2 562 条 / 32.7；比 0.55 进一步减量但 B 更低。
- OCR token 分析：
  - `.scratch/exp-review-quality/research/20261229-ocr-token-ratio-analysis.md`：旧 108 口径 review-pi/OCR token 比 31.0%，新 139 口径 56.2%；交集 106 PR 上 review-pi +4.4%、OCR -39.4%，约 90% 来自 OCR 自身变化，新增 33 PR 仅 +2.7pp。
  - `.scratch/exp-review-quality/research/20261229-ocr-token-mechanism.md`：OCR v1.13.10→manifest v1.15.3（归档目录旧称 v1.14.13，当前 npm v1.15.4）token -39.4%；约 65% 来自工具轮次减少、35% 来自单次上下文变小（evidence checkpoint、planning 默认关、证据分组；file_read/search 字节上限与压缩预算修复）。
  - 机制评估结论：review-pi 优先考虑 Evidence Checkpoint、长行匹配居中窗口、空搜索熔断；不需要照搬 OCR 的 256KB 结果上限与全局检索上限（ADR-0116 曾证明全局检索预算伤召回）。
