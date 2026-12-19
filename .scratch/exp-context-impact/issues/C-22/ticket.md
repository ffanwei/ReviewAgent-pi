# C-22 全量 108：A′+A 与 precision+A 的 P 对比

- 状态：DONE（第一轮负结果，不进入第二轮）
- 日期：2026-12-07
- 目标：目标指标为 P。验证严格提示词 A 在 A′ 召回底座和 precision 底座上是否提升 P；若有稳定提升，再补第二次生成。
- 数据：`iterF91-108` 全量 108 实例 / 676 GT。
- 臂：A′ baseline（历史复用）、A′+A、P0（precision baseline）、P+A。
- 生成：每臂 1 次，10 并发；判官 deepseek-v4-pro，3 轮。
- 结果：见 [full108-strict-p-first-round.md](../../full108-strict-p-first-round.md)。
- 验收：所有臂 108/108 成功，`judge_mock=false`、`missing_instances=0`；P 不跨桶，不补第二轮。
