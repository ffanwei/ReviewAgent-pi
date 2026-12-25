# 带代码上下文的 Phase 6 反驳式核验 + 全局排序/取舍：业界实践与开源方案

- 日期：2026-12-22
- 分支：`exp/review-quality`
- 背景：P 档 `precision-confidence` 实验运行期间的前瞻调研；目标是评估“不新增生成调用、复用现有 Phase 6 + 确定性全局取舍”的可行方案。
- 说明：本环境 WebSearch 不可用（403）；以下基于本分支已归档的业界调研（`20261222-industry-ai-code-review-noise-reduction.md`）及公开文档/开源仓库内容整理，未做新的在线检索。

## 0. 结论

1. **“反驳式核验”和“全局排序/取舍”在业界是两件不同的事**：
   - 反驳式核验解决**事实/证据是否成立**（wrong claim、失败路径不成立、diff 外/存量问题）；
   - 全局排序/取舍解决**真实但低价值/非 reviewer 会提的问题**（`valid_not_in_golden` 的主体），需要 PR 级上下文、跨候选比较和预算/路由。
2. **最接近我们零额外调用目标的做法是 Kodus 的 verifier + Ellipsis 的先证伪 + OpenAI Codex 的 diff 锚定**：
   - Kodus：`confirm or REFUTE`，默认 KEEP，只有 concrete refuting evidence 才 DROP；
   - Ellipsis：报告前主动找 guard/caller/类型或数据库约束，只有 survive 的才报告，并限制 comment 数量；
   - Codex：code_location 必须与 diff 重叠、按 changed location + defect/remedy 去重、confidence/priority 结构化。
3. **开源工具里最值得借鉴的是 `qodo-ai/pr-agent`、`kodustech/kodus-ai`、`openai/codex` review rubric、Anthropic 的 code-review/security-review prompt**；CodeRabbit/Cursor Bugbot/Graphite/Macroscope 等核心实现闭源，只能参考公开产品机制。
4. **业界公开分享的全局排序/取舍做法**：
   - CodeRabbit：profile 是“结构性 volume control”，inline >20 条折叠低优先级，path instructions/filters + learnings；
   - Qodo：severity 路由到 inline/summary/drop，`num_max_findings` 默认 6，`min_finding_confidence`，Relevance 按历史接受/修复/忽略评分，Rule Miner 自动停用低接受率规则；
   - Atlassian：用 53k+ 内部评论训练 ModernBERT 离线 ranker，标签为“是否引发代码修改”，CRR 40–45%；
   - Graphite/Cursor/Baz/Greptile：规则/排除项分离、已有评论去重、接受率自动降权/停用、记忆/反馈闭环。
5. **给我们的落地方案**：
   - Phase 6 复用同一调用，升级为“反驳式核验 + 结构化裁决/reasonCode + salience（值得评论度）”，默认 KEEP 除非给出 file:line 级反证；
   - 分片合并后做一次 PR 级**确定性全局排序/取舍**（severity/校准 confidence/verifier salience/重复根因/行锚点/预算），不增加 LLM 调用；
   - 离线用反馈（accepted/resolved/dismissed/是否触发代码修改）学习轻量 ranker 或路径规则；在线只读短规则；
   - 不建议在 token 约束下默认启用多 verifier panel / 每 finding 二次分类，除非只对高风险 PR top-N 使用。

## 1. 反驳式核验：业界怎么做

| 工具/来源 | 核验机制 | 是否代码上下文/diff | 额外 LLM 调用 | 可借鉴点 |
|---|---|---|---|---|
| Kodus AI（开源） | verifier prompt：确认或 REFUTE technical claim；默认 KEEP；只有 claim 事实错误、失败路径不可能、纯 style/naming/doc、无具体路径的 missing X、违反仓库意图才 DROP；另有四类 dedup + one-problem rule | 是（读取 diff/代码上下文） | 是（finder→verifier 多阶段） | **默认 KEEP + 具体反证才 DROP**；code-aware；避免“不确定就杀” |
| Anthropic code-review 插件（开源 prompt） | 只报 HIGH SIGNAL；每个 issue 由独立 subagent 验证；不确定不报 | 是（subagent 读代码） | 是 | 高信号标准 + 独立验证；可把验证合并进已有 Phase 6 |
| Anthropic Claude Security Review（开源 prompt） | 默认 FALSE_POSITIVE；必须引用 source→dangerous op→无缓解三段的 file:line 才 TRUE_POSITIVE | 是 | 是（per finding / panel） | 结构化“反证链”；但对普通 review 过严，会误杀 |
| Ellipsis `find_bugs`（闭源，公开 prompt 要点） | 报告前 try to disprove：找 guard/caller/类型/数据库约束；report only what survives；不报 style/设计偏好/存量 | 是（生成/核验阶段有代码上下文） | 同一生成流程内（非独立 panel） | 把反驳前移到生成/核验 prompt；允许零输出 |
| OpenAI Codex `/review`（开源 rubric） | 作者会不会修；code_location 与 diff 重叠且尽量 ≤5–10 行；按 changed location+defect/remedy 去重；confidence_score+priority | 是 | 取决于调用架构（prompt 本身开源） | diff 锚定、去重键、confidence/priority 字段设计 |
| PR-Agent / Qodo Merge（开源） | discrete & actionable；confidence 0–10 刻度；`validate_suggestion()` 校验行号/代码片段；`persistent_finding_state`；fingerprint 去重 | 是（diff/patch + 文件行校验） | 通常单次 review（多模型/自反思可选） | 确定性锚点校验 + 持久化/指纹去重 + 预算 |
| Macroscope Precise（闭源） | Precise 模式增加额外 validation 降低 FP（更多时间/成本） | 是 | 是 | “额外验证”的代价与效果权衡；可只用于高风险 PR |
| RevMate（论文） | LLM-as-judge filter 仍只有约 7–8% 接受率 | 是 | 是 | 仅靠 verifier 过滤无法解决“真实但非金标/意图不符” |

