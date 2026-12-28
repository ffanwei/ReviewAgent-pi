# RQ-17（C++）同步 OCR 规则与放宽 P 档意见范围口径

- 来源：2026-12-28 C++ 与 OCR 差距分析（v2.1 C++ 24 PR / 180 GT，补漏轮 26.7/21.1/23.6 vs OCR 28.5/30.6/29.5，B −5.9）。
- 假设：现有中文 C++ 清单偏缺陷导向、且 P 档提示词禁止报告测试缺失/文档/注释/命名/格式类建议并强制“具体失败场景”，导致 C++ 召回低于 OCR（OCR 复用其 cpp.md / c.md 规则且没有同类禁令）。
- 已实现实验（2026-12-28）：
  - `priorityExperiment="precision-broad-scope"`：P 档范围句正面列举允许类别（含测试/文档/注释/命名/格式/可维护性/设计改进建议）并鼓励清单条目；启用 OCR 同步中文 C++ 清单（`CPP_OCR_SYNC_RULE_TEXT`，合并 cpp.md + c.md 条目，不拆 C/C++）。
  - `priorityExperiment="precision-neutral-scope"`：只去掉禁止与“必须有具体失败场景”的硬门槛，不正面列举、不鼓励某一类；使用同一份 OCR 同步清单与中性 MR 前言。
  - 两者均等价保留 `phase6-refute-ranked-precision` 的 Phase 6 反驳核验与选择层；默认 `SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS`、旧 `cpp` 清单、repo 模式与 balanced/recall 档逐字节不变。
- 验证：C++ 24 PR 单轮（deepseek-v4-pro）；`pnpm typecheck`、`pnpm build:dist`、`pnpm test:replay` 6/6、相关 5 个测试文件 154 条通过。
- 结果（见 `research/20261228-aacr-v21-cpp-prompt-ablation.*` 与 bench `results/2026-12-28-aacr-v21-cpp-prompt-ablation/`）：
  - round1 broad：253 条 / 64 命中 / 71 GT，P 25.3 / R 39.4 / B 30.8（P3 155 条、可读性 58 条，意见量膨胀但命中与覆盖大增）。
  - round2 neutral：205 条 / 60 命中 / 65 GT，P 29.3 / R 36.1 / B 32.3（相对补漏 P +2.6、R +15.0、B +8.7；相对 OCR P +0.8、R +5.5、B +2.8；相对 broad P +4.0、R −3.3、B +1.5）。
- 待办：是否转正为默认（需全量 v2.1 139 PR 验证其他语言不回退）；多轮复测确认运行间波动（RQ-13）；后续再分析 lite 模式 / 工具调用与读取上限（RQ-14/RQ-15）。
