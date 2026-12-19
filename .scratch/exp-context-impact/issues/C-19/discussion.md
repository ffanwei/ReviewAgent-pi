# C-19 讨论归档

## 2026-12-04 · 21+ 候选验证 12 样本

**样本**：内部 4 + CRB 8 = 12 个 21+；C 候选 240 条。

**做法**：每条 finding 取变更 hunk、head 文件上下文、1-hop `rg` 匹配；flash 模型 keep/drop/revise；有具体反证且 confidence ≥0.6 才 drop。

**结果**：

- 删除率 17/240（7.1%）：内部 5/63，CRB 12/177。
- 内部 C 33.2 → **34.8**（P +2.4、R 不变）；逐实例全部小幅上升。
- CRB 三判官中位数 C 38.5 → **38.6**（P +0.4、R −2.0、F2 −0.5）；deepseek +0.3、glm +0.2、MiniMax +1.1。

**结论**：低风险但低收益，不达 +2pp 门槛，不采用为默认。外部中性可能因为 CRB 只有变更文件快照，1-hop 证据不足；内部真实仓库上有效。下一步全仓重跑或升级为契约/调用链事实；否则接受 21+ 的 C/A′ 取舍。

详见 [c14-candidate-verification-21plus-report.md](../../c14-candidate-verification-21plus-report.md)。
