# RQ-06（H6）evidence grounding 严格/丢弃对照

- 来源：CRB 根因分析 §9 H6
- 假设：evidence grounding 处于 warn 模式，未验证证据的意见照常进入输出，可能贡献 FP。
- 证据：三臂 audit：checked 396/466/554，unverified 90/85/133，dropped 0；`evidence.mode=warn`。
- 验证：先基于 audit 数据离线估算“只保留 grounded”对 P/R/F2 的影响；再做 strict/drop 模式的真实小样本对照（注意 fail-open 与 recall 保护）。
- 验收：对照数据与是否调整 grounding 默认模式的建议。
