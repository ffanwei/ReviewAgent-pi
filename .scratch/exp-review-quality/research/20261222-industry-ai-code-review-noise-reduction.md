# 业界 AI Code Review 降噪与贴近 committer 意见的实践调研

- 日期：2026-12-22
- 分支：`exp/review-quality`
- 关联：`RQ-01`（H1 输出选择层：显著性/价值排序 + per-PR 预算 + 合并去重）、`RQ-02`（收紧“存疑也报/放开类型”提示）
- 目的：在**不增加每次 review 的模型调用次数、不增长生产 token** 的约束下，寻找降低误报、让输出更符合 committer/maintainer 会留下的评审意见的业界做法。
- 方法：三路并行网络调研——① 学术论文与工程实践；② 商业 AI review 工具官方文档；③ 开源评审 Agent 实现与 prompt。部分站点在调研环境无法使用 WebSearch，改为直接抓取论文页、官方文档与 GitHub 原始文件；厂商文档页多无更新日期，统一检索于 2026-12-22。部分 arXiv 结果为预印本或最新接收论文，具体以原链接为准。

---

## 0. 结论摘要

1. **低 precision / 高误报是行业共同难题，不是我们的模型独有**：CodeRabbit 实测 31k 条评审-反馈对中 56.3% 被拒；Mozilla/Ubisoft 的 RevMate 真实部署接受率仅 7–8%；SWR-Bench 最强组合 F1 仍只有 19.38%，低 precision 为主因。行业普遍承认“找全所有问题”与“信噪比”存在 trade-off。
2. **业界的显著性标准高度一致：不是“技术上是否真实”，而是“本次变更引入 + 有具体失败路径 + 作者知道后会不会修”**。Ellipsis、OpenAI Codex、Anthropic 官方代码评审插件、PR-Agent、Kodus 都在 prompt 中明确要求先证伪、只报可行动问题、宁可不报；这与我们 `valid_not_in_golden` 占 FP 约 70% 的根因直接对应。
3. **最便宜、最普遍的降噪手段是结构性控制，而不是事后加模型**：changed-line/hunk 锚定、按 severity 路由到 inline/摘要/不发、每 PR 评论预算、根因去重、复用已有 PR 评论与上一轮 finding、按规则/路径抑制。这些大多由确定性代码或同一轮生成完成，不增加 LLM 调用。
4. **商业工具的“学习/偏好”基本放在离线或合并后批处理**：CodeRabbit Learnings、Qodo Relevance/Rule Miner、Greptile 被忽略类型降权、Graphite 规则 acceptance rate、Baz acceptance rate 自动关停 agent。它们不回灌成每次评审的额外 LLM 调用，而是沉淀为短规则/抑制清单/路径作用域指令。
5. **需要额外 LLM 调用的方案（多 agent 评审、逐 finding verifier panel、独立 judge/rerank、combine agent）确实有精度收益，但只适合作为高风险 PR 的二道闸，不适合作为默认单次评审主路径**；在“token 不能增长”的约束下应排除。
6. **我们现有 pipeline 的对应改造点**：把显著性规则与预算放进 Phase 5（替换现有范围句，净 token 不增）；把已有 Phase 6 verdict 调用升级为“反驳式核验 + reasonCode”；再叠加 0-token 的确定性行锚点/引用校验/根因指纹去重/severity 路由。这与业界主流做法一致，也正好针对我们离线验证中暴露的短板。

---

## 1. 我们的现状与问题定义

基于 CRB 三臂（precision / balanced / recall，模型 `tencent/deepseek-v4.1-flash`，判官 `deepseek-v4-pro`）的根因分析（详见 bench 归档 `results/2026-12-19-crb-tier-dsv41/crb-tier-root-cause-analysis.md`）：

- balanced core：P 27.7 / R 65.8 / F2 51.6；候选约 8.36 条/PR，而榜单头部工具约 3–3.6 条/PR。TP/PR 已与头部持平（约 2.0–2.1），差距主要是 FP。
- FP 中约 70% 是 `valid_not_in_golden`（真实但不被 golden 收录/非本次 reviewer 会提的问题）；`wrong_claim` 仅 3–5%。问题不在“乱编”，而在“报什么、报多少”。
- 已做过的输出选择尝试：
  - 无 diff 上下文的离线 critic prompt：precision/balanced 上 AUC 与官方 F2 均未超过 confidence-only；根因是分不开 golden 与 `valid_not_in_golden`，且看不到代码 diff。
  - 跨臂多候选共识：`support≥1` 门控使 balanced core F2 +2.4pp（54.0）、recall +1.8pp，但生产需 3 次完整评审约 **3× token**，已淘汰。
  - 元数据门控（confidence/severity/rule/category）与 per-PR topK：0 token，但单独无法提升 balanced F2；仅适合作为产品精度兜底。
