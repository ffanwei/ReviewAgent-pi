# R-32 · ADR / 契约 / 回放收口

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07
- Done: 2026-12-08

## 已完成

- ADR-0139 写入：两维准入、5 文件/片、lite、结构化探索计划、工具预算、时间预算与边界；补充多片 MCP 上报按片归属过滤；`docs/adr/README.md` 当前编号更新到 0139。
- 设计契约 `docs/design/大diff跳过与分片-lite-工具预算-最终方案.md` 增加 §15 实施落地记录与偏差、§15.4 收口记录。
- `CONTEXT.md` 分片检视词条更新（文件单元、并发、lite、预算、时间预算、部分完成）。
- `docs/开发指南-仓库结构与文件职责.md` 增加 `loop/tool-budget.ts`、`run/lite-exploration-plan.ts`、`diff/metrics.ts`。
- 回放重录：
  - `core-no-finding` / `core-single-finding` / `reporting-single-finding` / `rule-skill-single-finding` 用 canned corpus 重录并通过 `once`；
  - `shard-two-file` 增加场景级 `split.concurrency=1`（回放工具支持该覆盖），canned 语料按片序消费，重录并通过；
  - `large-mr` 用旧 trace 冻结响应搭本地模型 oracle 重录为 15 interactions（2 片 × 6 阶段 + 2 skill + 1 总结），`once` PASS；
  - `pnpm test:replay`：**6/6 PASS**。
- 片级 MCP 上报去重：多片时每片只上报本片文件，修复同一文件被多个片各报一条 `mrReviewResult`（重录时实际出现 16 条）；单遍保持原行为。`cli/bin.process.test.ts` 5 个 MCP 业务用例恢复通过。
- 真实 HTTP MCP e2e：
  - `scripts/e2e-mcp/run-e2e.mjs` 支持 `--user-config <path>` / `E2E_USER_CONFIG`，用离线 oracle 配置 + 真实 `scripts/e2e-mcp/server.mjs` 跑通；
  - 9 个变更文件、12 次业务调用（`startTask` + 9 × `mrReviewResult` + `saveReviewSummary` + `endTask`）、2 个空 tips 文件，断言 **PASSED**；
  - 修正产物名 `reviews_en.json` → `reviews_all.json`，构建命令 `build:presentation` → `build:dist`，README 补规则包 zip 重建说明。
- `config init` 双向校验：模板键集、默认值、`config show` 新键断言已在 `cli/config.process.test.ts` / `shared/config.test.ts` 覆盖。
- 全包 141 files / 1595 passed / 1 skipped；根包 12 passed；`typecheck` + `build` 通过。

## 阻塞项

无。原先的 `large-mr` 真实网关阻塞已用本地 oracle 解除；`large-mr` trace 是冻结响应重录，不重新评估模型质量。

## 说明

- 回放重录的 canned 场景与 `large-mr` 都验证请求字节与回放匹配，不代表模型输出质量。
- `shard-two-file` 的 `concurrency=1` 是回放场景覆盖，不改变产品缺省 2 并发。
- 讨论归档见 [discussion.md](discussion.md)。
