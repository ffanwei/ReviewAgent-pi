# RQ-22 讨论

## 2026-12-29 · 初始立项（符号工具语言覆盖）

- 来源：RQ-18 工具设计分析归档。
- 现象：`get_symbol` / `find_references` / `get_call_chain` 仅支持 Java、TS/JS、Python、Go、C/C++，C#、Rust、PHP 等语言明确回退 `search_code`；r2 全量调用 `get_file` 3,601、`search_code` 2,042，而符号/调用链工具为 423/322/166。
- 待办：见 ticket.md（按语言归因、补齐 Rust/C#/PHP 轻量符号索引或降级提示、与 RQ-21 联动）。
