# RQ-04（H4）per-PR 数量预算与跨 shard 去重/合并

- 来源：CRB 根因分析 §9 H4
- 假设：没有 per-PR top-K、跨 shard 合并去重与价值排序；大 PR 分片各自产出，输出量随 diff 体积增长而 golden 不随之增长。
- 证据：金标均值 3.46/PR（中位 3）；我们 precision 6.6 候选/PR；单 PR 最多 24–30 findings（sentry-greptile#5：106 文件、3293 行、9 shards）；top10 数量 PR 占 49% FP；>400 行 PR 占 64% 候选与 64% FP；每臂 39–42 个 EXTRA 重复匹配候选。
- 仿真（precision 臂）：每 PR top8 by confidence → all P 37.2/R 51.4/F2 47.8（core 36.2/53.8/49.0）；top6 → all 39.9/48.0/46.1。
- 验证：离线评估 per-PR 预算、跨 shard 同类合并/去重规则；再真实生成对照 CRB/AACR（含大 PR 分桶）。
- 验收：预算/去重策略对照报告。

## 结论（2026-12-31）

- 跨 shard 精确 `findingMergeKey` 去重已实现；`maxPerPr` 多轮验证任意 N 均伤 recall/AACR，保持 `null`；模糊合并不做。状态：DONE。

