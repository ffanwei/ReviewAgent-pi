# 0127. 检视意见用简单直白的中文表达

> **后续修订（2026-12-01）**：补充「简单不等于省略」的完整性下限——触发条件、
> 失败路径、影响范围与关键证据必须写全；P0/P1 要给出可复核的最小失败路径。
> `tips-style.ts` 的完整小节与短句版、Phase 5 / 补漏 / 规则 Skill 提示同步。
> 正文按当时决策保留。

**状态**：已接受（2026-12-01）
**关联**：[ADR-0090](0090-chinese-native-review.md)（中文原生）、[ADR-0111](0111-tip-markdown-paragraphing.md)（tips 输出面断段）
**范围**：只改生成提示的表达口径；不改 Finding schema、不改过滤链、不增加模型调用。

## Context

提交者反馈平台上的意见描述「有点看不懂」：模型倾向堆术语、写长从句、用
「存在隐患 / 不够健壮」这类抽象结论，读者要反复猜具体是什么问题、会出什么事。

此前提示只约束字段存在性（`tips.review` 含「[缺陷类型]」「影响评估」，
`tips.suggestion` 含「[重构思路]」「代码示例」），没有约束**可读性**。
输出面已经有确定性断段（ADR-0111），但断段只能改善排版，不能把难懂的句子变简单。

## Decision

在生成侧加入统一的通俗表达口径（`loop/tips-style.ts`）：

1. `tips.review` / `tips.suggestion` 按「刚接触这段代码的同事也能看懂」的标准写；
2. **先结论后细节**：第一句说清哪里有问题、会导致什么后果，再补影响与改法；
3. 短句、日常措辞；一条意见只讲一个问题；不用长从句，不堆术语，不写
   「存在隐患」「不够健壮」这类没有信息量的抽象结论；
4. 类名 / 方法名 / 异常名 / 配置键保留原文，非用不可时先用一句白话说明；
5. 不复述 diff、不贴大段代码；代码示例只给能直接照做的最小片段。

落点（同一口径，避免各处漂移）：

- `SYSTEM_PROMPT` / `SCAN_SYSTEM_PROMPT`：完整小节，插在「输出语言」与
  「Finding 模式」之间；
- MR / 全仓 Phase 5 指令的 tips 字段清单：短句版；
- 规则 Skill 文档覆盖段（`buildSkillPhase5Override`）：短句版；
- 覆盖缺口补漏提示（`coverage-repair.ts`）：短句版。

**不改**：`title` / `description`（英文 findings 测量面）、`subcategory`、
严重级 / 类别定义、MCP 字段结构、任何过滤阈值。

## Consequences

- 平台 `reviewTips.review` / `.suggestion` 与本地 `reviews_tips_zh.json` 的
  文本更短、更直接；信息量不减少（失败场景、影响、改法都保留）。
- 请求字节变化：MR replay trace 需要重录（`test:replay` 六场景会 miss），
  这是提示词变更的预期代价，不是逻辑回归。
- 表达质量只能靠离线评测与抽样判断，客户端不做「是否够简单」的硬门禁；
  若效果不足，再考虑生成后的一次性改写，但那会新增模型调用，需另立 ADR。

## Validation

- `system-prompt.test.ts`：两份系统提示都含通俗表达小节；
- `phases.test.ts`：MR / repo Phase 5 都含短句版口径；
- `packages/review-pi` 全量测试通过（提示词结构性质不变）；
- 抽样对比改动前后的 `reviews_tips_zh.json` 文本长度与可读性（人工）。