## 2. 全局排序/取舍：业界怎么做

| 工具/来源 | 机制 | 额外调用 | 借鉴 |
|---|---|---|---|
| CodeRabbit | profile quiet/chill/assertive；inline >20 折叠低优先级；path instructions/filters；Learnings 按仓库/路径注入 | 否 | 结构性 volume control + 路径规则；低严重度可折叠到摘要而非硬删 |
| Qodo | severity 路由 inline/summary/drop；`num_max_findings=6`、`min_finding_confidence`；Relevance 按历史相似 finding 的接受/修复/忽略评分；Rule Miner 按接受率启停 | 否（离线学习） | 排序特征 + 预算 + 历史 acceptance；低于 inline 阈值仍可进 summary |
| Atlassian Comment Ranker | 53k+ 内部评论训练 ModernBERT 二分类（是否引发代码修改）；CRR 40–45% | 离线训练，在线轻量模型 | “是否触发修改”是高质量隐式标签；可训练便宜 ranker |
| Ellipsis `combine_findings` | severity 1 或 confidence 1–2 不发；blocking 需 severity 4–5 且 confidence 4–5；与已有 open comments 同问题不发；团队可限 at most 5 | 同一流程 | 多维度阈值 + 已有评论去重 + 数量上限 |
| Graphite Diamond | 规则 + exclusions 分开；规则 acceptance rate；只关注 real bugs | 否 | 规则维度统计反馈，自动降权 |
| Cursor Bugbot | 读已有 PR top-level/inline 评论去重；incremental；base-branch 配置；learned rules | 否 | 防止重复评论；只审增量 |
| Baz | Limit comments per PR；最低严重度；acceptance rate <25%（至少 10 条后）自动关闭 agent；Reviewer memory 检查 intended behavior | 离线 memory | 按 PR 限额；memory 在发布前拦截“已知 intentional” |
| PR-Agent | `num_max_findings` 默认 6；按 confidence 过滤后 top-K；persistent finding state | 否 | 预算与去重是确定性的 |
| reviewdog / Danger | changed-line filter、level/fail_level、确定性规则 | 否 | 纯确定性行/规则兜底 |

## 3. 开源实现与可复用组件

| 项目 | 地址 | 能力 | 注意 |
|---|---|---|---|
| Qodo PR-Agent | https://github.com/qodo-ai/pr-agent（旧 The-PR-Agent/pr-agent） | review prompt + confidence rubric、num_max_findings、min_finding_confidence、suggestion 校验、fingerprint/persistent state | 没有公开的强“带代码上下文独立反驳 verifier”；偏 prompt + 确定性后处理 |
| Kodus AI | https://github.com/kodustech/kodus-ai | finder→verifier（confirm/refute）→dedup→severity；one-problem rule；多阶段 agent | 多 LLM 阶段成本高；可抽取其 verifier prompt 与决策原则合入我们 Phase 6 |
| OpenAI Codex | https://github.com/openai/codex | review rubric、diff overlap、confidence/priority、去重键 | review prompt 可借鉴，不是现成 ranker |
| Anthropic claude-plugins-official | https://github.com/anthropics/claude-plugins-official | code-review (HIGH SIGNAL + subagent 验证)；security-review (scan-verifier 默认 FALSE_POSITIVE + panel) | 额外调用；适合做高风险/安全专项参考 |
| Anthropic claude-code-security-review | https://github.com/anthropics/claude-code-security-review | >80% exploitability、exploit_scenario、<0.7 不报、per-finding classifier | 安全场景过严，不适合直接当通用 review 规则 |
| reviewdog | https://github.com/reviewdog/reviewdog | filter_mode=added、level/fail_level 确定性过滤 | 无 LLM，只做行过滤/门禁 |

## 4. 可选方案对比（针对 ReviewAgent-pi）

### 方案 A：单次 Phase 6 内“反驳式核验 + salience 裁决”（优先）

