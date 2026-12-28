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