- 当前约束：**生产 token 不能增长**，因此后续方案必须落在“单次生成、已有调用、确定性后处理、离线学习”四类。

---

## 2. 业界量化事实

| 来源 | 关键事实 | 对我们的含义 |
|---|---|---|
| CodeRabbit 实测研究（arXiv:2607.03316，2026） | 31,073 条评审-反馈对（10,191 PR/239 仓库）：36.4% accepted、7.3% 讨论、**56.3% rejected**；拒因主要是 invalid suggestion / redundant / out of scope / 与开发者意图和习惯不符 | “真实但非 reviewer 会提”的评论被大量拒绝；去重、限域、意图对齐与可靠性是核心 |
| RevMate（Mozilla/Ubisoft 实地研究，arXiv:2411.07091） | 两个组织真实部署，生成评论接受率仅 **8.1% / 7.2%**，另有 14.6% / 20.5% 被标为有价值 tips；LLM-as-Judge 过滤也无法带来高接受率 | 不能把“自动过滤后少报”当作高接受率保证；需要生成侧与发布侧一起收敛 |
| SWR-Bench（arXiv:2509.01494） | 1000 个验证 PR；最强组合 F1 仅 19.38%，低 precision 是主因；部分方法平均每 PR 产生 7+ 条 FP；Clean-PR 上任何评论按定义即 FP；multi-review aggregation 最高提升 F1 43.67% | “宁少勿滥”是 SOTA 现实；Clean/无问题 PR 必须允许零输出；多源聚合有效但需过滤与冲突消解 |
| Google AutoCommenter（AIware'24，arXiv:2405.13565） | 部署于数万开发者；约 **80% 评论落在未修改行**；过滤未修改行后 changed files 评论比例降至 1.3%，beam search 到 3.9%；抑制 17 个 non-actionable URL 后 useful ratio 54%→66%、rater 60%→74% | changed-line/hunk 锚定是零 token 最强单杠杆；低价值规则/URL 黑名单可显著提升有用率 |
| Atlassian Comment Ranker（2025 工程博客） | 用 53K+ 内部 dogfooding 评论（以“是否引发代码修改”为标签）训练 ModernBERT 二分类器；程序中 CRR 提升到 40–45%，接近内部人类基准约 45%；PR cycle time 降约 30% | “是否触发修改 / resolution”是高质量隐式标签；可在离线训练轻量分类器，不必每次调 LLM |
| BitsAI-CR（ByteDance，arXiv:2501.15134） | 两阶段 RuleChecker + ReviewFilter；评论生成 precision 75.0%；Go 语言 Outdated Rate 26.7%；数据飞轮 | 规则清单 + 输出前过滤；以代码是否被修改作为采纳指标 |
| RovoDev（Atlassian，ICSE'26 SEIP，arXiv:2601.01129） | 不微调，采用 review-guided / context-aware / quality-checked 生成；38.70% 评论触发后续代码修改，PR cycle time -30.8%，人类评论数 -35.6% | “review guidance + context + quality check”在单次体系中也可有效；现实接受率约四成已是较好水平 |
| Automated Code Review In Practice（ICSE 2025 SEIP，arXiv:2412.18531） | 3 项目 4,335 PR；73.8% 自动评论被 resolved，但 PR 关闭时长 5h52m→8h20m；实践者报告 faulty/unnecessary/irrelevant comments | 评论被处理不等于质量高；自动评审可能增加流程负担，低严重度评论应降噪/折叠 |

> 注意：不同论文的接受率/resolved 率定义与数据源不同，不能直接横向当作同一指标比较；上表用于确认“高误报/低接受率”是普遍现象，以及各类降噪机制的存在。

---

## 3. 策略总览

