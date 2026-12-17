# Q15 真实夹具回归 · 2026-12-17

模型：`deepseek-v4.1-flash`（Volcengine 网关，配置取自用户 PiAgent2，临时配置
在 `%TEMP%`，key 不入仓库）。skill-only 配置口径：`lite.mode = "on"`（真跑验证
压制）、无 `limits.findingScope` 键（验证 skill-only 默认关）、其余 limits 沿用
lite-probe 已验证值。

## ① large-mr（9 文件）三组对比

| 组 | 来源 | findings | 主会话请求 | Skill 请求 | 成本 |
|---|---|---|---|---|---|
| 默认（full，12-15 基线） | lite-probe/full-* | 52 | 6 阶段 × 2 片 | 0 | $0.0210 |
| lite（12-15 基线） | lite-probe/lite5-* | 44 | P5/P6 × 2 片 | 0 | $0.0164 |
| **skill-only（本次）** | skillonly-regression/large-mr | **74** | **7（全部 Phase 6）** | **24** | $0.0401 |

skill-only 断言（全部 PASS）：

- 片内审计 `phaseLog` 只有 Evidence Verification，且相位请求数 = requests 数
  （通用 Phase 1–5 请求 = 0）；
- `audit.skillOnly` 在场（skippedPhases [1..5] / phaseProfile / shardCount 2 /
  skillCount 1），`audit.lite` 缺席（lite=on 被压制）；
- `skillPassLog`：两片各一条 `general-code-review`，`submission: "tool"`、
  无 `coverageMissing`（覆盖证明完整）、无 reject；
- `reviews_all.json` 74 条 findings 全部带 `ruleSkillName`（source 只含 rule，
  无 NONE / 无 flow）；
- verifyFallback = false（Phase 6 正常给出裁决）。

与基线对比（行重叠 ±2）：

- skill-only 覆盖 full5 的 50/52（96%）、lite5 的 42/44（95%）；
- 额外 24 条为规则 Skill 口径下的存量 / 规则类问题（Q2 设计意图：SKILL.md
  有最终解释权，通用「不报存量」口径不适用）；
- full5 有 8 条未被 skill-only 覆盖，全部是「可靠性」类（并发 / 幂等 /
  忽略返回值），其中 worker.go:53 与 skill-only 的 :66 为同一根因不同行锚；
  其余为 general-code-review 12 条 GEN 规则未锚定的口径差（用户选的 Skill
  决定覆盖面，宿主不补通用意见——符合 Q1「不回退通用」）。

## ② synthetic-defect-resource-leak（GEN-RES-001）

`--skill-only --rule-skill general-code-review --config <临时>`：

- exit 0，20s，**判定：捕获**；
- 命中：`service/cmd/config.go:7` P1「os.Open 打开的文件句柄从未关闭」
  `rule = GEN-RES-001`，matchedBy = rule（真值区间 6–17）；
- 审计：phaseLog 只有 Evidence Verification（1 请求）、skillOnly 在场、
  lite 缺席、`submission: "tool"`、无 coverageMissing、无 reject；
- 归档：`repo-diff-skill-result/synthetic-defect-resource-leak/20261217-160625/`。

## ③ real-defect-url-injection（VUL4J-38 / CVE-2014-4172）

`--skill-only --rule-skill general-code-review --config <临时>`（VUL4J-38 快照
从主检出物化进本 worktree `.cache`，gitignored）：

- exit 0，87s，**判定：捕获**；
- 命中 2 条（matchedBy = location，均落在真值位置）：
  - P0 `AbstractUrlBasedTicketValidator.java:147` 拼装校验 URL 时不再对参数值
    做 URL 编码，ticket 可注入任意查询参数；
  - P2 `AbstractUrlBasedTicketValidator.java:113` 编码职责分散，customParameters
    等来源的值不再被编码；
- 审计：phaseLog 只有 Evidence Verification（5 请求 = Phase 6 核验工具轮）、
  skillOnly 在场、lite 缺席、`submission: "tool"`；
- 归档：`repo-diff-skill-result/real-defect-url-injection/20261217-161207/`。

## 结论

Q15 验收矩阵全绿：真实缺陷命中（合成 + 历史 CVE 各一）、请求计数
（通用 Phase 1–5 = 0、Skill > 0）、输出契约（source 只含 rule /
submission=tool / 覆盖证明完整）。**不对 finding 数设硬门槛**（约定），
数量对比仅作记录。总真实花费 ≈ $0.06。
