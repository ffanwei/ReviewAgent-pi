# M-08 讨论归档

## 2026-11-27 · 开票：补 M-07 / repair 之间的空 2×2 格子

- 背景：M-07（Phase 5 同会话 + 工具，candidate-only）在 34 条上 No-Go；`coverage.repair`（结束后 one-shot，candidate + no-issue）历史上默认 off。两者之间还剩一个组合没测：**Phase 5 同会话 + 工具 + candidate + no-issue**。
- 动机：repair 的 no-issue 只能看 hunk 正文，M-04 已证明它会埋 GT；如果把它放进 Phase 5，让主模型先用工具看上下文再判 no-issue，可能降低误杀。若这样仍然埋 GT，说明瓶颈是 hunk 级判断能力，不是上下文可见性。
- 决策：开 M-08，复用 M-07 的选择和插入点，新增 `allowNoIssue`；Stage 1 用 top50 / maxHunks 40，先跑 10 条 smoke。
- 预注册门禁：
  - 目标 GT 覆盖 ≥45%；
  - no-issue 埋 GT / 复核前 not-reached GT ≤10%；
  - 含 GT 的 no-issue hunk 占比 ≤10%；
  - ΔP ≥ −2pp；
  - B 不低于 off；
  - 非缓存 ≤ +35%，墙钟 ≤ +60%；
  - no-issue 回执 ≥1 且 ≥10% 目标 hunk（否则机制未触发）。
- 参考证据：
  - M-07 Stage 2：10 条 B 34.4（+6.2pp）、目标覆盖 54.1%、检出率 12.1%、非缓存 +10.9%。
  - M-07 Stage 3：34 条 B 27.3（−0.8pp）、P −4.7pp、目标覆盖 67%、检出率 9.4%。
  - M-04 Stage 1：no-issue 回执埋 26 条 GT。
  - repair F-08b：20 条 B +3.65pp（CI 跨 0），非缓存 +27.4%，51 请求 only 3 accepted。
- 下一步：实现 `allowNoIssue`、解析 evidence、审计计数；补单测；build 后跑 10 条 smoke。

## 2026-11-27 · Stage 1 结果：质量 +4.3pp，但 no-issue 安全门失败

- 质量：P 49.0 / R 24.3 / **B 32.5**；off 48.7 / 19.8 / 28.2；ΔB **+4.3pp**、ΔR +4.5pp、ΔP +0.3pp。
- 复核机制：10 轮 / 158 目标 hunk；目标覆盖 **55.1%**；目标 GT 检出率 **15.8%**；新增 7 条候选。
- no-issue：接受 **142 / 158（89.9%）**，拒绝 0；含 GT 的 no-issue hunk **19 / 142 = 13.4%**；no-issue 内 GT 26 条，最终埋掉 **25 / 69 = 36.2%**。
- 成本：非缓存 694,072（+14.4%）；总 token 12.64M（+52.8%）；工具 +86；耗时 +53.1%。
- 分档：21+ +5.3pp、11–20 **−5.1pp**、6–10 +23.9pp（3 条小样本）。

门禁：覆盖 PASS、P PASS、B PASS、成本 PASS、机制触发 PASS；**no-issue 埋 GT 36.2% >10% FAIL**，**含 GT 的 no-issue hunk 13.4% >10% FAIL**。

结论：

- **No-Go，M-08 按 DROPPED 收口**，不跑 34/91。
- 同会话 + 工具 + evidence 没有让 no-issue 可靠；模型把约 90% 的目标 hunk 判成 no-issue，约每 7.5 个 no-issue hunk 就有 1 个含 GT。
- 142 条 no-issue 全部结构合格（有 evidence、命中目标、0 拒绝），说明 evidence 门槛只校验形式，不校验判断正确性。
- B +4.3pp 不能归因于 no-issue：no-issue 不新增 finding；质量变化来自 7 条新增候选和主检视波动。
- 与 M-04 的 no-issue 埋 GT 是同一类失败；到这一步，no-issue / 覆盖回执路线应彻底收口。

环境备注：前两次 judge 因系统 Python 缺 `python-dotenv` / `openai` 而无效（Mock 或调用报错被当成不匹配）；最终用 `evaluation/.venv/Scripts/python.exe` 得到有效结果。
