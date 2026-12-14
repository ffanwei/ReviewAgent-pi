# fix/0.7.4 · 0.7.3 缺陷修复跟踪

> 分支：`fix/0.7.4`（从 tag `v0.7.3` @ `ce48905` 切出）
> 工作区：`.claude/worktrees/fix-0.7.4`
> 目标：只修 0.7.3 已确认缺陷，产出 `0.7.4` 补丁；不做新功能、实验性提示词、召回优化。
> 状态：active
> 建立：2026-12-11

## 范围

**做**

- 崩溃、异常退出码、进程挂起、超时/取消链路失效；
- 产物缺失 / 错写 / 路径错误（`run.json`、`reviews_all.json`、`reviews_tips_zh.json`、`repo-review-result.json`、`job.json`）；
- MCP 上报顺序、字段、逐文件登记错误；
- `--resume` / 续跑 / 配置变更兼容；
- `config init` / `config show` / 参数解析与校验错误；
- 日志 `review-pi.log` 与用量/成本统计的明确错误；
- 可稳定复现的检视行为回归（例如应报未报、错误路径、重复上报）。

**不做**

- 新功能、新配置面；
- 实验性提示词、召回策略、默认检视口径调整；
- 跨内核对照、评测仪器层；
- 无最小复现的重构或“顺手优化”。

需要改变默认检视行为的修复，先在 `discussion.md` 记结论，再决定是否进入 0.7.4。

**例外**：评测观测产物（只新增文件、不改检视行为 / stdout / MCP / 既有产物字节）允许进入本分支，例如 `B-01`。

## 状态图例

| 状态 | 含义 |
|---|---|
| `TODO` | 已登记，未开工 |
| `DOING` | 已开工；必须有 `issues/<id>/ticket.md` 且 `Status: claimed` |
| `BLOCKED` | 等外部条件（复现数据 / 决策 / 依赖） |
| `DONE` | 已修复并验证；必须贴验收证据（测试、日志、产物、commit） |
| `DROPPED` | 明确不做；必须写原因 |

## 缺陷清单

| ID | 缺陷 | 优先级 | 状态 | 影响范围 | 验收证据 | 讨论 |
|---|---|---|---|---|---|---|
| B-01 | 每次运行输出完整耗时与 token 统计 JSON（评测用，只新增产物） | P1 | DONE | 所有模式；新增 `runs/review-stats.json`，不改检视行为 | MR 单遍 / 分片 / 跳过 / 失败路径均写；分片 `runs[]` calls / requests / recordPath / auditPath 与 `tools.byName` 已修正；全仓 tools / rejectedByStage / oneShot / agent 切分 / 组 requests / phases / skills / bySkill 已补齐；`run-stats.test.ts` 4 条；真实证据见 `results/b01-*`；`pnpm test` 144 files / 1653 passed / 1 skipped。发布前环境项：`test:replay` 需在更长路径的干净 worktree 复跑 6/6（本 worktree 路径长度导致的已知 trace 差异，与 B-01 无关） | [讨论](issues/B-01-run-stats-json/discussion.md) |
| B-02 | 分片并行检视时 `review-pi.log` 交错、缺时间戳与作用域 | P2 | DONE | 分片 MR / 全仓并发的日志可读性；不改检视行为 | 文件侧 `时间戳 + 相对耗时 + level + scope`；分片 / 分组各自 `review-pi.log`（AsyncLocalStorage 作用域），顶层只留调度 / 汇总 / 跨片错误；真实 2 片并发见 `.scratch/fix-0.7.4/results/b01-b02-shard-20261212-2/`；单测 + 进程级断言；`pnpm test` 1649 passed | [讨论](issues/B-02-parallel-shard-log-readability/discussion.md) |
| B-03 | `ruleId` 只上报 `规则ID：<数字>` 标记；其它形态不上报 | P2（平台按 ruleId 匹配则 P1） | DONE | MCP `reviewTips.ruleId`、`reviews_all.ruleId`、`reviews_tips_zh.ruleId`；`Finding.rule` / 去重不变 | 新增 `extractRuleId` 严格提取；MCP 未命中 `null`、`reviews_all` 不落键、tips 空串；规则 / 流程 Skill 简报改填完整标记；`rule-id` / `report-payload` / `reviews-attribution` / `bin.process` / `review-run` / `skill-pass-brief` 测试同步；144 files / 1659 passed / 1 skipped，typecheck / build:dist 通过；`Finding.rule`、去重、审计 `ruleIds` 未改 | [讨论](issues/B-03-rule-id-fabrication/discussion.md) |
| B-04 | 分片运行 trace 留痕必失败：`auditFile` 按 runs 根解析 | P2 | DONE | 仅 `runs/opencode-trace/` 缺失；检视结果 / 审计 / 退出码不受影响 | 新增 `auditDirPath`，trace 审计路径按 `<runsRoot>/audit` 解析；真实分片 `b01-b02-shard-20261212-6` 生成 `opencode-trace/manifest.json`（2 sessions），stderr 无 trace 失败；进程断言 + 全量 144 files / 1653 passed / 1 skipped | [讨论](issues/B-04-sharded-trace-audit-path/discussion.md) |

