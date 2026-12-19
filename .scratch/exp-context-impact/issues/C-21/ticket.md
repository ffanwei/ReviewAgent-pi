# C-21 严格提示词 + verification 门快速验证

- 状态：DONE
- 日期：2026-12-07
- 目标：在 precision preset 基础上，验证「只报已确认 + 可执行」的提示词（A）和「再加 verification 字段 + Phase 6 代码门禁」（B）能否提升 P，且 R 损失可接受。
- 实例：21+ 4 个 + 11–20 抽 8 个，共 12 个 / 174 GT。
- 生成：1 次/臂，12 并发；判官 deepseek-v4-pro，3 轮。
- 臂：baseline（default）/ A（confirmed）/ B（confirmed-gated），其余配置完全一致。
- 结果：见 [quick-strict-prompt-report.md](../../quick-strict-prompt-report.md)。
- 验收：3 轮判官 `judge_mock=false`、`missing_instances=0`；P/R/B、generated、FP/PR、unverified 占比、误杀 GT 均有数据。
