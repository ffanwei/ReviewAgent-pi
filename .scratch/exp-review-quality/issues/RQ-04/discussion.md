# RQ-04 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析）

- 大 PR 是 FP 集中区（top10 数量 PR 占 49% FP；>400 行 PR 占 64% FP），但 precision 并不因大 PR 大幅恶化（26–28% vs 中小 29–38%）。
- 简单截断（top6/top8）能提 P 约 5–8pp 但 all F2 略降（β=2 偏召回）；因此需与 RQ-01 排序/合并、RQ-02 类型闸联动评估。
- 待办：见 ticket.md。

## 2026-12-21 · 榜单工具对照补充（官方 offline 数据）

- 21 个榜单工具 core 候选量中位约 3/PR：Qodo Deep 3.04、Cubic 3.50、Augment 3.56、Qodo 3.50、GitLab Duo 3.36、Greptile 3.36、Macroscope 2.58、Devin 2.08、Baz 2.10；高输出的 Copilot 6.0（P38.5）、CodeRabbit 6.4（P32.6）。R≥50% 内 corr(候选/PR, precision)=−0.90。
- 即使 3293 行 / 106 文件的 sentry-greptile#5：Qodo Deep 2 候选（2 TP）、Cubic 4、Augment 5、Devin 4、Macroscope 5；我们 24–30 候选。大 PR 上 Top 工具没有按体积放量，我们按分片线性放量。
- 启示：per-PR 预算应参考榜单经验（约 3–5 条/PR，上限按风险/文件数温和放宽），且与 RQ-01 的排序/选择联动；离线先复刻 “3 条/PR + 选择” 方案评估 CRB/AACR。

## 2026-12-31 · 收口：已实现精确去重，预算保持关闭

- 跨 shard 精确去重已由 `findingSelection` 的 `findingMergeKey` 去重实现（分片聚合后、reviews_all 前）；
- `maxPerPr` 经 CRB/AACR 多轮离线与真实验证：任意上限均伤 recall/AACR（N=20 −0.08、N=5 −3.5~−3.9 Balanced），产品保持 `maxPerPr=null`；模糊同类合并无稳健收益证据，不实施。
- 结论：预算/去重策略已有明确产品决定，RQ-04 标 DONE；不再单独推进。