| 策略 | 代表工具/来源 | 是否增加 LLM 调用 | 对我们的适用性 |
|---|---|---|---|
| 高信号生成规则：作者会不会修、先证伪、不报 style/存量/泛化防御、允许空输出 | Ellipsis、OpenAI Codex、Anthropic code-review、PR-Agent、Kodus、Qodo Precision 预设 | 否（单次 prompt 内） | **最优先**，对应 Phase 5 范围句 |
| confidence / severity 刻度锚点 + 输出后再过滤 | PR-Agent（0–10）、Anthropic code-review（0–100，≥80）、Claude Security Review（0–1，0.7 以下不报）、Codex | 否（结构化输出 + 本地阈值） | **高**，可作为 schema 与确定性门控 |
| severity 路由：高 inline、中摘要、低不发/折叠 | CodeRabbit profile（quiet/chill/assertive、inline >20 折叠）、Qodo severity routing、Copilot severity filter、Bito essential、Greptile strictness、Macroscope/Baz 最低严重度 | 否 | 高，但注意 CRB 判分读取 `reviews_all.json`，需区分 drop 与 downgrade |
| per-PR 硬预算 / top-K | PR-Agent `num_max_findings` 默认 6；Baz `Limit comments per PR`；Ellipsis 可配置“at most 5 comments”；Sourcery 自动 re-review 上限 5 | 否 | **高**，实验 1 的核心变量之一 |
| 根因去重 / 一条 finding 一个问题 / 复用已有 PR 评论与上轮 finding | Ellipsis combine/dedup；Codex dedupe by location+defect/remedy；Kodus 四类 dedup；PR-Agent persistent finding state/persistent inline comments；Cursor Bugbot 读已有 PR 评论；Devin carry-forward/duplicate check | 否（IF 用确定性指纹/分组） | **高**，0 token，可直接做确定性后处理 |
| changed-line / hunk 锚定、证据引用校验 | Google AutoCommenter、reviewdog `filter_mode=added`、Codex `code_location` 必须与 diff 重叠、PR-Agent `validate_suggestion` | 否 | 高，0 token；我们已有部分 Phase 5 约束，但需程序化校验 |
| 已有验证调用内做反驳式核验 + reasonCode | Kodus verifier（默认 keep 除非 REFUTE）、Claude Security verifier（默认 FALSE_POSITIVE，需引用 file:line 证明链）、PR-Agent confidence rubric | 否（复用 Phase 6） | **高**，实验 2；注意不要把“无法确认”都判为错误 |
| 路径作用域规则/排除项、规则 acceptance rate | CodeRabbit path_instructions/path_filters；Graphite rules/exclusions + acceptance rate；Bito/Greptile/Copilot 指令文件 | 否（短规则/配置） | 高，长期产品治理；先做小型 exclusion 清单 |
| 从 resolve/dismiss/修改行为离线学习团队偏好/抑制清单 | CodeRabbit Learnings；Qodo Relevance/Rule Miner；Greptile nitpick learning；Bito 负面反馈规则；Baz memory/acceptance 自动关停；Graphite 规则统计 | 否（离线批处理，评审时读取短规则） | 中长期高价值；解决“哪些 valid_not_in_golden 是团队不关心”的仓库差异 |
| 多 agent/独立 verifier/逐 finding 二次调用/面板投票 | Anthropic code-review 并行 subagent + 验证；Claude Security verifier panel；Kodus 多阶段；Ellipsis combine/recheck agent；Amp 每 check agent；Anthropic security-review per-finding classifier | **是**，显著 token 增长 | 当前约束下不采用；未来只考虑高风险 PR 或 top-N 候选 |

---

## 4. 关键实践拆解

### 4.1 生成侧：把“committer 会提”写成判据

**Ellipsis（最接近题意的公开 prompt 样本）**
- `find_bugs` 要求 “try to disprove it before you report... Look for the guard earlier in the call path, the caller that never passes that value, the type or the database constraint that rules the state out... Report only what survives. A false alarm costs the author time and teaches them to skip your comments”。
- 明确不报：style/naming/formatting、不认同的设计、作者没写的测试；PR 之前就存在且未被本次改动造成/恶化的 bug。
- 每条输出 severity 1–5 与 confidence；`combine_findings` 规定 “A comment ranked severity 1, or one whose reviewer ranked its confidence 1 or 2, does not post”；blocking = severity 4–5 且 confidence 4–5；与已有 open comments 同问题不发。
- 来源：https://www.ellipsis.dev/docs/code-review/find-bugs 、https://www.ellipsis.dev/docs/code-review/combine-findings

