# RQ-05（H5）P6 来源闸对 moved code 的放宽

- 来源：CRB 根因分析 §9 H5
- 假设：Phase 6 的“本次变更引入或加重 + 位置在本遍 hunk 内”来源闸，在重构/搬迁/重命名类 PR 上会误杀真阳性。
- 证据：sentry#80528（4 文件、553 行重构，golden 2 条）：balanced 臂 P5 找到 `get_monitor_environment_context` 返回未改写 config 的 golden bug，但 P6 以“删除 hunk 中存在逐行相同代码”（moved code）判 pass=false，最终 0 findings、TP 0；recall 臂去掉“引入或加重”来源判定后命中 TP；precision 臂 P5 返回空 candidates。
- 验证：对纯移动/重命名代码放宽来源判定（或增加 moved-code 识别例外）的对照实验，CRB/AACR 各测；关注 precision 代价与新增输出量。
- 验收：对照报告与是否改 prompt/判定逻辑的结论。