- 输入：同会话已有 diff/检索上下文 + 候选清单；要求每条候选输出：
  - `verdict`: KEEP / DROP / DOWNGRADE
  - `reason_code`: wrong_claim / impossible_failure_path / out_of_hunk / not_introduced / generic_advice / style_nit / duplicate_root_cause / valid_but_low_salience
  - `counter_evidence`: file:line + 代码事实（DROP 必填；无具体反证默认 KEEP）
  - `salience` (0–1) 或 `worth_commenting`（是否值得 committer 留评论）
  - `canonical_location`（跨文件同根因主位置）
- 目标：不新增调用；用上下文反证砍掉 wrong/style/generic/存量，同时用 salience 处理 `valid_not_in_golden`。
- 风险：单次调用可能过度自信；需默认 KEEP + 严格 reason 约束；输出 schema 需要与现有 Phase 6 verdict 兼容。

### 方案 B：Phase 6 判定 + 分片合并后确定性全局排序（推荐组合）

- 保留 Phase 6 事实核验；合并后做 PR 级：
  1. 行锚点/diff hunk 校验；
  2. 同根因/相同修复指纹去重（跨 shard）；
  3. 特征打分：severity、confidence、verifier salience、rule family、是否核心类别、是否重复、PR 大小；
  4. 预算/路由：top-K 或阈值，低 salience 只留摘要/丢弃（按产品口径）；
- 0 额外调用；可离线回放调阈值；比纯 prompt 更可控。

### 方案 C：额外 verifier/ranker 调用（仅在约束放宽时）

- 如 Anthropic subagent / Macroscope Precise / verifier panel；精度可能提高，但 token/时延上升；
- 只适合高风险 PR top-N 或安全专项；当前用户约束下不作为默认。

### 方案 D：离线学习 ranker/规则

- 记录评论后续是否被 resolve/dismiss/代码修改（Atlassian CRR / BitsAI Outdated Rate）；
- 训练轻量 logistic/GBDT/ModernBERT 或维护 path-scoped 规则；
- 解决仓库差异和团队偏好，不增加在线 LLM 调用。

## 5. 对我们的落地顺序建议

1. 先把 Phase 6 prompt/schema 改为“反驳式核验 + reasonCode + salience”，利用现有调用；用 CRB 1A/1B 和 baseline P 候选离线/小样本验证是否能在不伤 TP 的情况下减少 FP。
2. 合并层加确定性全局排序/预算（0 调用），先做 top-K/阈值敏感性分析，避免硬编码不可解释的策略。
3. 缺口的 `valid_not_in_golden`（真实但非人工评论）主要靠 salience 判断；1A/1B 证明单纯生成期 prompt 不可解，需要上下文/历史反馈/更强模型或人工偏好数据。
4. 如果未来允许少量额外调用，只对高风险 PR / top-N 候选加一轮独立 verifier，避免全量多花 token。

## 6. 参考来源

- CodeRabbit reduce-noise：https://docs.coderabbit.ai/configuration/guides/reduce-noise
- CodeRabbit review style：https://docs.coderabbit.ai/pr-reviews/review-style
- Qodo reduce noise：https://docs.qodo.ai/code-review/reduce-review-noise
- Qodo severity thresholds：https://docs.qodo.ai/code-review/severity-thresholds
- Qodo relevance：https://docs.qodo.ai/code-review/relevance
- PR-Agent：https://github.com/qodo-ai/pr-agent
- Kodus AI：https://github.com/kodustech/kodus-ai
- Anthropic code-review：https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/commands/code-review.md
- Anthropic security scan verifier：https://github.com/anthropics/claude-plugins-official/blob/main/plugins/claude-security/agents/scan-verifier.md
- Anthropic claude-code-security-review：https://github.com/anthropics/claude-code-security-review/blob/main/claudecode/prompts.py
- OpenAI Codex review rubric：https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/review/rubric.md
- Ellipsis find-bugs：https://www.ellipsis.dev/docs/code-review/find-bugs
- Ellipsis combine-findings：https://www.ellipsis.dev/docs/code-review/combine-findings
- Atlassian Comment Ranker：https://www.atlassian.com/blog/how-we-build/ml-classifier-improving-quality
- Graphite AI review customization：https://graphite.dev/docs/ai-review-customization
- Cursor Bugbot：https://docs.grok.com/build/agents-window/bugbot
- Greptile nitpickiness：https://www.greptile.com/docs/code-review/controlling-nitpickiness
- Baz configuration：https://baz.ai/docs/admin/configurations
- Macroscope detection mode：https://docs.macroscope.com/code-review/detection-mode
- reviewdog：https://github.com/reviewdog/reviewdog
- SWR-Bench：https://arxiv.org/abs/2509.01494
- CodeRabbit 实测研究：https://arxiv.org/abs/2607.03316
- RevMate：https://arxiv.org/abs/2411.07091
- BitsAI-CR：https://arxiv.org/abs/2501.15134