**OpenAI Codex `/review` rubric**
- 8 条标准：影响准确性/性能/安全/可维护性；discrete & actionable；修复不超出仓库既有 rigor；本次 commit 引入（pre-existing 不报）；“The author of the original PR would likely fix the issue if they were made aware of it”；不依赖未声明假设；不凭猜测说会破坏其他代码；明确非有意改动。
- “If there is no finding that a person would definitely love to see and fix, prefer outputting no findings.”
- 输出：`code_location` 必须包含 absolute_file_path + line_range，且与 diff 重叠、范围尽量 ≤5–10 行；每条带 `confidence_score 0.0–1.0`、`priority 0–3`；按 changed location + defect/remedy 去重。
- 来源：https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/review/rubric.md

**Anthropic 官方 code-review 插件**
- “CRITICAL: We only want HIGH SIGNAL issues.” 只报无法编译/解析、明确必然错误结果、可逐字引用规则的明确 `CLAUDE.md` 违规。
- 明确不报 code style/quality、依赖特定输入或状态的 potential issue、主观改进；“If you are not certain an issue is real, do not flag it. False positives erode trust and waste reviewer time.”
- 每个 issue 由独立 subagent 验证，只保留通过验证的，且每个唯一 issue 只发一条评论——代价是额外调用，当前不采用。
- 来源：https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/commands/code-review.md

**PR-Agent / Qodo Merge**
- prompt 明确 “Each issue must be discrete and actionable, not a vague concern about the codebase in general”；不报 intentional design、missing docstrings/type hints/comments/unused imports/narrower exception type（除非掩盖真实失败）。
- confidence 0–10 定义：9–10 可见代码已验证且触发场景具体；7–8 很可能但依赖 diff 外合理假设；5–6 仅可疑未验证。
- `num_max_findings` 默认 **6**；`min_finding_confidence` 默认 0（不过滤），>0 时先过滤再截断 top-K。
- 来源：https://github.com/The-PR-Agent/pr-agent/blob/main/pr_agent/settings/pr_reviewer_prompts.toml 、https://github.com/The-PR-Agent/pr-agent/blob/main/docs/docs/usage-guide/configuration_reference.md

**Kodus AI**
- verifier prompt 要求 “confirm or REFUTE its technical claim”；默认 KEEP，只有 concrete refuting evidence 才 DROP。
- DROP 条件：claim 事实错误；失败路径不可能；纯 style/naming/doc；无具体路径的 “missing X”；仓库明确意图。
- 去重四类（exact / cross-location / systemic root-cause / umbrella），并设 Jaccard≥0.3 的文本相似度 guard 否决误合并；“one problem rule”: 一条 suggestion 只能一个 defect/root cause；“Count problems by fixes, not by lines”。
- 来源：https://github.com/kodustech/kodus-ai/blob/main/libs/code-review/infrastructure/agents/prompts/verifier-prompt.ts 、https://github.com/kodustech/kodus-ai/blob/main/libs/code-review/infrastructure/agents/prompts/one-problem-rule.ts

### 4.2 发布侧：严重度路由、预算与折叠

**CodeRabbit**
- `reviews.profile`：`quiet` 只将 critical/major 行内发布，其余折叠摘要；`chill`（默认）允许 critical/major/minor 行内，inline 超过 20 条时可将低优先级移到折叠区；`assertive` 全部级别行内。
- 官方明确：“An instruction only guides the model. The profile is the structural volume control.” 推荐把格式/风格交给 linter，并给出 path instruction 示例：“Comment only on issues that block merging: bugs, security, data loss. Ignore style and formatting... Mention a repeated pattern once, at summary level.”
- `path_instructions`、`path_filters`、`.coderabbit/instructions/*.md`、code guidelines（自动识别 CLAUDE.md/AGENTS.md 等）。
- Learnings 从 PR 评论/回复提取团队偏好，按仓库/路径作用域在评论前加载；源自某 PR 的 learning 先只用于该 PR，合并后才对其他 PR 生效；支持审批延迟。
- 来源：https://docs.coderabbit.ai/configuration/guides/reduce-noise 、https://docs.coderabbit.ai/pr-reviews/review-style 、https://docs.coderabbit.ai/knowledge-base/learnings

**Qodo**
- severity 路由：High/Medium/Low 各自可设 inline/summary/both/drop；High 不可设 None；预置 Lean（全 Summary）、Balanced（High inline+summary，其余 summary）、Robust（High+Medium inline+summary，Low summary）。
- 低于 inline 阈值的 finding **仍出现在 summary，绝不整体丢弃**；`inline_comments_severity_threshold` 只影响行内。
- Relevance 用历史 PR 中相似 finding 被接受/修复/忽略情况给出高/中/低，随新合并 PR 更新；Rule Miner 只学“被接受并导致代码改动”的评论，规则修复率 <20% 自动停用、≥35% 恢复；dismiss 必须选原因（false_positive/intentional/deferred/rejected）。
- 来源：https://docs.qodo.ai/code-review/reduce-review-noise 、https://docs.qodo.ai/code-review/severity-thresholds 、https://docs.qodo.ai/code-review/relevance

