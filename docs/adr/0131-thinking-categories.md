# 0131. 按调用类别控制思维链

**状态**：已接受（2026-12-01）
**关联**：[ADR-0124](0124-oneshot-thinking-off.md)（原 coverage repair 关思考映射）、[ADR-0130](0130-smoke-streaming-and-thinking-probe.md)（smoke 验证并回写字段）
**范围**：只改一次性调用的请求体注入与配置；主检视会话 / smoke 探针的锁档行为不变。

## Context

ADR-0124 只给覆盖补漏（生成 + 验证）加了关思考映射
`limits.coverage.repair.thinkingOff`。实际还有多类一次性调用在默认思考：
候选 schema 修复、Phase JSON 语法修复、收尾总结、仓检视历史意见裁决——
其中前几类是纯机械任务，思考只烧 token；历史裁决则需要保留模型判断力。

需要一套统一配置：**按调用类别决定是否发关思考字段**，而不是每加一个调用
就新增一个分散的键。

## Decision

新增 `limits.thinking`：

```jsonc
"limits": {
  "thinking": {
    "categories": {
      "coverage-repair": "off",
      "candidate-repair": "off",
      "reply-repair": "off",
      "summary": "off",
      "history-verdict": "off"
    },
    "off": {
      "deepseek": { "thinking": { "type": "disabled" } },
      "qwen": { "chat_template_kwargs": { "enable_thinking": false } },
      "glm": { "thinking": { "type": "disabled" } }
    }
  }
}
```

1. **类别**（与 `OneShotPurpose` 对齐）：
   - `coverage-repair`：补漏生成 + 补漏候选验证（两者共用同一 llm）；
   - `candidate-repair`：schema 非法候选修复；
   - `reply-repair`：Phase 回复 JSON 语法修复；
   - `summary`：收尾总结生成；
   - `history-verdict`：仓检视历史意见语义裁决。
2. **缺省全部 off**：以上五类缺省都关闭思考；`"on"` = 不干预（模型默认）。
3. **字段映射仍按模型前缀**：`off` 是 `模型 id 前缀 → 请求体字段`，匹配规则与
   ADR-0124 相同（`/` 分段、最长匹配）；未命中前缀不发任何字段。
4. **主检视 / smoke 不在此配置**：六阶段主循环继续 `reasoningEffort: high` 锁档；
   smoke 探针保持模型默认（thinking 探针基线必须开才能观测）。
5. **兼容旧键**：`limits.coverage.repair.thinkingOff` 仍被接受；当
   `limits.thinking.off` 缺省时作为 `off` 映射回退，并给迁移警告。新模板不再写旧键。
6. **400/422 摘除回退**沿用 one-shot 层：供应商拒绝 extras 时摘掉重发一次，
   按 `baseUrl+model` 记忆。

## Consequences

- 五类一次性调用默认不再消耗隐藏推理 token；机械任务（候选修复 / JSON 修复）
  质量风险最低，总结次之；
- `history-verdict` 默认关思考是成本取向：历史意见规模大时省 token，但语义
  判断的准确率需要用评测复核；需要保守时可把该类别设回 `"on"`；
- 所有类别共享同一份前缀映射；不同供应商要写不同字段时按前缀拆分即可；
- `config init` 模板、`config show`、smoke 回写目标全部迁移到
  `limits.thinking.off`；旧配置不静默改变行为。

## Validation

- `config.test.ts`：缺省五类 off、类别 / 映射覆盖、旧键回退与迁移警告、非法值 fail fast；
- `thinking-extras.test.ts`：类别开关 × 前缀命中；
- `config-write.test.ts` / `bin.process.test.ts`：smoke 回写新路径；
- 各调用点的 `wireExtras` 单测（summary / candidate-repair 请求体断言）；
- `packages/review-pi` 全量测试通过；
- 108 条评测：关闭上述五类思考后的 P/R/B 与成本对照（另行归档）。



## 修订 2026-12-29：主 agent 纳入配置（缺省保持思考，可按参数关闭）

**范围变更**：原决策第 4 条「主检视 / smoke 不在此配置」改写——主检视
流式会话纳入 `limits.thinking.categories.agent`；`agent` 缺省 `"on"`，
保持主检视思考锁档，需要关思考时可显式设 `"off"`。一次性调用五类维持
缺省 `"off"`。

1. **新增类别 `agent`**：控制所有经 `reviewStreamFn` 的 Agent 流式会话
   ——主检视六阶段循环、Phase 6 独立核验 Agent 会话、规则 Skill 会话
   （三者共用 `reviewTurnStreamOptions(runtime, …)` 注入）。
   - `"on"`（缺省）：保持锁档 `reasoningEffort: "high"`
     （`thinking:{type:"enabled"}` + `reasoning_effort:"high"`）；
   - `"off"`：`reviewStreamFn` 不发送 `reasoningEffort`。先按模型 id 前缀
     查 `limits.thinking.off` 映射（smoke 探测回写）：命中则把映射字段经
     pi-ai `samplingParams` 注入请求体，并抑制 pi-ai deepseek 兼容默认补的
     `thinking:{type:"disabled"}`（除非映射自带 `thinking`）；未命中时仍由
     pi-ai 按模型兼容格式序列化关闭思考字段（deepseek:
     `thinking:{type:"disabled"}`，无 `reasoning_effort`）。
2. **缺省矩阵**：`agent = "on"`；`coverage-repair`、`candidate-repair`、
   `reply-repair`、`summary`、`history-verdict` 五类一次性调用维持 `"off"`。
3. **补齐遗漏的一次性调用**：Skill 会话的 one-shot 兜底转换
   （`skill-pass.ts` `convertReplyToOneShotJson`，purpose `candidate-repair`）
   补上 `thinkingExtrasFor("candidate-repair", …)`；`independent-verifier`
   的 `IndependentVerifierLlm` 增加可选 `wireExtras` 透传（该模块当前未接入
   生产路径，仅补齐接口）。
4. **smoke 探针仍不在此配置**：thinking 探针需要模型默认开思考作基线。
5. **离线回放 lane** 显式固定 `limits.thinking={categories:{agent:"on"}}`：
   与冻结 trace 录制期的锁档行为一致，防止未来缺省变化打穿请求哈希。

**Consequences**：主检视 / Phase 6 核验 / Skill 会话缺省保持原有思考行为与
请求字节；需省思考成本时把 `limits.thinking.categories.agent` 设为 `"off"`。
全部一次性调用缺省仍关闭思考。
