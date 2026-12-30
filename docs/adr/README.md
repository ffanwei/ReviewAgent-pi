# ADR 阅读约定

本目录是本仓（pi 内核线）的架构决策记录，编号连续（当前至 0157）。

## 记录纪律

- **ADR 是当时决策的不可变记录**。决策被推翻或收窄时，不改写正文；在该 ADR 顶部加一条
  **后续修订** / **状态注记** 链接到新 ADR，并在新 ADR 里说明取代关系。
- **跨仓 ADR 限定语**：DSH 内核线兄弟仓 [`MustacheXb/ReviewAgent`](https://github.com/MustacheXb/ReviewAgent)
  的 ADR 独立编号，引用时必须写「DSH 线 ADR-XXXX」；裸写「ADR-XXXX」一律指本仓 ADR。
  双 0009 尤其如此（本仓 0009 = pi 内核从 0 重写；DSH 线 0009 = 大 MR 切分）。

## 主要取代链（据各 ADR 顶部注记整理）

| 旧 | 新 | 范围 |
|---|---|---|
| ADR-0002 | ADR-0008 | 「代码层模型准入白名单」部分（画像表 / 自由 id） |
| ADR-0005 / ADR-0006 | ADR-0009 | DSH 内核形态整体退役，Review Runtime 改为基于 pi 从 0 重写 |
| ADR-0011 | ADR-0024 | A–E 配置矩阵、「生产入口 = config E」口径 |
| ADR-0012 | ADR-0014 | 规则 Skill 的注入时机（候选阶段 → Phase 5 之后独立会话） |
| ADR-0019 | ADR-0026 | 呈现引擎的环境变量路径解析 |
| ADR-0024 | ADR-0027 | 产物路径里的实验段（`review-pi-cli` / `runs/vul4j`） |
| ADR-0008 / ADR-0009 / ADR-0028 | ADR-0035 | 评测仪器归属、内核 vendoring、六包发行形态 |
| ADR-0027（决策 2） | ADR-0036 | cwd 只留 `review-result.json` → 另加隐藏的 `.review-pi-session.json` 寻址索引 |
| ADR-0033（决策 2：tasks 根固定、不新增配置键） | ADR-0137 | tasks 根新增配置 `tasksDir`；POSIX 上 `/opt` 可写时缺省改 `/opt/review-pi/tasks`，`--tasks-dir` 仍最高优先 |
| ADR-0009 / ADR-0010 / ADR-0014 的字节把守手段 | ADR-0038 | 退役「对照 DSH 历史审计真源逐字节相等」；改为结构性质 + 端到端能力断言（产品级逐字节仍保留） |
| ADR-0031（决策 1：打印点） | ADR-0043 | 参数回显从「run 结束后」提前到「开跑前」；内容与 stderr-only 纪律不变 |
| ADR-0017（severity/confidence 分档） | ADR-0052 | `severity` 三档 → 四档；confidence 高/中分界 0.8 → 0.7；新增中文 tips 置信度过滤 |
| ADR-0010（控制台呈现档经核外翻译投影） | ADR-0065 | 取消控制台翻译：stdout 恒英文、无 `presentation` 键；中文 tips 只由片级语义生成产出 |
| ADR-0045（业务关闭时 tips 由呈现引擎产出 / 全灭回落引擎） | ADR-0065 | 统一生成成为唯一真源（业务关闭也兜底生成）；移除引擎回落 |
| ADR-0070（`excludeGlobs` 缺省四条，含 `**/*.md`） | ADR-0092 | 缺省收紧为 lockfile / fixtures / snapshot；Markdown 与测试文件默认进入检视 |
| ADR-0025（模型 `--model` > `model.default` 优先级链） | ADR-0093 | 检视模型只取配置 `model.default`；`--model` 阶段 1 忽略并告警、阶段 2 删除 |
| ADR-0080（`--model` 探测与单边降级） | ADR-0093 | 触发前提消失：键阶段 1 保留告警、恒 off；阶段 2 删除 |
| ADR-0097（决策 6 / 8）、ADR-0057（决策 3）、ADR-0078（决策 5） | ADR-0100 | 零意见 / 零上报 / 无可检视文件的总结形态统一为四节模板 |
| ADR-0077（决策 2：重放触发条件） | ADR-0101 | 干净 EOF 截断也重放；排除项与预算语义不变 |
| ADR-0100（决策 2）、ADR-0097（决策 5 判据文案） | ADR-0103 | 三种零恢复诚实区分；星级判据只陈述计数 |
| ADR-0046（`complete` 严格 `=== true` 的解析口径） | ADR-0105 | 只有显式布尔 `false` 才续轮；缺字段/非布尔值按完成处理 |
| ADR-0023（tips 同文件同行去重） | ADR-0106 | 取消同行去重；tips 改为全量 eligible 投影，平台未收到的逐条留痕 |
| ADR-0014（决策 9 的 `(file, line, category)` 精确键） | ADR-0110 | skill 候选预合并改为同根因语义判定（±5 行 + rule/标题相似度） |
| ADR-0039 / ADR-0070 / ADR-0112 的片级策略 | ADR-0139 | 增加两维准入、5 文件/片、lite、结构化探索计划、每文件工具预算与分片时间预算 |
| ADR-0128（二维数组缺省与「P0/P1 不抑制」边界） | ADR-0140 | `genericReview.suppress` 改为规则列表；缺省改为可测试性全等级 + 可读性 P3 |
| ADR-0014（决策 9 的主候选优先）/ ADR-0110（决策 3 的占键规则） | ADR-0143 | skill 候选预合并改为规则 Skill 优先（多个 skill 按 CLI 顺序第一个胜出） |
| ADR-0133（单一 `skillName` 承载规则 Skill 来源） | ADR-0144 | `--skill` 改为流程 Skill 车道，执行顺序流程先于规则；MCP 拆 `skillName` / `ruleSkillName`，优先级扩为流程 > 规则 > 主候选 |
| ADR-0017（决策 6 的 `source` 二值判定） | ADR-0144 | `source` 扩为 `flow-reviewer` / `rule-reviewer` / `common-reviewer` 三值 |
| ADR-0133（字段只进 MCP 报文）/ ADR-0144（归属只进 MCP） | ADR-0145 | `reviews_all.json` 的 findings 同步附加可选 `skillName` / `ruleSkillName` / `ruleId`（导出层，无 skill 字节不变） |
| ADR-0139（5 文件/片、lite 预算 48） | ADR-0146 | lite 档 `maxFilesPerShardLite` 缺省 10；`toolBudget.lite.maxCalls` 48 → 80（floor 2 / cap 6） |
| ADR-0078（范围正则缺省空 / exclude 优先的通用口径） | ADR-0147 | `limits.repoScan.excludeRegex` 缺省 `["^\\."]`，跳过仓库根级隐藏路径 |

## 0037 起的新增决策（不逐条列全，只作导航）

| ADR | 主题 |
|---|---|
| [ADR-0037](0037-mcp-progress-reporting.md) | MCP 上报：进度、状态与结果经进度事件流外发 |
| [ADR-0038](0038-retire-byte-gates-for-capability-assertions.md) | 退役字节门：改为结构性质 + 端到端能力断言 |
| [ADR-0039](0039-sharded-review-for-large-mrs.md) | 大 MR 第二期：按文件块分片检视 + findings 合并去重 |
| [ADR-0040](0040-codeintel-language-registry-and-config.md) | 代码智能语言注册表与 `codeintel.languages` 配置（路线 A） |
| [ADR-0041](0041-language-agnostic-symbol-model-and-multi-language-extractors.md) | 语言无关符号模型与多语言提取器（路线 B：TypeScript/JavaScript、Python） |
| [ADR-0042](0042-go-and-cpp-symbol-extractors.md) | Go 与 C/C++ 符号提取器（多语言第二批，新增 `go` / `cpp` 两个语言 id） |
| [ADR-0043](0043-review-args-echo-before-run.md) | 参数回显提前到开跑前（取代 ADR-0031 决策 1 的打印点） |
| [ADR-0044](0044-valueless-rule-skill-flags-are-ignored.md) | 规则包旗标缺值按「未传」处理（忽略但零静默；收窄 ADR-0034 的缺值口径） |
| [ADR-0045](0045-mcp-business-task-tools.md) | MCP 业务 tool：任务生命周期、片级结果与总结上报（在 ADR-0037 事件面上加业务调用层） |
| [ADR-0046](0046-configurable-max-rounds.md) | 检视轮次上限移入配置面（`limits.loop.maxRounds`，缺省 3），最后一轮强制 complete |
| [ADR-0047](0047-tolerant-model-json-extraction-and-parse-failure-visibility.md) | 模型 JSON 回复统一宽松提取（P0）；解析失败经 `phaseLog.parseFailure` 在 stderr 可见（P1） |
| [ADR-0048](0048-offline-trace-replay-and-concurrency-ramp.md) | 离线 trace 回放（指纹匹配、共享回放服务）与进程级并发阶梯（lane 隔离、模拟延迟、CI 门） |
| [ADR-0049](0049-trace-schema-v2-and-upstream-recording.md) | trace schema v2（`toolsVariants` + `toolsRef`）、lane 路径归一化、真网关录制代理；S5 rule-skill 与 S4 分片场景 |
| [ADR-0050](0050-mcp-business-tool-retry-and-timeout.md) | MCP 业务 tool：`mcp.servers.*.timeoutMs` 缺省 60 s，瞬时失败（传输 / 超时 / 5xx）最多 3 次尝试 |
| [ADR-0051](0051-llm-call-retry-and-timeout.md) | LLM 调用分层重试与请求建立超时：Agent 走 pi-ai `maxRetries`，核外一次性调用走 `shared/llm-retry.ts`；缺省 3 次尝试，smoke 不重试 |
| [ADR-0052](0052-tips-four-tier-severity-and-confidence-filter.md) | 检视意见四档严重级（P3→Suggestion）与 `limits.confidence.min` 置信度过滤（仅中文 tips，缺省 0.5） |
| [ADR-0053](0053-mcp-task-tool-fixed-settle-gap.md) | MCP 业务 tool 之间加固定 5 秒沉降间隔（`mrReviewResult`→`saveReviewSummary`、`saveReviewSummary`→`endTask`；临时措施，见待优化清单） |
| [ADR-0054](0054-mcp-business-call-log.md) | MCP 业务调用留痕写入 `<tasks 根>/<taskId>/runs/mcp.json`（四个 tool 的输入 / 输出 / 调用时间，与 session 转录同目录） |
| [ADR-0055](0055-progress-on-by-default.md) | 进度事件行缺省打印，移除 `--progress`（静音只认 `--no-progress`；取代 ADR-0016 的 TTY 自动档） |
| [ADR-0056](0056-mr-review-result-covers-files-without-tips.md) | `mrReviewResult` 覆盖率优先：无意见文件一律补发空 tips（含全被置信度过滤、同片其它文件生成失败；「有意见文件仍绝不发空包」已被 ADR-0061 取代） |
| [ADR-0057](0057-summary-covers-only-reported-findings.md) | 收尾总结按 `mrReviewResult` 实际收下的意见生成（未上报条目不计入；零上报不谎报「未发现缺陷」） |
| [ADR-0058](0058-shard-report-splits-and-retries-on-failure.md) | 片级报文生成失败后按条数二分重试（同提示词 / 同终检，最多两层；部分成功照常上报，仍失败条目逐条留痕） |
| [ADR-0059](0059-presentation-partial-degradation.md) | 呈现投影按字段部分降级：单字段翻译失败只保留该字段英文并留痕，不再整份回退；系统级失败快速短路 |
| [ADR-0060](0060-run-log-in-session-dir.md) | CLI 运行日志落到 session 同目录：stderr 全量镜像 + 未捕获异常堆栈写 `<tasks 根>/<taskId>/runs/review-pi.log` |
| [ADR-0061](0061-every-diff-file-reported-before-summary.md) | `mrReviewResult` 每文件必报：summary 前 diff 每个变更文件都有一条上报，无意见（含报文生成失败）发空 `reviewTips` |
| [ADR-0062](0062-one-shot-timeout-default-300s.md) | 一次性模型调用缺省超时 `limits.timeouts.oneShotMs` 90 s → 300 s（大 MR 报文单次可输出 1.6 万 tokens；收窄 ADR-0051 的缺省值） |
| [ADR-0063](0063-rule-skill-session-timeout-default-1200s.md) | 规则 Skill 会话缺省总超时 `limits.timeouts.skillPassMs` 600 s → 1200 s（重规则包 + 大分片下的余量；峰值仍由显式配置表达） |
| [ADR-0064](0064-finding-scope-out-of-diff-filter.md) | 非 diff 区域过滤 `limits.findingScope`（缺省开启，hunk ±10 行；新增 `OUT_OF_SCOPE` 拦截阶段） |
| [ADR-0065](0065-console-english-and-unified-tips.md) | 控制台恒英文、取消呈现翻译投影；中文 tips 由片级语义生成统一提供（业务开关无关），移除引擎回落 |
| [ADR-0066](0066-task-total-llm-usage-line.md) | 整任务 LLM 账本：`review-pi.log` 增两行 `[usage]` 总账（Agent 内 + 一次性调用，含成本），不改审计 / `run.json` / stdout |
| [ADR-0067](0067-rename-rule-flag-to-skill.md) | `--rule` 旗标更名为 `--skill`（逻辑 / 装载序 / 缺值口径不变；不保留旧别名） |
| [ADR-0068](0068-report-every-changed-file-including-filtered.md) | 变更文件全覆盖上报：被预过滤剔除的文件也发一条空 `mrReviewResult`；文件全集取过滤前 diff |
| [ADR-0069](0069-configurable-diff-exclude-globs.md) | 配置驱动的 diff 跳过 `limits.mrFilter.excludeGlobs`（新增 `exclude` 原因；被跳文件仍补空意见） |
| [ADR-0070](0070-single-file-truncation-and-tighter-diff-limits.md) | 大 MR 缺省阈值收紧（200k/80k/6 + 四条 `excludeGlobs`）；单文件超预算改为整 hunk 截取并留痕（不再报错） |
| [ADR-0071](0071-recalibrate-large-mr-defaults-for-128k.md) | 按 128k 上下文重标定大 MR 缺省阈值（分片 / 边界 / 单文件截取） |
| [ADR-0072](0072-opencode-compatible-session-export.md) | `export` 缺省返回 OpenCode 兼容会话；`--native` 切回 pi 原生转录（2026-12-21 已由 ADR-0156 修订：缺省改为统一 JSONL，新增 `--jsonl` / `--html`） |
| [ADR-0073](0073-lifecycle-session-recording.md) | 会话生命周期留痕：one-shot 与 MCP 业务调用拼成 OpenCode 时间线 |
| [ADR-0074](0074-opencode-trace-export.md) | OpenCode 兼容的 trace 导出 |
| [ADR-0075](0075-diff-too-large-skip-with-report.md) | diff 超字节门禁时跳过检视，仍上报空意见与固定总结（exit 0） |
| [ADR-0076](0076-request-timeline-for-model-calls.md) | 模型调用请求时间线：`request-timeline.jsonl`（只观测；fetch + 流 `push` 两个采集点；局部豁免时钟不落盘） |
| [ADR-0077](0077-buffered-stream-replay.md) | 流中断重放：失败响应先缓冲、不交付，本层重发（局部替代 ADR-0051 决策 3；新增 `streamAttempts` / `streamReplayBudgetMs`） |
| [ADR-0078](0078-review-scope-include-exclude-regex.md) | 检视范围正则：`--include` / `--exclude` 与 `limits.mrFilter.includeRegex` / `excludeRegex`（先白名单后黑名单；0 文件跳过检视仍上报） |
| [ADR-0079](0079-version-command.md) | 版本面：`review-pi version` / `--version`（人读单行、`--json` 含 Node 与内核四包实际版本；不加载配置；日志头与 `config show` 带版本） |
| [ADR-0080](0080-model-fallback-on-model-not-found.md) | `--model` 不可用时的前置探测与单边降级：`reviewer.modelFallback`（缺省 `off`）、只认 model-not-found、探针只做顾问、一次 run 一个生效模型 |
| [ADR-0081](0081-delivery-module-boundary.md) | 交付 module：把 `runReview` 之后的收尾从 `main` 抽进 `cli/delivery.ts`；显式输入、返回值与 ports、线性顺序、三切片迁移、输入输出逐字节不变 |
| [ADR-0082](0082-pass-assembly-context-and-descriptor.md) | pass 装配：单遍与分片共享 `ReviewRunContext` / `PassDescriptor`，`runPasses` 统一执行、回调与时序；`ReviewPassInput` 叶子不变 |
| [ADR-0083](0083-admission-as-data-and-deliver-skip.md) | 准入结果化：`runReviewOutcome` 返回 `reviewed / skipped` 数据，`runReview` 保留抛错契约；跳过交付收口到 `deliverSkip` |
| [ADR-0084](0084-stage-ledger-timings-from-run-layer.md) | 阶段账本：`ReviewRunResult.timings` 由 run 层产出，分片路径不再靠事件反推/重复计时；单遍字节不变 |
| [ADR-0085](0085-single-agent-tool-adapter.md) | 工具适配器：七工具 → `AgentTool` 只保留一份投影；预算/审计/计数由 hooks 注入 |
| [ADR-0086](0086-mcp-task-lifecycle-facade.md) | MCP 任务生命周期 facade：start/result/summary/finish 与两段沉降收进 `mcp/task-lifecycle.ts` |
| [ADR-0087](0087-retry-policy-single-source-and-dead-backoff.md) | Agent stream 重试策略单源（`reviewTurnStreamOptions`）；MCP 退避序列清死值 |
| [ADR-0088](0088-run-artifact-layout-single-source.md) | run 产物布局单源（`export/run-artifacts.ts`）；单遍记录 `baseline.transcriptPath`，读者不再反推 |
| [ADR-0089](0089-request-timeline-recorder-and-replay-policy.md) | 请求时间线 recorder：两种行与生命周期单源；replay 策略纯函数；进程级 requestId |
| [ADR-0090](0090-chinese-native-review.md) | 中文原生检视：提示词 / 候选 / tips 直接中文，删除 NON_ENGLISH 门与二次语义生成；`reviews_all.json` |
| [ADR-0091](0091-retire-presentation-layer.md) | 呈现投影层退役：`presentation` 源码 / 制品 / 配置键 / 构建腿整层删除；保留 tips 12 键类型 |
| [ADR-0092](0092-loosen-default-review-scope.md) | 放宽缺省检视范围：测试文件不再默认跳过、Markdown 不再默认排除；回放 lane 钉住旧值 |
| [ADR-0093](0093-single-source-review-model.md) | 检视模型单源（阶段 1）：忽略 `--model`、配置必须显式 `model.default`；降级键留告警、阶段 2 删除 |
| [ADR-0096](0096-phase-json-parse-retry.md) | Phase 5/6 JSON 解析失败：离线 salvage + 同会话重试 + 短窗口修复（审计可区分恢复来源） |
| [ADR-0097](0097-summary-fixed-structure-and-stars.md) | 收尾总结固定结构（总览 / 意见分布 / 速览 / 星级）：数字与星级由代码确定性计算；零意见同模板且不评星级 |
| [ADR-0098](0098-structural-reorg-diff-and-module-renames.md) | 模块结构重整：统一 `diff/` 解析层（块 / 宽松 / 头扫描 / 严格度量四视图）；解环（运行时依赖图无环）；`zonea`/`zoneb`/`experiment` 等目录改名；根层与构建清理 |
| [ADR-0099](0099-tool-code-search.md) | 八工具面：新增 `review.search_code`（仓库快照文本检索；字面/正则、glob、每文件+全局上限、预算留痕、Ledger）；取代「工具面零改动」表述 |
| [ADR-0100](0100-unified-summary-shape-except-diff-too-large.md) | 收尾总结形态统一：除超大 diff 外，零意见 / 零上报 / 无可检视文件都走四节模板（「未发现缺陷」+ ⭐⭐⭐⭐） |
| [ADR-0101](0101-retry-clean-eof-stream-truncation.md) | 干净 EOF 截断（无 `finish_reason`、body 正常读完）也纳入流重放；排除 content_filter / aborted / 无 start |
| [ADR-0102](0102-context-window-budget-and-overflow-retry.md) | 上下文窗口预算：`reviewer.contextWindow` + 发送前收窄输出；溢出 400 时减半 `max_tokens` 重试 |
| [ADR-0103](0103-honest-zero-summaries-and-count-only-star-criteria.md) | 三种「零」恢复诚实区分（保留四节结构）；星级判据只陈述计数 |
| [ADR-0104](0104-summary-output-sanitization-and-truncation.md) | 收尾总结输出面守门：结构与内容校验（表格 / 速览 / 星级）+ 截断（`finish_reason=length`）降级 + 思考 token 观测；不改请求字节与 thinking |
| [ADR-0105](0105-explicit-false-only-round-continuation.md) | Phase 6 `complete` 只认显式布尔 `false` 才续轮；缺字段 / 非布尔值按完成处理；整段不可解析仍可轮级恢复 |
| [ADR-0106](0106-tips-full-projection-with-unreported-log.md) | 取消 `reviews_tips_zh` 同行去重：tips 为全量 eligible 投影；code 不可读/上报失败仍保留；平台未收到的在 stderr 逐条标记 |
| [ADR-0107](0107-skill-get-file-pack-fallback.md) | 规则 Skill 会话的 `review.get_file` 支持包内读取：仓库缺失回退 pack 根，`skill://` 强制读包；主会话字节不变 |
| [ADR-0108](0108-skill-session-parse-retry-and-contract.md) | Skill 会话解析失败同会话重试一次；输出外壳以宿主契约为准，禁止 findings/issues/violations 等其它键 |
| [ADR-0109](0109-repo-side-model-note.md) | `--repo` 停在 base / mixed 侧时把可执行提示注入初始 user 消息；head / unknown 请求字节不变 |
| [ADR-0110](0110-semantic-aware-skill-candidate-merge.md) | 规则 Skill 候选预合并改为同根因语义判定：同文件/同 category/±5 行 + rule 或标题相似度；不同意见不再被提前吞掉 |
| [ADR-0111](0111-tip-markdown-output-formatting.md) | 上报 tips 的 `review` / `suggestion` 在输出面按 `影响评估` / `代码示例` 确定性断段；不改请求字节与候选流 |
| [ADR-0112](0112-shard-concurrency.md) | 分片检视有界并行：`limits.split.concurrency` 1–8（默认 1）、按片序聚合/回调、AsyncLocalStorage 隔离请求时间线 |
| [ADR-0116](0116-revert-compact-and-budget-defaults.md) | 全量基准显著回退：compact 与检索预算默认值回退为 off/0，功能保留 opt-in |
| [ADR-0114](0114-retrieval-budget-and-defaults.md) | 检索预算默认 3/4/40 万、`confidence.min` 0.3、`evidence.mode` warn；不做区间切片 |
| [ADR-0115](0115-oneshot-empty-reply-retry.md) | 一次性调用空 content / `finish_reason=length` 翻倍预算重试一次，`retryOnTruncation` 可关 |
| [ADR-0113](0113-stage-compression.md) | 阶段压缩默认 `compact`：合并 Phase 1+2、Phase 1 禁工具、`neededContext` 为空时跳过 Phase 4；`off` 可回滚 |
| [ADR-0117](0117-full-repo-mcp-reporting.md) | 全仓检视 MCP 上报用独立四工具（start / report / currentTips / end），复用同一 server 与 `mcp.report.task` 开关；无总结、currentTips v1 恒空 |
| [ADR-0118](0118-language-defect-checklists.md) | Phase 5 按文件语言/路径注入中文缺陷清单（初版 5 种 AST 语言，修订 2026-12-28 同步 OCR 清单并扩展 Rust，2026-12-30 补齐 C#/PHP、常见配置文件与 default 兜底，共 8 种语言 + 14 类配置）；MR / 全仓独立开关，缺省开启；`<rules for>` 分块 |
| [ADR-0119](0119-report-every-file-when-skipped.md) | 跳过检视也按变更文件逐个上报空 tips（取代 ADR-0075 的「只报首个文件」口径）；全仓零意见组同口径 |
| [ADR-0120](0120-finding-path-repair.md) | Finding 路径修复：按已知文件全集修正少量字符错误（宽松匹配 + 有界编辑距离，唯一最佳才修） |
| [ADR-0121](0121-repo-review-large-file-solo-and-80k-120k.md) | 全仓上限改为 5 文件 / 80k 组 / 120k 文件；超过组上限的单文件单独成组（soloLarge），不再整文件跳过 |
| [ADR-0122](0122-history-tips-invalidation.md) | 仓级检视历史意见失效上报：规则层（file-removed / 硬档 duplicate）+ LLM 语义裁决（edited/gone 锚点与配对疑问，四值 verdict）+ 随组流水线与续跑复用；reason 中文枚举；currentTips 携带清单，失败 fail-open 保守保留 |
| [ADR-0123](0123-coverage-repair-12-hunks-per-request.md) | coverage.repair 单请求 hunk 上限 6 → 12；2026-12-30 修订：默认 `maxRequests` 8→12、`maxChars` 24,000→36,000；补漏未覆盖原因细分为 `repair-cap` / `repair-omitted` / `repair-failed`，工具拒绝细分 `tool-cap` |
| [ADR-0124](0124-oneshot-thinking-off.md) | 一次性调用按模型前缀关闭思维链（`limits.coverage.repair.thinkingOff` + `wireExtras` + 400/422 摘除回退）；补漏/验证不再翻倍重发截断回包；补漏回包预算 8,192 → 4,096 |
| [ADR-0125](0125-diff-only-ablation.md) | 新增 `limits.retrieval.diffOnly`（缺省 false）：true 时不暴露任何 review.* 工具，模型只看 prompt 里的 diff；108 条消融 B +1.2pp，暂不设缺省 |
| [ADR-0126](0126-repo-review-retry-budget.md) | 全仓检视请求级重试恢复为首次 + 3 次、流重放 4 次；组重试缺省 3 次；新增组墙钟预算 10 分钟；空错误信息按临时失败处理 |
| [ADR-0127](0127-plain-language-review-tips.md) | `tips.review` / `tips.suggestion` 统一用简单直白的中文：先讲问题与后果，短句、不堆术语；补充完整性下限（触发条件/失败路径/关键证据不省，P0/P1 需可复核的最小失败路径） |
| [ADR-0128](0128-generic-review-suppress-p2-p3.md) | `limits.genericReview.suppress` 缺省由 P3 扩到 **P2/P3**（三类软类别），P0/P1 永不抑制；仍只影响中文 tips 与 MCP 上报 |
| [ADR-0129](0129-repo-current-tips-per-batch.md) | 仓检视 `fullRepoFilerCurrentTips` 改为按批次上报本批新增失效（服务端按 tipsId 累积），收尾只补发未上报项 |
| [ADR-0130](0130-smoke-streaming-and-thinking-probe.md) | `smoke` 增加流式探针（只支持非流式的网关直接失败）与 thinking-off 字段实测探针；verified 时自动回写配置（保注释） |
| [ADR-0131](0131-thinking-categories.md) | 新增 `limits.thinking.categories` 按调用类别控制思考；五类一次性调用缺省关（补漏/验证、候选修复、回复修复、总结、历史裁决） |
| [ADR-0132](0132-mr-review-skip-terminal.md) | 跳过检视（diff 超界 / 无可检视文件）的终态上报改用 `mrReviewSkip` 替代 `endTask`；其余业务调用、沉降、退出码不变 |
| [ADR-0133](0133-mcp-tip-skill-name.md) | MCP 检视意见增加可选 `skillName`：规则 Skill 产出的 tip 携带传入路径最后一段，由候选归并处按构造打标（不解析模型 id） |
| [ADR-0134](0134-repo-review-mcp-call-log.md) | 全仓检视补写 `<out>/runs/mcp.json`：与 PR 同形，全量记录四个全仓业务工具（含按文件上报）的输入 / 输出 / 时间 |
| [ADR-0135](0135-repo-resume-allow-config-change.md) | `repo-review --resume` 新增 `--allow-config-change`：放行 configHash（模型 / 规则包 / 运行参数），done 组保留旧结果、剩余组按新配置跑；快照与计划仍严格校验 |
| [ADR-0136](0136-repo-group-concurrency-cap-16.md) | 全仓组并发 `groupConcurrency` / `--group-concurrency` 上限 5 → 16（含 16）；缺省 5（ADR-0141），运行时调度不变 |
| [ADR-0137](0137-tasks-root-config-and-opt-default.md) | tasks 根新增配置 `tasksDir`；POSIX 上 `/opt` 可写时缺省 `/opt/review-pi/tasks`，否则 `~/.PiAgent/tasks`；优先级 `--tasks-dir` > 配置 > 缺省；`export` best-effort 读配置 |
| [ADR-0138](0138-tasks-clean-command.md) | 新增 `review-pi clean`：缺省 dry-run、`--apply` 才删；`--task` / `--older-than` / `--keep-latest` 至少一个边界；多根（`--root` / `--all-known`）、`--only-logs`、running job 与符号链接护栏；调度留在外部 |
| [ADR-0139](0139-large-mr-admission-sharding-budget.md) | 大 MR 准入、分片、lite、工具预算与时间预算 |
| [ADR-0140](0140-generic-review-suppress-rules.md) | 通用检视抑制改为 `rules` 规则列表（severity × category 可分别配置） |
| [ADR-0141](0141-accuracy-first-defaults.md) | 准确率优先缺省：stripModelPrefix=true / confidence.min=0.5 / groupConcurrency=5 / languageRules 全开 / maxShards=15 |
| [ADR-0142](0142-shard-concurrency-default-4.md) | 分片并发缺省 2 → 4（`limits.split.concurrency`） |
| [ADR-0143](0143-skill-first-candidate-priority.md) | 规则 Skill 候选优先于通用检视候选（多 skill 按 CLI 顺序第一个胜出） |
| [ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md) | 流程 Skill / 规则 Skill 分车道；MCP 拆 `skillName` / `ruleSkillName`；tips `source` 增 `flow-reviewer` |
| [ADR-0145](0145-reviews-all-skill-attribution.md) | `reviews_all.json` 增加可选 skill 归属字段（`skillName` / `ruleSkillName` / `ruleId`） |
| [ADR-0146](0146-lite-shard-files-and-tool-budget.md) | lite 分片缺省 10 文件/片；lite 工具预算 `maxCalls` 48 → 80 |
| [ADR-0147](0147-repo-scan-default-hidden-path-exclude.md) | 全仓检视缺省跳过仓库根级隐藏路径（`repoScan.excludeRegex: ["^\\."]`） |
| [ADR-0148](0148-stream-idle-timeout-and-repo-group-hard-deadline.md) | 流级空闲超时 `reviewTurnIdleMs`（缺省 180s）+ 全仓组硬时限 `groupMaxMs`（缺省 40min）；超时组 abort、记 failed、job 记 partial |
| [ADR-0149](0149-mr-hard-deadline-true-cancel-and-job-timeout-reason.md) | MR 单遍 / 分片统一总硬截止；取消真到达 Agent / one-shot；repo job 组增加 `failureReason:"timeout"` |
| [ADR-0150](0150-single-pass-deadline-race-and-skill-settle-grace.md) | 单遍 deadline 外层 race（宽限 5s）；Skill abort 后有界等待 5s；底层不响应 abort 也能收敛 |
| [ADR-0151](0151-mcp-legacy-single-skill-name-switch.md) | 临时兼容：`mcp.report.legacySkillNameOnly` 缺省 true，MCP 只发 `skillName`（规则名回填）；server 支持 `ruleSkillName` 后删除 |
| [ADR-0152](0152-output-layout-and-opinion-files.md) | 输出布局统一：任务级 `runs/` + `audit/` 双树；MR / Repo 单元布局 `runs/<kind>/<unit>/<execution>/`；`reviews_all` / `reviews_submit` / `reviews_eval` 三份意见文件；命名与兼容窗口 |
| [ADR-0153](0153-skill-only-review-mode.md) | Skill-only 检视模式：`--skill-only` 跳过通用 Phase 1–5 只跑用户 Skill；`review.submit_candidates` 输出契约、Skill 口径 Phase 6、失败语义与审计（索引行 2026-12-18 补记，合入时遗漏） |
| [ADR-0154](0154-skill-session-timeout-default-3000s.md) | 规则 Skill 会话缺省总超时 1200 s → 3000 s（高峰会话级失败复盘）；删死常量 `SKILL_PASS_TIMEOUT_MS`；组硬限 / `mrHardMs` / 单请求超时不连带调整；单请求级放宽以生产 Overlay 交付 |
| [ADR-0155](0155-review-priority-switch.md) | 检视优先级开关：`limits.reviewPriority.{mr,repo}` 三档 `precision / balanced / recall`；MR 缺省 precision、Repo 缺省 balanced；MR recall 保持 C-13 实测臂（不加 A3）；Repo balanced/recall 的 scan Phase 6 只去定性判据（合入时 0153 → 0155 改号，0153 已被 skill-only 占用） |
| [ADR-0156](0156-unified-review-session.md) | 统一检视会话：一次逻辑检视一个 `runs/session-<aggRunId>.jsonl`（JSONL 事件流 + snapshot），`limits.sessionArtifacts` 默认关闭旧 OpenCode 兼容 / trace / cwd 索引 / 独立原生转录，`run.json.sessionFile` 为入口；`export` 缺省/`--jsonl` 导出统一 JSONL，`--html` 生成 `<taskId>_session.html` 单文件回放页 |
| [ADR-0157](0157-phase6-refutation-and-finding-selection.md) | Phase 6 独立验证会话 + VerificationPack + light/deep 分层核验 + 确定性全局选择层（`findingSelection` keep/drop、shadow 双轨）；首轮覆盖 P/B/R 三档，confidence 保留概念不换新刻度；修订 2026-12-29 缺省 `confidence.min=0.55`、2026-12-30 调整为 `0.5` |
| [ADR-0158](0158-default-skip-test-files.md) | 恢复 `limits.testFiles.skip` 缺省为 `true`（回退 ADR-0092 的测试文件缺省一条；Markdown 不再默认排除保持不变） |

## 历史路径口径（ADR-0035，2026-11-03）

ADR-0035 把内核四包从「仓内源码 vendoring」改回 **npm 上游依赖**
（`@earendil-works/{pi-ai,pi-agent-core,chord,pi-telemetry}`，四包同版本成套、精确锁 `0.85.1`），
并删除 `packages/{ai,agent,chord,telemetry}` 与 `packages/review-llm`，发行面收为单包 `review-pi`。

因此 **0035 之前的 ADR** 里出现的下列写法都是**当时的形态**，今天已不存在：

| 历史写法 | 现在 |
|---|---|
| `packages/{ai,agent,chord,telemetry}/src/...`（`file:line` 引用） | npm 包 `@earendil-works/*`；npm 只发 `dist`，核对行号请回上游 tag `v0.85.1` |
| `@review-agent-pi/*` 包名 | 上游名 `@earendil-works/*`（不再发布，不再用 npm alias） |
| `pnpm build:pi` / 根 `tsconfig.base.json` | 已删除；依赖由 `pnpm install` 落位 |
| `packages/review-llm`（`profileOf` / resolver / 退役清单） | 已删除；pi 线从未接线，当前恒 `deepseek` provider |

这些记录按历史事实读，不改写。**现状**以 [`CONTEXT.md`](../../CONTEXT.md)、
[ADR-0035](0035-upstream-kernel-as-npm-deps-and-single-package.md) 与 `README.md` 为准。
