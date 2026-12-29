# RQ-22（工具）符号/调用链工具语言覆盖（Rust/C#/PHP 等）

- 来源：2026-12-29 RQ-18 工具设计分析；工具 schema 与 r2 调用分布。
- 证据：
  - `review.get_symbol` / `review.find_references` / `review.get_call_chain` 描述明确只支持 Java、TypeScript/JavaScript、Python、Go、C/C++；其他语言（如 C#、Rust、PHP）要求改用 `review.search_code` 做文本定位。
  - r2 全量工具事件：`get_file` 3,601、`search_code` 2,042，而 `get_symbol` 423、`find_references` 322、`get_call_chain` 166；符号/调用链工具在整体调用中占比低，且不支持语言存在能力缺口。
  - 依赖符号工具的任务若命中不支持语言，只能整文件读取/文本搜索，推高 `get_file`/search 轮次与上下文成本。
- 待分析 / 验证：
  - 按仓库语言统计 AACR/CRB 任务中符号工具可用性与调用分布，确认语言覆盖缺口对召回/成本的影响；
  - 评估补齐 Rust / C# / PHP 的轻量词法符号索引（声明/引用/一跳调用链），或先在提示/工具结果中显式降级提示；
  - 可考虑由 `search_code` 承接结构化定位（附近上下文、限定文件/符号范围），与 RQ-21 联动。
- 验收方向：支持语言上符号工具可用且结果有界；不支持语言有明确降级提示；AACR/CRB 上工具成本或 P/R/B 有可解释收益，补测试与回放。
