# M-06 not-reached 覆盖诊断与 top-K 二次检视

- Status: `claimed`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

判断 11–20/21+ 的 not-reached hunk 是否可以被低成本特征排序出来；如果可以，只对 top-K not-reached hunk 做第二遍检视，补 recall。

## 背景

- Stage 4 11–20：125 条漏检 = 未读 4 + 读了但 not-reached 78（62.4%）+ candidate 未报 43。
- not-reached hunk 的 GT recall 只有 12.8%，candidate hunk 是 46.9%。
- M-04 的 no-issue 回执、全局多根因 prompt、候选 hunk 定向枚举均失败；不能再靠“让模型对所有 hunk 表态”。

## Stage 0：零模型可分离性诊断

- 数据：Stage 4 34 条 / 333 GT 的 coverage 账本 + diff。
- 只取 status=not-reached 的 hunk；标签 = 该 hunk 是否含 GT。
- 特征只用第一遍结束后可获得的信息：
  - hunk 大小、增删行数、文本长度；
  - 文件路径/类型/深度、测试/文档/配置标记；
  - 在文件/diff 中的位置；
  - 同文件是否已有 candidate；
  - 通用代码风险关键词（安全、错误处理、空值、资源、并发、边界、序列化），不使用 GT 类别。
- 评估：
  - 单特征 AUC；
  - top 10%/20%/30% 的 GT recall 与 precision；
  - 简单组合分的 leave-one-instance-out top-K。
- 判定：
  - top 30% 能覆盖 >50% 的 not-reached GT → 值得做 Stage 1；
  - 接近随机 → 停止，不再做覆盖类 prompt。

## Stage 1（仅在 Stage 0 通过后）

- 对 top-K not-reached hunk 做第二遍检视；
- 输出 candidate 或空，不写 no-issue 账本；
- 10 条 smoke → 34 条成对 → 91 仅在全量门禁通过后。

## 验收

- Stage 0：给出可复现的排序指标与判定。
- Stage 1：recall 提升、precision 回退 ≤2pp、重复可控、token 有上限。

## Stage 0 结果（2026-11-26，零模型）

- M-01 91 条：1,442 not-reached hunk，228 个含 GT，GT 305；按实例 top30% 的 LOO GT recall **61.0%**、precision 27.6%、AUC 0.744；简单 `logChanged` 按实例 top30 也有 **57.4%**（precision 25.3%）。
- 分档：11–20 **55.5%**（选 182 hunk / 66 GT）、21+ **58.3%**（71 / 21）、6–10 76.7%、1–5 58.9%。
- Stage 4 34 条：945 not-reached hunk，112 含 GT；LOO 全局 top30 GT recall **56.0%**、precision 21.5%、AUC 0.703，方向一致。
- 结论：**通过**（top30 >50%）。信号主要来自“大 hunk”；`logChanged` 单特征已够用作 Stage 1 无模型基线。
- 风险：top30 precision 只有 27.6%，约 72% 选中 hunk 无 GT；第二遍成本需控制；只覆盖 top30，不是全量。
- 证据：`bench/experiments/exp-multifile-recall-M06-stage0-20261126/README.md`、`not-reached-diagnostic*.{md,json}`。
