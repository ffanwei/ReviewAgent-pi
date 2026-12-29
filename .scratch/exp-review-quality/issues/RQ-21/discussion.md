# RQ-21 讨论

## 2026-12-29 · 初始立项（search_code 定位上下文不足）

- 来源：RQ-18 工具设计分析归档（r2 session 日志）。
- 现象：r2 `search_code` 2,042 次 / 2.86M 字符；可见 1,477 条结果中 90 条为空（6.1%）、30 条被 8k 预算截断；搜索不分页、无多行上下文，且 search 命中不能单独作 finding 证据，通常必须再 `get_file`。
- 待办：见 ticket.md（contextLines/周边片段、分页游标、空结果反馈、与 RQ-20 联动）。
