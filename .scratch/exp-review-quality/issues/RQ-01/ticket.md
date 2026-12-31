# RQ-01（H1）输出选择层：显著性/价值排序 + per-PR 预算 + 合并去重

- 来源：CRB 三臂根因分析 §6/§9 H1（`reviewAgent-bench/results/2026-12-19-crb-tier-dsv41/crb-tier-root-cause-analysis.md`）
- 假设：低精度主因不是模型幻觉，而是穷举式发现缺少「人类评审取舍/显著性」选择层——多找无用、多报有害。
- 证据：precision 臂 206/334 findings 零命中（占 62%）；FP 中 70.3% 为 valid_not_in_golden；oracle 只留“有匹配候选”的 128 条 findings 近似 all P 98.0/R 56.1/F2 61.3（core 97.9/58.9/64.0）；三臂边际命中仅 12.6%/5.2%。
- 验证：先在现有三臂 findings/candidates 上离线设计并评估排序/选择/合并策略（ID/元数据层），再小样本真实生成对照 CRB 与 AACR；指标看 strict/core/all P/R/F2 与输出量。
- 验收：可复跑的选择器实验报告 + 是否进入产品实现的结论。

## 结论（2026-12-31）

- 选择层已进入产品默认（ADR-0157，`findingSelection.enforce`）；后续阈值校准无稳健收益，高可信分层转 RQ-25、per-PR 预算/去重结论转 RQ-04。状态：DONE。

