# 0130. smoke 增加流式探针与 thinking-off 字段验证/回写

**状态**：已接受（2026-12-01）
**关联**：[ADR-0124](0124-oneshot-thinking-off.md)（thinkingOff 请求体映射）、[ADR-0051](0051-llm-retry-and-timeout.md)（探针重试）、[ADR-0025](0025-user-config-file.md)（配置文件）
**范围**：只改 `smoke` 子命令与探针层；检视主链路、MCP、配置解析语义不变。

## Context

两类真实故障暴露了 smoke 的盲区：

1. **只支持非流式的网关能通过 smoke。** 原模型探针固定 `stream: false`，
   而检视主链路走 pi-ai 的 SSE；网关忽略 `stream: true` 时 smoke 绿、
   每次检视回合失败。
2. **thinking-off 字段只能靠猜。** 不同网关族关闭思维链的字段不同
   （`thinking.type=disabled` / `chat_template_kwargs.enable_thinking=false` /
   `enable_thinking=false`），且存在「HTTP 200 接受但完全不生效」的形态
   （实测 Ark 接受 `chat_template_kwargs` 但思考仍在），只看状态码会写错配置。

## Decision

`smoke` 从双探针扩为四探针：

1. **网关健康**（不变）：`GET /models`。
2. **模型可达（非流式）**（不变）：`max_tokens: 1`、`stream: false`，
   校验鉴权 / 模型 id / usage / 回显。
3. **流式**（新增，参与退出码）：同端点 `stream: true`，要求至少一个
   `data:` SSE 帧且带 `choices`。回包是单个 chat.completion JSON →
   `STREAM_UNSUPPORTED`（诊断点名「只支持非流式」与 `reviewer.baseUrl`）；
   无 data 帧 → `STREAM_MALFORMED`。
4. **thinking-off**（新增，只给建议，不改变退出码）：
   - 基线按难度逐级发探针问题（先简单算术，再接近检视任务的多步代码边界分析），
     不带任何 extras；检测 `reasoning_content` / `reasoning` 或 `usage.reasoning_tokens`；
   - 任意一级触发推理即停止升级，后续候选字段都在**同一道题**上对照；
   - 全部级别都没有推理信号 → 判定「不可观测 / 无需写回」，不发候选请求；
   - 触发推理 → 依次试默认候选字段，**只有实测推理信号消失**才算 verified；
   - verified 时把该字段回写到 `limits.thinking.off.<prefix>`
     （`prefix` 优先复用已有键的最长前缀，否则取模型 id 首段），用
     jsonc-parser `modify` + `applyEdits` 做局部编辑，保留注释与 EOL，原子写；
   - 仅 HTTP 200 / 无法验证效果 → 只报告，不写配置。

约束：

- thinking 探针失败不影响 smoke 退出码（主链路不依赖它；补漏只是可选成本优化）；
- 回写只在 `verified` 时发生，避免把「接受但不生效」的字段写进配置；
- 探针请求不经过 pi-ai 序列化缝（需要原始状态码 / SSE / usage）；
- 默认 smoke 成本从 1–2 条小请求变为 2–5 条百 token 级请求。

## Consequences

- 只支持非流式的网关会在 smoke 阶段失败，不再等到检视回合；
- thinking-off 配置从「用户手填 / 猜」变为「实测字段 + 自动回写」；
- 回写会修改用户配置文件：只改一个叶子、保注释、值一致时 no-op；失败只打一行
  `thinking-off config: not written (...)`；
- 模型完全不透出推理信号时无法验证，保持现状（不写）；
- 混合推理模型可能「简单题不思考」：基线用两级问题，简单题没信号会升级到
  多步代码分析；仍无信号则按不可观测处理，不猜测模型行为。

## Validation

- `gateway-probe.test.ts`：SSE 成功 / 非流式 JSON → `STREAM_UNSUPPORTED` /
  无 data 帧 → `STREAM_MALFORMED`；thinking 基线有/无推理、候选被接受但推理仍在、
  `reasoning_tokens` 归零；
- `config-write.test.ts`：最长前缀选择、保注释、幂等、CRLF；
- `bin.process.test.ts`：smoke 四探针顺序与请求数；thinking 实测可关时自动回写
  且保留配置注释；
- `packages/review-pi` 全量测试通过。