**GitHub Copilot**
- 每条评论 High/Medium/Low；可配置只显示 medium+high 或 high only；`Copilot always includes high-severity comments`。
- 文档明确 re-review 可能重复之前已 resolve 或 downvote 的相同评论——说明没有持久化 finding 状态时反馈无法阻止重复噪声。
- 来源：https://docs.github.com/en/copilot/concepts/agents/code-review 、https://docs.github.com/en/copilot/how-tos/agents/copilot-code-review/using-copilot-code-review

**Greptile / Bito / Sourcery / Macroscope / Baz**
- Greptile：`strictness` 1–3、`commentTypes`（logic/syntax/style）、`ignorePatterns`；被忽略 3+ 次的非关键类型抑制，但安全漏洞、内存泄漏、死循环、空指针等永不被抑制；👍/👎 是训练信号，no reaction 视作中性。
- Bito：`suggestion_mode=essential` 只把 critical 行内，其余进 summary 的 Additional issues；负面反馈自动生成 custom rule，默认 disabled，同一问题达 3 次才启用；positive feedback 不生效；incremental review 避免重复已审代码。
- Sourcery：Quiet/Balanced/Verbose 只影响 inline，summary 和 reviewer's guide 不受影响；re-review 先核对旧评论是否修好并 resolve，不重新生成全套 inline；自动 re-review 每 PR 上限 5 次。
- Macroscope：Detection mode 分 Budget/Balanced/Precise/Ultra，`Precise` 明确 “Additional validation to reduce false positives; more time and cost”；Minimum Severity 以下不发布但保存在 Filtered Issues Details；警告过宽的指令（如 “ignore minor issues”）会误杀有效 finding。
- Baz：组织级 `Limit comments per PR`（按数量或严重度）；acceptance rate <25%（至少 10 条 finding 后）自动关闭 agent（Code Correctness 除外）；Reviewer memory 在 merge 后学习，发布前检查，若 memory 说明行为 intended 则丢弃。
- 来源：https://www.greptile.com/docs/code-review/controlling-nitpickiness 、https://docs.bito.ai/ai-code-reviews-in-git/agent-settings/repo-level-settings 、https://docs.sourcery.ai/reviews/configure/ 、https://docs.macroscope.com/code-review/detection-mode 、https://baz.ai/docs/admin/configurations

### 4.3 去重、增量与已有 PR 上下文

- **Cursor Bugbot**：读取已连接的 top-level 与 inline PR 评论，避免重复建议并基于既有反馈补充；默认 incremental（只看上次 Bugbot review 之后的改动）；配置从 base branch 读取，PR 不能改评审规则；支持 `.cursor/BUGBOT.md` 规则级联与 learned rules，规则总上限 100k 字符。
  - 来源：https://docs.grok.com/build/agents-window/bugbot
- **Devin Review**：后续 review 查重、carry-forward 旧 finding 并检查是否被新 commit 修好；可 Mark fixed / Mark invalid（附原因）；按目录作用域读取 `REVIEW.md`、`AGENTS.md`、`CLAUDE.md` 等。
  - 来源：https://docs.devin.ai/work-with-devin/devin-review
- **PR-Agent**：`persistent_finding_state` 默认 true，把 earlier findings 以 active/resolved/dismissed 状态回灌 prompt，并要求同一问题逐字复用标题/正文；`persistent_inline_comments` 用 file+anchor line+normalized body/code 的 SHA-256 指纹及 HTML marker 去重；`validate_suggestion()` 检查行号与 `existing_code` 是否和文件对应行一致。
  - 来源：https://github.com/The-PR-Agent/pr-agent/blob/main/pr_agent/algo/inline_comment_dedup.py 、https://github.com/The-PR-Agent/pr-agent/blob/main/pr_agent/algo/suggestion_checks.py

### 4.4 已有调用内的验证：反驳式核验

