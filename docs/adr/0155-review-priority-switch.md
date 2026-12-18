# 0155. 检视优先级开关：`limits.reviewPriority`（precision / balanced / recall）

**状态**：已接受（2026-12-14，用户决策）；2026-12-18 合入 dev 时编号 0153 → 0155（0153 已被 skill-only 模式占用）
**关联**：[ADR-0038](0038-retire-byte-gates-for-capability-assertions.md)（字节门退役）、[ADR-0092](0092-loosen-default-review-scope.md)（缺省检视范围）、[ADR-0113](0113-stage-compression.md)（阶段压缩）、[ADR-0139](0139-large-mr-admission-sharding-budget.md)（分片准入）、[ADR-0146](0146-lite-shard-files-and-tool-budget.md)（lite 预算）、[ADR-0152](0152-output-layout-and-opinion-files.md)（产物布局）
**范围**：MR（diff）与 Repo（全仓）的**生成侧**提示词档位。不改呈现侧（`confidence.min` / `severity.min` / `genericReview.suppress`）、finding schema、解析与门禁结构、产物格式。

## Context

本仓在 2026-12 的实验线上测过两类召回杠杆：

- **S-09 loose（定性门）**：在 MR 系统提示与 Phase 5 范围句中允许报告「存疑设计后果」，
  以「事实+后果」交由作者确认。39 实例 × 3 reps、三判官 2/3 口径：R 30.8→34.5
  （+3.7）、P 35.0→30.7（−4.3）、B 32.8→32.5、成本 +2.7%。配置与产品缺省只差
  `emission: loose`，是**干净单杠杆**。
- **C-13 recall（范围门）**：在 MR 系统提示、Phase 5/6 与补漏/证伪器提示中放开
  「本次引入或加重」与类型禁令。全量 108 / 676 GT、单判官三轮：R 25.05→34.02
  （+8.97）、P 41.29→30.12（−11.17）、B +0.77、成本 +11.1%。该臂是多提示词
  bundle，且配置代差明显（`confidence.min 0.3`、`coverage.repair.enabled true`、
  `languageRules false`、`genericReview` 自定义抑制），绝对值不宜直接当产品承诺。

第二轮同步的桶分解进一步显示：C-13 同族 39 个中大型实例上 recall 的 B
31.35→29.28（净负）、R 只 +5.0；其余 69 个（基本 1-5 文件）分解出 R 25.7→38.7
（+13.0，单 rep 单判官，间接）。因此 recall 的收益集中在小 MR，中大型上方向不利，
不能写成「strict→loose→recall 单调阶梯」。

两条路径的提示词语义不同：MR 以 diff hunk 为锚、有「本次引入或加重」来源闸；
Repo 以仓库真实行为锚、没有来源概念，替代闸是「修复能避免真实缺陷」。因此需要
六个变体（MR×3 + repo×3），repo 侧文案是**零实测新写**。

## Decision

### 1. 配置键与缺省

新增 `limits.reviewPriority`：

```jsonc
"reviewPriority": {
  "mr": "precision",
  "repo": "balanced"
}
```

- 类型 `ReviewPriorityMode = "precision" | "balanced" | "recall"`；
- 两键各自枚举校验，单路径配置互不影响；
- **MR 缺省 `precision`** = 现行行为，逐字节冻结；
- **Repo 缺省 `balanced`** = 有意变更现行 repo 行为。它是**产品赌注**：repo 侧
  三档均无当前协议 P/R/B，balanced/recall 只有机制同构假设 + 普查语义。退路是
  `precision`；RM-03 ① 归因前置完成后重新评估缺省。

### 2. 六个提示词变体 + repo Phase 6 变体

- MR：`precision` = `SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS` 原文；`balanced` =
  S-09 实测文案（A2 + A3 + A5）；`recall` = C-13 实测文案（B1 + B2 + B3）。
- Repo：`precision` = `SCAN_SYSTEM_PROMPT` / `SCAN_PHASE_INSTRUCTIONS` 原文；
  `balanced` / `recall` = 新写草案（见 `design.md` §5）。
- 两处 base 常量逐字节冻结；变体由 `replace` 派生，测试用「replace 回原文 ==
  base」往返校验。六变体必须两两互异——**禁止假配置值**（balanced 不得静默
  复用 precision）。
- `precision` 档与 `lite` / `compact` / `testFiles.skip` / `languageRules` /
  skill brief 的叠加结果必须与现行逐字节一致。

### 3. severity 附注（A3）边界

A3（存疑设计后果通常按 P2 定级，不因存疑降 P3）只用于：

- MR `balanced`（S-09 实测臂本来包含）；
- Repo `balanced` / `recall`（草案引入「存疑设计」语义）。

