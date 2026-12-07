# R-32 · ADR / 契约 / 回放收口

- Status: BLOCKED
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 已完成

- ADR-0139 写入：两维准入、5 文件/片、lite、结构化探索计划、工具预算、时间预算与边界；`docs/adr/README.md` 当前编号更新到 0139。
- 设计契约 `docs/design/大diff跳过与分片-lite-工具预算-最终方案.md` 增加 §15 实施落地记录与偏差。
- `CONTEXT.md` 分片检视词条更新（文件单元、并发、lite、预算、时间预算、部分完成）。
- `docs/开发指南-仓库结构与文件职责.md` 增加 `loop/tool-budget.ts`、`run/lite-exploration-plan.ts`、`diff/metrics.ts`。
- 回放重录：
  - `core-no-finding` / `core-single-finding` / `reporting-single-finding` / `rule-skill-single-finding` 用 canned corpus 重录并通过 `once`；
  - `shard-two-file` 增加场景级 `split.concurrency=1`（回放工具支持该覆盖），canned 语料按片序消费，重录并通过；
  - `pnpm test:replay`：5/6 PASS。
- `config init` 双向校验：模板键集、默认值、`config show` 新键断言已在 `cli/config.process.test.ts` / `shared/config.test.ts` 覆盖，全包通过。
- 全包 141 files / 1595 passed / 1 skipped；`typecheck` + `build` 通过。
- MCP stub：`cli/bin.process.test.ts` 的 MCP 业务 tool / 跳过 / 上报用例全部通过。

## 阻塞项

`large-mr.json` 场景没有 canned corpus，只能走真实网关重录。当前环境：

- 没有 `~/.PiAgent/PiAgent.jsonc`；
- 没有 `REPLAY_UPSTREAM_BASE_URL` / `REPLAY_UPSTREAM_API_KEY`。

尝试用旧 trace 的冻结响应搭本地代理重录，发现新请求数（22）超过旧 trace 的 review 交互数（19），代理耗尽；该临时 trace 已回滚，旧 `large-mr.json` 未改动。因此 `test:replay` 仍为 **5/6**，`large-mr` 保持旧 trace 失败。

## 待办（有凭据后）

1. 用真实网关重录 `large-mr`：
   ```bash
   REPLAY_UPSTREAM_BASE_URL=... REPLAY_UPSTREAM_API_KEY=... \
     bash scripts/offline-replay/re-record.sh large-mr
   ```
2. 若 findings / tips 期望变化，按 `re-record.sh` 从产物回写场景 `expect`。
3. 跑 `pnpm test:replay` 确认 6/6。
4. 需要时跑 `scripts/e2e-mcp/run-e2e.mjs`（真实 HTTP MCP server；当前未跑）。

## 说明

- 回放重录的 5 个场景使用 canned corpus，不是真实模型；它们验证请求字节与回放匹配，不重新评估模型质量。
- `shard-two-file` 的 `concurrency=1` 是回放场景覆盖，不改变产品缺省 2 并发。