- **Claude Security verifier**：“Default to FALSE_POSITIVE. Rule TRUE_POSITIVE only when you have confirmed a concrete path: a real attacker-controlled source, a real dangerous operation, and no effective mitigation between them — and you can cite the file and line for each of those three claims.” 并规定 “'Looks risky', 'violates best practice', 'could be exploitable in some configuration' is a FALSE_POSITIVE.” 每个 finding 由多个独立 verifier 投票（额外调用，不采用）。
  - 来源：https://github.com/anthropics/claude-plugins-official/blob/main/plugins/claude-security/agents/scan-verifier.md
- **Kodus verifier**：占位默认 KEEP，只有能拿出反证才 DROP；这是比“无法确认就 drop”更安全的设计，避免把真实缺陷当噪声杀掉。
- **Anthropic claude-code-security-review**：主 prompt “Only flag issues where you're >80% confident of actual exploitability”；输出 `exploit_scenario`；“Below 0.7: Don't report (too speculative)”；另有 hard exclusion 正则 + 每条 finding 一次分类调用（额外调用）。
  - 来源：https://github.com/anthropics/claude-code-security-review/blob/main/claudecode/prompts.py 、https://github.com/anthropics/claude-code-security-review/blob/main/claudecode/findings_filter.py

### 4.5 学习闭环与评测指标

- 业界越来越多用“是否触发修改 / 是否被 resolve / 是否被 dismiss”而不是评论数量或 BLEU 衡量质量：
  - Atlassian ranker 以“是否导致代码修改”作标签，CRR 40–45%；
  - BitsAI-CR 用 Outdated Rate（评论后代码是否被修改）；
  - RevMate 区分 accepted vs valuable tips；
  - Qodo Rule Miner 以“接受并导致代码改动”为信号，忽略纯称赞/提问/minor nitpick；
  - CodeRabbit 拒绝预测轻量模型（约 76% F1）也说明可以通过离线学习利用反馈。
- 评测需防“金标不完整/标签噪声”：Beko/EASE 2026 研究指出 LLM-as-a-Judge 与人工标签一致性仅约 0.44–0.62；resolve/ignore 也受上下文、优先级、工作流影响。我们的 CRB `valid_not_in_golden` 占比高，正是“金标不完整”的直接体现；应同时看 CRB、AACR、真实 PR 的人抽样/反馈，避免只对 CRB 过拟合。

---

## 5. 商业/开源工具机制速查表

| 工具 | 降噪/对齐机制 | 文档 |
|---|---|---|
| CodeRabbit | profile 三档、inline >20 折叠、path instructions/filters、learnings、自动暂停 | https://docs.coderabbit.ai/configuration/guides/reduce-noise |
| Qodo / PR-Agent | severity routing、Relevance 历史学习、Rule Miner、PR-Agent `num_max_findings=6`、`min_finding_confidence`、fingerprint 去重、persistent finding state | https://docs.qodo.ai/code-review/reduce-review-noise 、https://github.com/The-PR-Agent/pr-agent |
| Graphite Diamond | 规则+排除项分开、规则 acceptance rate、反馈学习、只关注 real bugs | https://graphite.dev/docs/ai-review-customization |
| Cursor Bugbot | 读已有 PR 评论去重、incremental、base-branch 配置、learned rules、PR 大小限制 | https://docs.grok.com/build/agents-window/bugbot |
| Greptile | strictness 1–3、commentTypes、被忽略类型自动降权（安全类永不抑制）、👍/👎 学习 | https://www.greptile.com/docs/code-review/controlling-nitpickiness |
| Ellipsis | find_bugs 先证伪、severity/confidence 双门槛、combine 去重/限 5 条、与 open comments 去重 | https://www.ellipsis.dev/docs/code-review/find-bugs |
| Anthropic code-review | HIGH SIGNAL only、confidence≥80、不确定不报、验证 subagent（额外调用） | https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/commands/code-review.md |
| OpenAI Codex `/review` | writer-would-fix rubric、code_location 与 diff 重叠、按 defect/remedy 去重、confidence/priority | https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/review/rubric.md |
| GitHub Copilot | High/Medium/Low severity 过滤、suggested changes、仓库/路径 instructions | https://docs.github.com/en/copilot/concepts/agents/code-review |
| Baz | Limit comments per PR、最低严重度、acceptance auto-disable、memory | https://baz.ai/docs/admin/configurations |
| Macroscope | Budget/Balanced/Precise/Ultra、min severity → Filtered Issues Details、自定义指令 | https://docs.macroscope.com/code-review/detection-mode |
| reviewdog | `filter_mode=added` 等纯确定性行过滤、level/fail_level | https://github.com/reviewdog/reviewdog |
| Kodus | verifier 反驳式核验、四类 dedup、one-problem rule、severity 独立分类 | https://github.com/kodustech/kodus-ai |

