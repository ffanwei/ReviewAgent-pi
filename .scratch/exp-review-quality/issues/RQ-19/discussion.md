# RQ-19 讨论

## 2026-12-29 · 初始立项（上下文成本与软收敛）

- 来源：RQ-18 工具设计分析归档；依据 `research/20261229-aacr-context-sessions-ocr-compression.md`。
- 现象：工具结果占 r2 主会话字符 56.5%，上下文随轮次单调膨胀（max/first p90 10.66×、max 23.99×）；r1 出现 240k 离群任务（119 次工具调用）。
- 现状：无压缩/摘要、无软检查点；`limits.retrieval` 三个护栏缺省全 0；硬预算耗尽后直接报 `TOOL_BUDGET_EXHAUSTED`（每轮约 6 任务）。
- 待办：见 ticket.md（Evidence checkpoint / 工具轮次软收敛、retrieval 软护栏、三区压缩离群保护）。