**MR `recall` 不加 A3**——C-13 实测臂没有该句；加 A3 会变成未测变体。若未来
要加，按新变体进 RM-02。

### 4. Repo Phase 6 随档放宽（只去定性判据）

- `precision`：保持原句（「没有具体失败场景」判 pass=false）；
- `balanced` / `recall`：删掉「没有具体失败场景」，保留「位置不在真实文件内」
  「只有 search_code 上下文而没有代码证据」两项判据。

理由：repo balanced/recall 的 Phase 5 允许「具体行为后果」「维护性隐患」与
「存疑设计交由维护者确认」；若 Phase 6 仍以「具体失败场景」为硬门，上游放出的
候选会被下游打回。该改动是 repo 侧第三处零实测文案，纳入 RM-03 观察噪声。

### 5. 呈现侧不动

`confidence.min 0.5`、`severity.min`、`genericReview.suppress` 三档全部不变。
「均衡」= 生成宽 + 呈现分层；C-13 tips 投影（R +5.77 / B +2.27）是这一组合的
实测底座，但该投影是 benchmark 配置口径，产品缺省下的收益需复算。

## Consequences

### 正面

- 一条配置键同时覆盖 MR / Repo，三档语义可文档化；`precision` 是字节级兼容档，
  replay 与现行行为不受影响；
- `balanced` 在 MR 中大型是唯一有正面协议实测的召回档（R +3.7、B 持平、
  成本 +2.7%），适合作为 P+B 首发组合；
- Repo 缺省从 recall 收窄为 balanced，降低了「未测即默认」的激进程度；recall
  仍可作为显式 opt-in。

### 风险与限制

1. **Repo 缺省 balanced 仍是零证据产品赌注**——balanced/recall 均无 repo 侧
   P/R/B；若 repo 缺口是覆盖型（C-14 线归因、S-01 scan 义务的历史佐证），
   放宽发射门可能是安慰剂。ADR 写明退路：回落 `precision`。
2. **MR recall 区间分裂**——中大型 B 净负、小 MR 仅间接支持；档位文档禁用
   单调阶梯叙事，recommended range 写 1-5 文件。跨族「严格占优/3.6 倍」措辞
   降级为「方向不利、不建议默认」，同族直接比较待 RM-02。
3. **balanced 稳定性回退**——中间态 75→89、17/70 稳定命中被扰动、发射未命中
   27%→42%；单次检视无感，重复检视 / CI 门禁型用法是真实回退，文档标注。
4. **Repo Phase 6 放宽是第三处零实测**——不放宽则 repo balanced/recall 被下游
   打回；放宽则验证阶段少一道闸，噪声可能上升。RM-03 重点观察。
5. **C-13 配置代差**——recall 实测臂不是产品缺省配置；其 P/R 绝对值与 tips
   投影只作协议锚点。RM-02/RM-03 应在产品缺省附近复跑或记录配置差异。
6. **数据引用纪律**——P/R 禁止跨面板/跨族横比，只有 B 近似可比；面板数字见
   `evidence.md` §7.3。

### 不做什么

- 不引入第四档或运行期自动选档；
- 不改呈现侧阈值与 `genericReview.suppress`；
- 不做「balanced 静默复用 precision」的假配置值；
- 不把 repo 的 balanced/recall 宣称为已实测结论。

## Follow-up

- **RM-02**：MR 同族三臂判别实验（loose / C-13 recall 原句 / loose+类型闸组合），
  39×3 协议；另加 1-5 桶对照，验证 recall 的地盘与 balanced 的小 MR 表现；
- **RM-03**：① 零成本归因前置（现有 repo 运行审计的 not-reached / 组覆盖 /
  每组意见密度 → 覆盖型 vs 发射型）；② VUL4J 仓级口径三档对照。归因后评估
  repo 缺省是否翻转；
- 若未来给 MR recall 加 A3 或调整 repo Phase 6，按新变体重新预注册评测。

## References

- `packages/review-pi/src/loop/system-prompt.ts`（`SYSTEM_PROMPT` / `SCAN_SYSTEM_PROMPT`）
- `packages/review-pi/src/loop/phases.ts`（`PHASE_INSTRUCTIONS` / `SCAN_PHASE_INSTRUCTIONS` / `buildStageInstruction`）
- `packages/review-pi/src/run/review-pass.ts:463`（Zone A 选档点）
- `.scratch/exp-review-mode/issues/RM-01/{design,evidence,ticket,discussion}.md`
- S-09 报告：`exp-stability/.scratch/exp-stability/data/reports/20261214-s09-result.md`
- C-13 报告：`.scratch/exp-context-impact/relax-prompt-full108.md`
- 抄写源 commit：`234a6fb`（S-09）、`902b81c`（C-13）