---

## 6. 对 ReviewAgent-pi 的落地建议

### 6.1 原则

1. **把“选择”放进能看到代码上下文的生成侧**：我们的离线 critic 失败证明只看 finding 文本无法区分 golden 与 `valid_not_in_golden`；业界同构做法是在 reviewer prompt 内先证伪、按“作者会不会修”筛选，而不是事后外部 rerank。
2. **单次调用内完成“生成 + 自检”**：Phase 5 与 Phase 6 本来就有调用，只改提示词/输出 schema，不新增阶段；注意用替换现有长句而非无脑追加，控制 prompt token 净变化。
3. **确定性规则兜底**：行号/hunk 锚点、evidence 代码引用匹配、根因/修复指纹去重、per-PR 预算、severity 路由全部可在无 LLM 成本下执行。
4. **区分“正确性”和“显著性”**：Phase 6 保留 `evidence_ok`（事实/证据是否成立）与 `salience`（是否值得 committer 评论）两个维度；不要把“无法确认”一律当“反驳成功”。

### 6.2 实验 1：Phase 5 生成期“限额 + 显著性”变体（首选）

在 balanced 档上增加实验开关（例如走现有 `priorityExperiment` 机制，不改缺省字节），**替换** Phase 5 / system 范围句，要点：

- 只报满足全部条件的问题：本次 diff 引入/加重、有具体触发场景/失败路径、有实质后果、**作者知道后会修**；无符合项返回空，不凑数；
- 不报：style/naming/formatting/docs/测试缺失、泛化防御性校验（missing check/rate limit/auth）、可观测性/日志、设计偏好/替代实现、仅凭猜测的边界情况、存量问题；
- 每个 PR 最多 K 条（先 K=5，通过后测 K=3），同根因合并为一条并列出受影响位置，按影响排序；
- confidence/severity 给刻度锚点（参考 PR-Agent：0.9–1.0 可见代码已确认且触发场景具体；0.7–0.8 很可能但依赖 diff 外合理假设；0.5–0.6 仅可疑未验证）；
- 一条 finding 只对应一个 root cause / 修复动作；修复方案无法从已读代码确定就省略，不硬编。

**评测口径**：CRB 50 PR、同模型 `tencent/deepseek-v4.1-flash`、`testFiles.skip=true`、判官 `deepseek-v4-pro`；对比 `work/arms/tier-balanced` 基线（core 27.7/65.8/51.6）。记录 strict/core/all P/R/F2、候选数/PR、audit input/output/cacheRead、耗时；验收目标 core F2≥54、P≥40%、R 不明显回退、平均 token 不高于基线。CRB judge 读取 `reviews_all.json`，若要保留产品摘要需明确“低价值是否写入 reviews_all”的口径。

### 6.3 实验 2：复用 Phase 6 验证调用做反驳式核验

不新增调用，只改 Phase 6 判句与输出字段：

- 要求对每条候选先列出关键前提，再在 diff/上下文中找反证（guard/caller/类型约束/测试/注释意图），能引用 file:line 证明前提不成立才 `pass=false`；
- 规则区分 reasonCode：`wrong_claim` / `no_concrete_failure` / `generic_advice` / `style_nit` / `out_of_hunk` / `not_introduced` / `valid_but_low_value`；
- `valid_but_low_value` 可交由可配置门槛（产品 precision 档可过滤，recall 档保留到 summary）。

### 6.4 确定性后处理（0 token）

- 校验 finding 的 `file:line` 在本次 diff hunk 内；evidence 引用片段与文件/行一致；不满足丢弃或降级；
- 对 `file + line + normalized title/body + fix` 做指纹，跨 shard/多位置按 root cause 合并；
- per-PR 预算 + severity 路由：高严重度 inline，低严重度折叠/仅记录；
- 结合已有 confidence/rule/category 门控作为产品精度兜底。

### 6.5 中长期：反馈与仓库偏好（离线，不在线加调用）

- 记录 finding 的 dismiss/resolve/代码是否被后续 commit 修改（outdated / acceptance），按规则/路径/类别统计 acceptance rate；
- 借鉴 Bito/Graphite/Qodo：低 acceptance 规则自动降权/停用，但安全/数据丢失/崩溃类保留人工确认；
- 把反馈沉淀为短规则/path-scoped 指令，在评审时按路径匹配注入，而不是把全部历史塞进 prompt。

