# 0124. 核外一次性调用按模型关闭思维链 + 补漏/验证不翻倍重发

> **后续修订（[ADR-0131](0131-thinking-categories.md)，2026-12-01）**：配置键
> `limits.coverage.repair.thinkingOff` 迁移为 `limits.thinking.off`，并新增
> `limits.thinking.categories` 按调用类别控制；旧键保留为读取回退。下文按当时
> 形态记录，不改写。

**状态**：已接受（2026-11-30）
**关联**：[ADR-0043](0043-optional-coverage-repair.md)（独立补漏请求）、[ADR-0123](0123-coverage-repair-12-hunks-per-request.md)（单请求 12 hunk）
**范围**：只改核外一次性调用（coverage repair 生成 + 独立验证）；主检视回合仍走 pi-ai 锁档（thinking on / reasoning high），不受影响。

## Context

iterF91 108 条补漏臂的成本拆解：

- 补漏（506 次）+ 验证（161 次）共 667 次一次性调用，输出 **2.16M token**（约每 hunk 2.3k）；
- 71 次调用经过 ≥2 次尝试，贡献一次性输出的 **51%**；
- 14 次回包恰好 `max_tokens=24,576`——F-17 截断重试把 8,192 翻倍到 16,384 再翻倍；
  其中 21 次调用 ≥20k 输出，合计 497k（23%）。

两个结构性原因：

1. **思维链照常打开**。补漏/验证只要求逐 hunk 回执，不需要推理过程；但一次性调用不走
   主链路的锁档适配层，请求体没有任何关思考字段，模型把预算花在隐藏推理上。
2. **截断即翻倍**。F-17 的设计目标是「别让推理把正文吃光」，但补漏场景下它把同一份
   长 prompt 再发一遍、预算再翻一倍，正是上面 14 次 24,576 的来源。

不同 OpenAI 兼容服务关思考的字段并不统一（`thinking.type=disabled` / vLLM 的
`chat_template_kwargs.enable_thinking=false` / 其它私有字段），硬编码任何一种都会在
另一家 400。

## Decision

1. **配置驱动映射**：新增 `limits.coverage.repair.thinkingOff`，形态
   `{ 模型前缀: 请求体附加字段 }`，按键在模型 id 的 `/` 分段上做**大小写不敏感的最长
   前缀匹配**（覆盖 `Pro/deepseek-ai/DeepSeek-V3` 这类路由写法）；未命中 = 一个字段都不发。
   缺省：`deepseek` / `glm` → `{"thinking":{"type":"disabled"}}`，`qwen` →
   `{"chat_template_kwargs":{"enable_thinking":false}}`。用户配置**整体替换**缺省映射。
2. **`wireExtras` 缝**：`OneShotLlmInput` / `StructuredLlm` 新增 `wireExtras`，顶层并入
   请求体，标准字段（`model` / `messages` / `max_tokens` / `response_format` / `stream`）
   永远优先。补漏与验证按解析结果注入；其它一次性用途不受影响。
3. **400/422 摘除回退**：带 extras 的请求被 400/422 拒绝时，摘掉 extras 重发一次；
   成功后按 `baseUrl + modelId` 进程内记忆「该模型不吃 extras」，后续请求不再携带。
   先摘 extras 再降 `response_format`——前者是成本优化，后者才是回包契约。
4. **补漏/验证 `retryOnTruncation: false`**：截断不再翻倍重发；单元保持原有
   `not-reached`（审计 `failedRequests` 计数，不假装已检视）。验证器用途标签同时从 `coverage-repair`
   修正为 `finding-verification`（账本可分开统计）。
5. 补漏回包预算 `REPAIR_MAX_TOKENS` 8,192 → **4,096**（12 条回执在关思考后足够）。

## Consequences

- 只影响显式开启 `limits.coverage.repair.enabled` 的环境；repair 缺省仍关闭。
- 若供应商接受字段但**静默忽略**（实测 volcengine Ark 接受 `chat_template_kwargs`
  但不生效：同一短请求 input 212 / reasoning 34，而 `thinking.type=disabled` 时
  input 39 / 无 reasoning），映射写错不会报错但也不会省钱——以用量账本实测为准。
- extras 被拒的首次请求会多一次 400；进程内只发生一次（后续记忆摘除）。
- 不改变主检视提示词与判定语义；补漏质量仍由既有候选门 + 独立验证器把关。

## Validation

- 真实网关探针（judge 同网关 deepseek-v4-pro，短请求）：无 extras → input 212 /
  output 40（reasoning 34）；`chat_template_kwargs` → input 212 / output 33（reasoning 27，
  字段被忽略）；`thinking.type=disabled` → input 39 / output 6 / 无 reasoning。
- 新增单测：`provider/thinking-extras.test.ts`（5 条匹配规则）、`one-shot-llm.test.ts`
  （extras 并入 / 400 摘除并记忆 / extras 与 response_format 双拒时的降级顺序）、
  配置解析（缺省映射 / 整体替换 / 非法值 fail fast）。
- `packages/review-pi` 全量测试：**131 files / 1,448 passed / 1 skipped**。
