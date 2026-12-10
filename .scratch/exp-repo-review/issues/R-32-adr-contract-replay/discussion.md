# R-32 讨论归档

## 2026-12-07 · 初次收口与环境阻塞

- 已落 ADR-0139、设计 §15、CONTEXT / 模块指南更新；`core-no-finding` / `core-single-finding` / `reporting-single-finding` / `rule-skill-single-finding` / `shard-two-file` 用 canned corpus 重录并通过 `once`。
- `large-mr` 没有 canned corpus，只能真实网关重录；当时环境没有 `~/.PiAgent/PiAgent.jsonc`，也没有 `REPLAY_UPSTREAM_BASE_URL` / `REPLAY_UPSTREAM_API_KEY`。
- 先用旧 trace 冻结响应搭本地代理，但新请求数超过旧 trace 的 review 交互数，代理耗尽；临时 trace 回滚，`large-mr.json` 未动，`test:replay` 停在 5/6。

## 2026-12-08 · large-mr 本地 oracle 重录 + 真实 HTTP MCP e2e

- 重录方式：恢复旧 `large-mr` trace（20 interactions），本地 oracle 按请求分类返回旧响应（Phase 1–6 / skill / oneshot），不调真实网关。
- 分类坑一：skill 会话的 user content 是 content 块数组，`String(content)` 得到 `[object Object]`，导致 skill 会话被误判成 Phase 5，缺少全部 GEN-* 候选。改为按块提取 `text`。
- 分类坑二：Phase 6 指令文本里也出现「规则 Skill」，先判 skill 会把证据核验请求喂成 skill 候选，触发解析重试并最终 0 findings。改为先匹配 `Phase N of 6`，再用「verdicts / 证据核验」兜 Phase 6 重试，最后才判 skill。
- 重录结果：15 interactions（2 片 × 6 阶段 + 2 skill + 1 总结），`once` PASS；findings 42（规则 Skill 14）、tips 7、MCP 12 次业务调用。
- 发现真实缺陷：多片下首片上报了全部 9 个文件（finding 跨片 + 本片空包），次片又报 7 个，`mrReviewResult` 共 16 条，违反 ADR-0061。修复：`reportShardFindings` 在 `label.total > 1` 时按片文件集合过滤 findings；单遍保持原行为（黄金测试里模型给出的 diff 外 README 意见仍上报）。
- MCP e2e：`run-e2e.mjs` 增加 `--user-config` / `E2E_USER_CONFIG`，用本地 oracle 配置 + 真实 `server.mjs` 跑通；9 文件各一条、空 tips 2 个、顺序 `startTask → 9 × mrReviewResult → saveReviewSummary → endTask`，断言 PASSED。同步把产物名从 `reviews_en.json` 修正为 `reviews_all.json`、构建命令改为 `pnpm build:dist`，README 补规则包 zip 重建说明。
- 证据：`pnpm test:replay` 6/6；全包 141 files / 1595 passed / 1 skipped；根包 12 passed；`pnpm typecheck` 通过；e2e `business calls 12 (server) / 12 (mcp.json)`、`reported files 9`。
