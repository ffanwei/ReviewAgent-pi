# M-06 讨论归档

## 2026-11-26 · 启动 Stage 0

- 背景：M-04 三条候选级形态全部失败；11–20 最大的漏检块是 not-reached（78/125，62.4%）。
- 决定：先做零模型可分离性诊断，不直接跑模型。
- 方法：Stage 4 34 条 coverage 账本 + diff 特征；标签为 not-reached hunk 是否含 GT；看单特征 AUC 与 top-K recall。
- 判定：top 30% 覆盖 >50% not-reached GT 才进 Stage 1；否则收口。

## 2026-11-26 · Stage 0 结果：通过

- M-01 91 条：1,442 not-reached hunk / 228 含 GT / 305 GT；按实例 top30% LOO：GT recall 61.0%、precision 27.6%、AUC 0.744。
- `logChanged` 单特征按实例 top30：57.4% / 25.3%；说明主要信号是 hunk 大小，logistic 只加约 3.6pp。
- 分档：11–20 55.5%、21+ 58.3%、6–10 76.7%、1–5 58.9%；11–20/21+ 都过 50%。
- Stage 4 34 条 LOO 全局 top30 56.0%，方向一致。
- 结论：排序有信号，值得做 Stage 1；先按 `logChanged` top30%，不用模型排序。
- 风险：precision 27.6%，选中的 30% hunk 里约 72% 无 GT；第二遍必须批量、限量、candidate-or-empty，不写 no-issue。

## 2026-11-26 · Stage 1 top-K not-reached 二遍实现

- 按 Stage 0 建议先做无模型排序：hunk 增删行数 top30%，不引入 logistic。
- 形态：candidate-only 二遍，不接受 no-issue；候选走独立证伪门 + 原候选门；不接受即保持 not-reached。
- 与 repair 的差别：repair 追求“回执覆盖账本”，top-K 追求“把高分未覆盖 hunk 变成候选”；两者可串联，top-K 先在收窄集合上跑。
- smoke 先看：选中 hunk 的 GT 覆盖、NR findings 命中率、P 回退、topK token/请求；未过不跑 34/91。

## 2026-11-26 · Stage 1 smoke 结果：No-Go

- 10 条 smoke：B 27.0 vs off 28.2（−1.1pp），R +0.9pp，P −9.8pp。
- 机制没有达到 Stage 0 预期：选中 hunk GT 覆盖 38.9%（诊断 55–58%）；28 条选中 GT 只有 3 条最终 covered（10.7%）。
- NR findings 10 条、命中 3 条；选中 hunk precision 19.4%，二遍大部分请求落在无 GT hunk。
- 31/98 选中 hunk 因 maxRequests/maxChars 未发出；即使补齐，按 10.7% 检出率折算收益也有限。
- 成本：topK 228k 非缓存 token、71 次 one-shot 调用、墙钟 +59%，换 +1 covered GT。
- 结论：**No-Go，不跑 34/91**。M-06 收口为 DROPPED；能力保留默认 off。M-05 仍 BLOCKED。
- 口径限制：对照是冻结的 M-01 单次结果，不是同一主会话的成对 A/B；但 topK 自身机制指标足以支撑 No-Go。