### 6.6 不采用（当前 token 约束）

- 多 agent 评审/多模型投票、独立 critic/reranker、逐 finding 二次分类调用、verifier panel、Amp 每 check 独立 agent 等；
- 跨臂共识在生产约 3× token，已淘汰。

---

## 7. 风险与局限

1. **厂商自述偏向**：CodeRabbit/Qodo/Greptile 等文档是产品机制说明，未公开内部阈值/模型实现，不能把其宣传效果外推为我们的预期收益。
2. **研究口径差异**：accepted/resolved/CRR/Outdated Rate 定义各不相同；Beko/EASE 2026 显示 LLM judge 与人工一致性有限，任何自动指标都不是绝对真值。
3. **review 的金标天然不完整**：CRB 的 `valid_not_in_golden` 占比高，部分真实 bug 不在 golden；优化 precision 时需定期人工抽样，避免把有价值的真 bug 一并砍掉。
4. **过宽 exclusion 会误杀**：Macroscope/Graphite 都提醒宽泛的自然语言抑制（如“ignore minor issues”）可能压制有效 finding；排除项应写窄、带路径/语言作用域，并有 acceptance rate 监控。
5. **折叠 vs 删除口径**：CodeRabbit/Qodo/Bito 把低严重度保留在 summary/明细中，不等于减少 `reviews_all` 候选；我们的 CRB 指标对 `reviews_all` 计分，实验需明确是否 drop、downgrade 或只在产品呈现层折叠。

---

## 8. 参考链接

**论文/工程数据**
- Automated Code Review In Practice：https://arxiv.org/abs/2412.18531
- RevMate（Impact of LLM-based Review Comment Generation in Practice）：https://arxiv.org/abs/2411.07091
- Is Agentic Code Review Helpful?（CodeRabbit 反馈研究）：https://arxiv.org/abs/2607.03316
- SWR-Bench：https://arxiv.org/abs/2509.01494
- BitsAI-CR：https://arxiv.org/abs/2501.15134
- Google AutoCommenter：https://arxiv.org/abs/2405.13565
- RovoDev Code Reviewer：https://arxiv.org/abs/2601.01129
- Atlassian Comment Ranker：https://www.atlassian.com/blog/how-we-build/ml-classifier-improving-quality
- Claude Security / Anthropic code-review / claude-code-security-review：
  - https://github.com/anthropics/claude-plugins-official/blob/main/plugins/claude-security/agents/scan-verifier.md
  - https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/commands/code-review.md
  - https://github.com/anthropics/claude-code-security-review/blob/main/claudecode/prompts.py

**产品官方文档**
- CodeRabbit：https://docs.coderabbit.ai/configuration/guides/reduce-noise 、https://docs.coderabbit.ai/pr-reviews/review-style 、https://docs.coderabbit.ai/knowledge-base/learnings
- Qodo：https://docs.qodo.ai/code-review/reduce-review-noise 、https://docs.qodo.ai/code-review/severity-thresholds 、https://docs.qodo.ai/code-review/relevance
- Graphite：https://graphite.dev/docs/ai-review-customization
- Cursor Bugbot：https://docs.grok.com/build/agents-window/bugbot
- Greptile：https://www.greptile.com/docs/code-review/controlling-nitpickiness
- Bito：https://docs.bito.ai/ai-code-reviews-in-git/agent-settings/repo-level-settings
- Sourcery：https://docs.sourcery.ai/reviews/configure/
- Macroscope：https://docs.macroscope.com/code-review/detection-mode
- Baz：https://baz.ai/docs/admin/configurations
- GitHub Copilot：https://docs.github.com/en/copilot/concepts/agents/code-review
- Devin Review：https://docs.devin.ai/work-with-devin/devin-review

**开源实现 / prompt**
- OpenAI Codex review rubric：https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/review/rubric.md
- PR-Agent：https://github.com/The-PR-Agent/pr-agent
- Kodus AI：https://github.com/kodustech/kodus-ai
- Ellipsis：https://www.ellipsis.dev/docs/code-review/find-bugs 、https://www.ellipsis.dev/docs/code-review/combine-findings
- reviewdog：https://github.com/reviewdog/reviewdog
- Danger JS：https://danger.systems/js/
- Semgrep Assistant：https://semgrep.dev/docs/semgrep-assistant/overview