## 优化清单

> 用户明确决定要做的易用性 / 可维护性改进；不是缺陷。`O-` 前缀独立编号。
> 已按「只新增配置语义、不改检视行为」的例外登记进入 0.7.4（不新增配置键）。

| ID | 优化项 | 优先级 | 状态 | 影响范围 | 验收证据 | 讨论 |
|---|---|---|---|---|---|---|
| O-01 | `limits.archive` 大小改为 M 单位：整数默认按 MiB 解释 | P3 | DONE | 仅配置解析、默认值与示例 / 文档；`maxArchiveBytes`、`maxTotalUncompressed` 两个键；不改检视行为 | 配置 `200` = 200 MiB（压缩包缺省）、`400` = 400 MiB（解压后缺省）；范围 1…4096 / 1…65536，旧字节值 fail fast，错误带 `MiB` 与 `1048576` 迁移提示；`DEFAULT_RULE_SKILL_LIMITS`、模板、示例与三份文档同步；`config.test.ts` 新增 4 条；`pnpm test` 144 files / 1657 passed / 1 skipped，typecheck / build:dist 通过 | [讨论](issues/O-01-archive-size-unit-m/discussion.md) |
| O-02 | stderr 前缀：非 TTY 默认带时间戳 / 级别 / 作用域 | P2（生产只收命令返回日志时 P1） | DONE | CLI stderr 行格式；TTY 不变；stdout / 文件日志 / MCP / 退出码不变 | 非 TTY 默认每行 `<ISO> +Xs LEVEL [scope] 原文`；TTY 逐字节不变；`\r` 状态行原样；文件侧不重复加；`run-log.test.ts` 新增 6 条（默认开启 / 关闭 / scope / 多行半行 / `\r` / 回调），进程测试兼容前缀并新增断言；144 files / 1665 passed / 1 skipped，typecheck / build:dist 通过 | [讨论](issues/O-02-stderr-prefix-switch/discussion.md) |
| O-03 | Phase 5 提示词「报告粒度与逐文件义务」（S-01 移植，exp-stability @ `a2aa785`） | P2 | DONE | **默认检视行为变更**：findings +22%、covered +12%、P −2.7pp、成本持平；MR + repo 两个 Phase 5 brief | `a2aa785` 补丁落地（零冲突）；144 files / 1666 passed / 1 skipped，typecheck / build:dist 通过；replay 6/6：5 个 corpus 场景重录（期望不变）、`large-mr` 真实网关重录（30 interactions，findings 52 → 78）；发布说明需注明输出量 / 精度变化 | [讨论](issues/O-03-phase5-perfile-obligation-prompt/discussion.md) |

## 缺陷登记要求

