# M-02 讨论归档

## 2026-11-23 · 立项

- 背景：当前分片是字符预算打包，不等于语义分组；大 MR 仍有“片内多文件”问题。
- 结论：先做零模型分组计划，确认分组分布与审计，再改检视路径；不要在 M-02 里同时改 prompt。
- 与 M-01 的关系：M-01 提供“当前默认”基线；M-02 只改计划，不产生质量结论。
- 风险：分组过细会增加请求数与 token；分组过粗等于没改。需要字符 + 文件数双上限。

## 2026-11-24 · Stage 0 结果

- 实现 `planGroups`：文件级双上限、directory/language/diff-order 三种键、同路径块合并、单文件超限截取、小 MR 快速路径。
- 单测 13 个；与 shard planner 共 28 个通过；typecheck/build 通过。
- 零模型：91 条实际送审 diff 当前全是 1 片；推荐 `directory-files5` 后 91 条 194 组、34 条子集 137 组。
- 分档：6–10 平均 2.69 组，11–20 平均 3.94，21+ 平均 8.75；2–5 文件保持 1 组。
- 输入开销约 1.08x；截取 0（当前数据无单文件超 120k）。
- 结论：M-02 Stage 0 完成；运行时接入与 config 键归 M-03。M-03 必须先量请求数放大后的 token/墙钟。
- 证据：`bench/experiments/exp-multifile-recall-M02-20261124/README.md`、`grouping-plan.{json,md}`、`group-plan-audit.json`。
