# RQ-18（上下文）工具输出长行/检索窗口边界修复与 AACR 验证

- 来源：2026-12-29 AACR 最新三轮 session 上下文分析（`research/20261229-aacr-context-sessions-ocr-compression.md`）。
- 证据：
  - r1 `timescale__timescaledb@f84194c` 单任务 Deep Reasoning 35 请求 / 119 次工具调用，上下文升至 240k token（占 r1 总 token 5.5%）；r2 max 128.7k；当前 200k 缺省下该离群会触发本地 fail fast/clamp。
  - r2 main 请求消息字符构成：tool 56.5% / user 28.9% / assistant 7.5% / system 7.1%；工具结果 16.19M 字符，`get_file` 占 72.8%。
  - `get_file` 无单行字符上限（单行超 8k 预算会整体丢失）；`search_code` 命中行固定取前 200 字符，不含靠后命中。
- 本轮待办（按 2026-12-29 用户指令）：
  1. 修复 OCR 对照中的「工具输出边界」第 1 项：`review.get_file` 单行上限 + `review.search_code` 命中附近窗口。
  2. 在 AACR v2.1 默认集（139 PR / 805 GT）跑一轮完整生成 + 判分，观察上下文/工具轮次/token 与 P/R/B 效果。
- 后续（不在本轮）：Evidence checkpoint / 工具轮次软收敛；VerificationPack 预算；三区记忆压缩作为离群保护；cacheBreak 跨会话误报修复。
- 2026-12-29 工具设计遗留问题已拆分归档并跟踪：RQ-19（轮次软收敛/checkpoint/压缩）、RQ-20（get_file 导航与重复读取）、RQ-21（search_code 上下文/分页/空结果）、RQ-22（符号工具语言覆盖）、RQ-23（VerificationPack 与验证预算）、RQ-24（cacheBreak 跨会话误报）。
- 2026-12-29 实施与验证结果（DONE）：
  - 修复 1 已实现（提交 `8bce38e`）：`get_file` 单行 2048 上限、`search_code` 命中附近 200 字符窗口；全量测试 1795 通过 / typecheck / build / replay 6/6。
  - AACR r3（139 PR / 805 GT，138 ok + 1 skipped + 0 failed）：P/R/B 32.1/38.6/35.1（873 findings，280 命中，311 GT），对照 r2 32.2/38.6/35.1（867/279/311，108.58M token、186.7s）；r3 token 106.86M（−1.59%）、工具调用 6,373（−4.38%）、工具结果字符 15.30M（−5.49%）、≥7,900 字符结果 416（−10.2%）。
  - 风险：r3 上下文尾部离群 `valkey-io__valkey@8b2137d` max 229,305（r2 同任务 124,275），≥120k 请求 48 vs 4；benchmark 用显式 `contextWindow:null`，生产 200k 默认下会触发 fail fast/clamp，转 RQ-19 跟进。
  - 归档：`bench/reviewAgent-bench/results/2026-12-29-aacr-v21-tool-window/`（report/summary/metrics），README 历史表已登记。