每条缺陷一个目录 `.scratch/fix-0.7.4/issues/<id>/`，ID 从 `B-01` 起递增。至少包含：

- `ticket.md`：详情票（模板见 `issues/_template/ticket.md`）；
- `discussion.md`：讨论归档（模板见 `issues/_template/discussion.md`）；没有讨论时在清单里写 `—`。

登记时至少写清：

1. **现象**：用户看到什么，发生在哪条命令 / 哪个模式（`review` / `repo-review`）。
2. **最小复现**：命令、输入文件、配置、模型；能给最小 diff / 最小仓库最好。
3. **期望 / 实际**：两者逐条对照。
4. **影响面**：崩溃 / 退出码 / 产物 / MCP / 续跑 / 仅日志；影响版本范围。
5. **证据**：`review-pi.log`、`run.json`、`audit`、stdout/stderr、截图路径。
6. **稳定复现**：必现 / 偶发（频率）/ 仅某模型或某 provider。
7. **初步归因**：模块或文件（不确定就写现象）。
8. **优先级建议**：P0–P3，见下。

### 优先级

| 优先级 | 判定 |
|---|---|
| P0 | 崩溃、数据写坏、退出码错误、MCP 上报丢失、续跑断裂 |
| P1 | 检视结果错误（漏报 / 错路径 / tips 错乱）、超时与取消失效 |
| P2 | 配置 / CLI / 日志 / 统计错误，有 workaround |
| P3 | 文档、措辞、低影响体验问题 |

## 修复流程

1. 建 `issues/<id>/ticket.md`，状态改 `DOING`、`Status: claimed`。
2. **先复现**：保存最小输入与失败现场；能写成失败测试的先写测试。
3. 修复只动必要文件；不做顺带重构。
4. 跑回归门禁（见下），把结果写进 ticket。
5. 状态改 `DONE`，在清单里贴验收证据与 commit。
6. 每次讨论先追加到 `discussion.md`（按 `YYYY-MM-DD · 主题`），再更新清单链接。

## 回归门禁

每个修复至少跑：

```bash
pnpm test
pnpm typecheck
pnpm build:dist
```

涉及提示词、工具 schema、回放场景的修复，额外跑：

```bash
pnpm test:replay
```

注意：改 system prompt 或工具 schema 后 replay trace 会 miss，需要重录，不能当逻辑回归（历史教训见 `replay-traces-need-rerecord-after-prompt-tool-changes`）。

## 发布清单

- [ ] 所有 P0/P1 修复完成且有验收证据
- [ ] 全量测试 / typecheck / build 通过
- [x] 涉及提示词或工具时 `test:replay` 6/6（2026-12-12：B-03 Skill 简报变更后重录 `large-mr` / `rule-skill-single-finding`，全部 PASS；O-03 若进 0.7.4 需再重录 Phase 5 相关场景）
- [ ] `packages/review-pi/package.json` 与根包版本升至 `0.7.4`
- [ ] 提交信息按缺陷分组写清
- [ ] 合并顺序：`fix/0.7.4 → dev → main`
- [ ] 打 tag `v0.7.4`

## 变更记录

