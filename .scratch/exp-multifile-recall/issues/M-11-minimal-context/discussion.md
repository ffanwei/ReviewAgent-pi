# M-11 讨论归档

## 2026-11-30 · 从 M-10 与 OCR 对比引出“最小充分上下文”

- 91 条最佳仍是 v3：P38.1 / R24.5 / B29.8；OCR P31.3 / R36.9 / B33.9。差距 4.1pp B，但 v3 非缓存 6.89M 只有 OCR 29.81M 的 23%，耗时 24,734s vs 26,891s。
- v3 precision 更高（38.1 vs 31.3），差距全在 recall；小 diff 已反超（B36.8 vs 34.5），大 diff 落后（26.1 vs 33.6）。
- M-01 是性价比点（B28.5 / 4.62M / 17,491s）；M-10 B28.2 / 7.64M，已 No-Go。
- 用户报告一次“repo 路径给错、只能看 diff，成绩反而更高”。结合仓库 Phase 2 实验（A diff-only recall 0.5008 vs C 全仓 0.1341；B 确定性预取 F1 0.5763、token 为 C 的 7%），判断方向是 **最小充分上下文**，不是全仓注入。
- 现有工具：`changed-symbols` + `reference-sites` + `call-chain` 已能拿名字级 1-hop；但契约变更分类、参数级相关性、自动注入都没有。`get_call_chain` 使用率只有 0.39%（M-01 9 次 / 91 例），能力存在但模型不用。
- 决策：
  1. 先做 M-11a：显式 diff-only 模式，91 条 A/B，3 轮 judge，验证“纯 diff 更好”是否可复现；
  2. 通过后再做 M-11b：契约变更触发的 1-hop 上下文，34 条成对；
  3. 不建代码图谱；不重跑 no-issue / 全局 repair / 文件分组。
- 详细方案、能力矩阵、门禁与实现落点见 [ticket.md](ticket.md)。
- 文献与实证分析：`docs/design/代码检视上下文工程-文献与实证分析.md`（2026-11-30）；抓取清单与原文归档在 `.scratch/research-tmp/context-lit/`。

## 2026-11-30 · 追加：两遍结合是否可行

- 可行，但不能“两遍全量 + 原样 union”。M-04/M-10 的教训是追加 findings 的边际 GT 很低（+7→+1、+17→+3、+24→5）。
- 建议分工：Pass A diff-only 全量；Pass B 只跑 A 未出候选的契约/数据/控制流 hunk，或 A 低置信候选的验证；B 只附 1-hop 上下文。
- 合并：同根因去重；A∩B 保留并小幅提置信；A-only 保留；B-only 必须有契约事实证据且 cap。
- 先跑 M-11a 看互补性：A-only/only-B/both 的 GT 覆盖、B-only marginal precision、大 diff 契约漏检率；再决定 cascade 还是补漏 union。
- 详见 ticket §4.4。