- 2026-12-11：从 `v0.7.3` 切出 `fix/0.7.4` worktree；建立本清单与票模板；等待缺陷登记。
- 2026-12-11：登记 B-01「每次运行输出完整耗时与 token 统计 JSON」：评测系统直接读取 `runs/review-stats.json`；覆盖 MR 单遍 / 分片 / 全仓 / 跳过 / resume；只新增产物，不改检视行为。
- 2026-12-11：登记 B-02「分片并行检视时 `review-pi.log` 交错、缺时间戳与作用域」：`split.concurrency` 缺省 4、`repoScan.groupConcurrency` 缺省 5，多个分片/组的进度汇入同一顶层日志；先加统一前缀，再评估 per-shard 文件或 `events.ndjson`。
- 2026-12-11：登记 B-03「规则 Skill 候选的 `rule` 字段没有成员校验」：schema 只查非空、归一化只 trim/回落 GENERAL、候选门无 `UNKNOWN_RULE`；编造 rule 会进入 MCP `ruleId`、审计 `ruleIds` 与同根因去重。先确认平台是否按 `ruleId` 匹配。
- 2026-12-11：修正 B-03 范围——通用检视（不使用 skill）同样会杜撰 `rule`：Phase 5 示例就是 `CORRECTNESS-001`，没有通用规则目录；影响 `reviews_all` / 同根因去重 / 证伪 prompt，但 MCP `ruleId` 恒 `null`。B-03 拆成“通用检视车道”和“规则 Skill 车道”两套方案。
- 2026-12-11：B-03 决定——通用检视 `rule` 固定 `GENERAL`；Skill 不要求都有规则 ID：有目录才校验并上报 MCP `ruleId`，无目录保留原值且 MCP 为 `null`；`rule` 强相等只对目录命中 ID 生效，必须与 GENERAL 改写同批上线，避免系统性误合并。
- 2026-12-11：B-01 实现首版——新增 `observability/run-stats.ts` + `<task>/runs/review-stats.json`（MR 单遍 / 全仓组级 / 跳过），写入在沉降结算后；真实 MR 跑通。全包 143 files / 1643 passed / 1 skipped。
- 2026-12-11：B-02 实现第一步——`review-pi.log` 文件侧每行加 `时间戳 + 相对耗时 + level + scope`，stderr 保持原样；真实日志已产出。per-shard / per-group 独立日志仍待做。
- 2026-12-11：真实检视验证：任务 `b01-b02-real-20261211-2`（multilang 小 diff，deepseek-v4.1-flash）跑通，产物在 `.tmp-b01/tasks/b01-b02-real-20261211-2/`；`review-stats.json` 与 CLI `[usage]` 对账一致（9 calls / 49,984 输入 / 4,216 输出 / $0.001768）。全包 143 files / 1643 passed / 1 skipped。
- 2026-12-11：replay 说明——`fix-0.7.4` worktree 路径长度 141（首选缓存根 160）恰好卡在 `ruleSkillCacheRoot` 的 Windows 预算 160 上，导致规则 Skill 会话 location 走 `.cache` 而非 `os.tmpdir()/rp-rule-skills`；trace 记录的是后者，`test:replay` 因此 5/6。同一 commit 在更长路径的干净 worktree 6/6，确认是路径长度造成的 trace 归一化差异，不是本次逻辑回归。
- 2026-12-12：分片真实例子——`b01-b02-shard-20261212-1`（2 文件 diff，临时配置 `split.maxFilesPerShard=1`、`concurrency=2`）：2 片并发、2 个 `attempt-20261212_004800_017/sNN` 目录、`review-stats.json.runs[]` 两条 shard 记录、`review-pi.log` 的 `[s1/2]` / `[s2/2]` 行带时间戳。结果包：`.scratch/fix-0.7.4/results/b01-b02-shard-20261212-1/`。per-shard 独立日志文件仍未生成。
- 2026-12-12：B-02 完成——新增 `observability/log-scope.ts`（AsyncLocalStorage 作用域）；`run-log.ts` 按作用域分流到分片 / 分组自己的 `review-pi.log`（顶层只留调度 / 汇总 / 跨片错误，作用域文件打不开回退顶层）；`pass-runner.ts` 分片执行、`repo-spike/run.ts` 组检视分别进入作用域。单测（run-log 7 / pass-runner 20）+ 进程级断言（分片、全仓组）通过；`pnpm test` 143 files / 1649 passed / 1 skipped、typecheck、build 通过；`test:replay` 5/6（仅已知的 worktree 路径长度 trace 差异）。
- 2026-12-12：B-02 真实并行验证——任务 `b01-b02-shard-20261212-2`（2 片、`concurrency=2`、deepseek-v4.1-flash）exit 0，33.4s / 19 calls / 3 findings：顶层 `review-pi.log` 只有调度与汇总，`runs/shards/attempt-20261212_010413_544/s01|s02/review-pi.log` 各含 `# scope: s1/2` / `s2/2` 与完整片内过程，互不串线。结果包：`.scratch/fix-0.7.4/results/b01-b02-shard-20261212-2/`。
- 2026-12-12：登记 B-04「分片运行 trace 留痕必失败」：`ShardRecord.auditFile` 是相对**审计根**，`cli/main.ts` 按 runs 根解析 → ENOENT，`runs/opencode-trace/` 不生成；0.7.3 既有缺陷，自查真实分片运行稳定复现，不影响检视结果。
- 2026-12-12：登记优化项 O-01「`limits.archive` 大小改用 M 单位（整数默认 MiB）」：`maxArchiveBytes: 8` = 8 MiB、`maxTotalUncompressed: 64` = 64 MiB；内部仍换算为字节，`maxEntries` / `maxCompressionRatio` 不变。旧字节配置的迁移方式（建议收紧上限使其 fail fast）与是否接受 `"8MiB"` 字符串待定；属配置语义变更，进 0.7.4 需按例外登记。
- 2026-12-12：登记优化项 O-02「stderr 前缀开关」：默认关闭；开启后命令输出与文件侧同格式（`<ISO> +Xs LEVEL [scope] 原文`），供生产「只收命令返回日志」时排序 / 过滤；关闭时 stderr 与 0.7.3 逐字节一致。开关形态（`--log-prefix` vs `limits.logging.stderrPrefix`）与发布版本待定。
- 2026-12-12：O-01 缺省值确定——`limits.archive.maxArchiveBytes` 缺省 100（100 MiB）、`maxTotalUncompressed` 缺省 200（200 MiB）；内部按字节换算，`DEFAULT_LIMITS.archive` 与库内缺省一并对齐。
- 2026-12-12：B-01 失败路径 + 分片 runs[] 完成——main 预建账本、异常时写 `status:"failed"` 快照；`UsageEntry.shard` 覆盖 Agent / Skill，`UsageFilter` 支持按片过滤；`runs[].usage.calls` / `requests` 有值，`recordPath` 改为顶层 `run.json`，`auditPath` 改为 `../audit/...`。实跑 `b01-b02-shard-20261212-3`（8+9=17 calls）与 `b01-fail-20261212-1`（401）验证；全量 144 files / 1651 passed / 1 skipped。
- 2026-12-12：B-01 全仓字段补齐——run.ts 收集组级工具 / 拒绝计数（内存，不入结果文件），resume 组从 `run.json` 补；stats 的 `tools.*` / `byName`、`rejectedByStage`、`usage.agent` / `oneShot` 切分、组 `requests` / `tools` 可用。真实全仓 `repo-real-20261212-1`（tools=6，组 requests=10）验证；144 files / 1652 passed / 1 skipped。
- 2026-12-12：B-01 完成（DONE）——分片 `tools.byName` 改为按实际执行计数（`toolNameCounts` / `shardToolNames`），全仓补齐 `duration.phases` / `skills` / `usage.bySkill`（组内 phases 来自 timings、skills 来自进度事件；resume 组这三项缺席）。证据：`b01-b02-shard-20261212-5`（byName 求和 8 = total）、`b01-repo-skill-20261212-1`（skill 5.2s / bySkill 1 call）、resume 实跑；144 files / 1653 passed / 1 skipped。`test:replay` 5/6 为路径长度环境项，发布前在更长路径干净 worktree 复跑。
- 2026-12-12：B-04 完成（DONE）——新增 `auditDirPath(runsRoot)`，trace artifacts 的审计路径改按 `<runsRoot>/audit` 解析；修正 `ShardRecord.auditFile` 注释；分片进程测试断言 `opencode-trace/manifest.json` 与 sessions 数。真实分片 `b01-b02-shard-20261212-6` 验证通过。
- 2026-12-12：O-01 完成（DONE）——`limits.archive.maxArchiveBytes` / `maxTotalUncompressed` 的配置整数按 MiB 解释，缺省改为 **200 / 400 MiB**（用户调整口径），内部仍为字节；范围 1…4096 / 1…65536，旧字节值（8388608 / 67108864）越界 fail fast，错误含 `MiB` 与 `1048576` 迁移提示；`DEFAULT_RULE_SKILL_LIMITS`、配置模板、`PiAgent.example.jsonc` 与三份文档同步；`config.test.ts` 新增 4 条用例；`pnpm test` 144 files / 1657 passed / 1 skipped，typecheck / build:dist 通过。
- 2026-12-12：B-03 完成（DONE，范围收紧）——`normalizeRuleId` 改为 `extractRuleId`：只有 `规则ID：<数字>` 标记产生 `ruleId`；MCP `reviewTips.ruleId` 未命中为 `null`，`reviews_all.ruleId` 不落键，`reviews_tips_zh.ruleId` 空串；规则 / 流程 Skill 简报改为填完整标记；`Finding.rule`、同根因去重、审计 `ruleIds` 保持不变；规则目录成员校验留待后续版本。144 files / 1659 passed / 1 skipped，typecheck / build:dist 通过；Skill 简报字节变化需重录 replay。
- 2026-12-12：O-02 完成（DONE，方案 B）——不设开关：非 TTY（生产 / CI / Java 管道）默认给 stderr 每行加 `<ISO> +Xs LEVEL [scope]`，TTY 保持原样；stderr 侧独立半行缓冲、`\r` 状态行原样、write 回调保留；文件日志不重复加。`run-log.test.ts` 新增 6 条，进程测试兼容并新增前缀断言；144 files / 1665 passed / 1 skipped，typecheck / build:dist 通过。非 TTY stderr 属有意契约变化，发布说明需提示按行首解析的脚本改为包含匹配。
- 2026-12-12：登记 O-03「Phase 5 报告粒度与逐文件义务（S-01 移植）」——用户决策从 exp-stability 交接（提交 `a2aa785`，自包含零冲突）；证据链四层闭合（21+ ΔB +5.1pp / 11-20 持平 / 1-5 无回退 / 全量 108 三门槛全过，对 OCR 差距收回 1/3）。属默认检视行为变更（findings +22%、P −2.7pp），按本 map 规则在 discussion.md 记录决策；是否随 0.7.4 还是顺延 0.7.5 由线主拍板，replay 需重录。
- 2026-12-12：`test:replay` 6/6——B-03 Skill 简报变更导致 `large-mr` / `rule-skill-single-finding` 请求哈希失配；`rule-skill-single-finding` 用 canned corpus 重录（7 interactions，哨兵期望不变），`large-mr` 用真实网关重录（26 interactions，场景期望按本次真实产出更新）；`pnpm test:replay` 六场景全 PASS。附带发现：`record` 与 `once` 的 run 目录长度不同会触发规则 Skill 缓存根 `.cache` / `os.tmpdir()` 切换，重录时需用短 `--run-dir` 固定两侧形态。
- 2026-12-12：O-03 完成（DONE）——Phase 5「报告粒度与逐文件义务」按 `a2aa785` 补丁落地（零冲突）；144 files / 1666 passed / 1 skipped，typecheck / build:dist 通过；Phase 5 指令变化使 6 个 replay 场景失配，5 个 canned corpus 场景用 corpus 重录（期望不变）、`large-mr` 真实网关重录（30 interactions，findings 52 → 78），`pnpm test:replay` 6/6。发布说明需注明默认检视行为变更（findings 增加、精度稀释）。
- 2026-12-14：现状分析发现 MR / Repo 产物目录不一致（尤其分片 / 分组），超出 0.7.4「不做重构」范围，已拆出独立优化项目 `.scratch/output-layout-unification/`（票据 O-01，含目标布局方案 `spec.md`）；0.7.4 清单不新增条目。
