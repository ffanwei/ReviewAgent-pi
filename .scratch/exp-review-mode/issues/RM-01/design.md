# RM-01 设计 · P/R 优先级开关（第三轮定版：repo 缺省 balanced）

> 基底：`exp/review-mode` @ `8562dd8`（v0.7.5）。已核：`buildStageInstruction`
> 4 参签名（`phases.ts:143`）、Zone A 选档点（`review-pass.ts:463`）、
> S-01 逐文件义务在位、无 promptMode / emission / commit 模式——干净基底。
> ⚠️ **不要 cherry-pick `234a6fb`（S-09）或 `902b81c`（C-13）**——各自长在实验分支
> 栈上（S-09 含 S-08 的 6 参签名上下文）。全部文案从本文档逐字取。
>
> **第三轮定版（2026-12-14，用户决策）**：repo 缺省 `balanced`；MR recall 不加
> A3（严格等于 C-13 实测臂）；scan Phase 6 对 repo balanced/recall 只去定性判据。
> **数据纪律**：档位叙事只按 evidence §7.1/§7.3 的分面板锚点；P/R 禁止跨面板
> 横比（§7.2，只有 B 近似可比）；禁「strict→loose→recall 单调阶梯」。

## 1. 键设计

```jsonc
"limits": {
  "reviewPriority": {
    "mr": "precision",    // 缺省（= 现行行为）
    "repo": "balanced"    // 缺省（有意变更；产品赌注，退路 precision）
  }
}
```

- 类型：`ReviewPriorityMode = "precision" | "balanced" | "recall"`；
  `ReviewPriorityLimits { readonly mr: ReviewPriorityMode; readonly repo: ReviewPriorityMode }`；
- 校验：两键各自枚举校验（`must be "precision", "balanced" or "recall"`）；
- 落点：`config-limits.ts`（类型 + `REVIEW_PRIORITY_KEYS` + 缺省 + parseLimits）+
  `config.ts` 模板 + `PiAgent.example.jsonc`（两行，字节一致测试过）；
- 单路径配置互不影响（只写 `mr` 时 `repo` 仍是 `balanced`，反之亦然）；
- **禁假配置值**：三档必须产生不同的提示词字节，不允许 `balanced` 静默复用
  `precision`（方案 B 的硬约束）。

## 2. 语义映射与数据状态

### 2.1 三档语义

| 档 | 定性权 | 意见性质 | MR 侧改动 | Repo 侧改动 |
|---|---|---|---|---|
| precision | 检视器独占 | 断言（「这是缺陷，证据如下」） | 原文，零改动 | 原文，零改动 |
| balanced | 检视器初判、作者终判 | 断言+警报分层 | S-09 loose 范围句 + A3 + Phase 5 范围句 | scan 版存疑句 + A3 + Phase 5 范围句 |
| recall | 移交作者 | 警报（产品语义；MR 实测文案仍是断言式） | C-13 B1/B2/B3，**不加 A3** | scan 版全开句 + A3 + Phase 5 范围句 |

> **语义与文案的偏差**：MR recall 的实测文案（B1/B2）仍要求「具体失败场景」，
> 本质是**更宽的断言**，没有字面上的「交由作者确认」；「移交作者 / 警报」是产品
> 语义框架。repo balanced/recall 草案才字面写入「交由维护者确认」。档位文档必须
> 按文案实际行为描述，不能把 MR recall 写成「只报警报」。

呈现侧（`confidence.min` 0.5 / `severity.min` / `genericReview.suppress`）三档
**全部不动**——「均衡」的分流体在呈现层已存在（C-13 tips 投影 B +2.3 的实测
底座；注意该投影是 benchmark 配置口径，见 §2.3）。

### 2.2 数据状态（唯一合法的档位叙事依据）

| 档 | MR 中大型（6 文件+） | MR 小（1-5 文件） | Repo | 配置代差 |
|---|---|---|---|---|
| precision | ✅ 39×3 协议：P 35.0 / R 30.8 / B 32.8 | ✅ matched-108 基线 R 25.7 | 现行行为（身份）；无当前协议 P/R/B | S-09 族≈产品缺省 |
| balanced | ✅ 39×3 协议：P 30.7 / R 34.5 / B 32.5，成本 +2.7% | ❌ 未测 | ❌ 零直接证据 | S-09 族只差 `emission: loose` |
| recall | ⚠️ 有实测、方向不利：同族配对 B 31.35→29.28、R 只 +5.0、P −14.6 | ⚠️ 间接：桶分解 R 25.7→38.7（单 rep 单判官） | ❌ 零直接证据 | C-13 族多杠杆 bundle + 配置代差 |

- **MR recall 中大型**：不得写「单调阶梯」或「严格占优」；跨族量级比较只作
  方向参考，同族 balanced vs recall 直接比较待 RM-02 三臂；
- **MR recall 小 MR**：只有间接桶分解，没有直接臂；推荐区间写 1-5 文件并标注
  「间接、待 RM-02」；
- **repo 三档**：balanced/recall 零直接证据，只有机制同构假设 + 普查语义；
  repo 缺省 balanced 是产品赌注（退路 precision），不是实验结论。

### 2.3 叙事与引用纪律

1. **禁单调阶梯**：recall 不是 balanced 的加强版；中大型上 recall 方向不利，
   balanced 是唯一在中大型有正面协议实测的档。
2. **跨面板**：P/R 绝对值禁止跨面板/跨族横比；同指标只有 B 近似可比
   （evidence §7.2）。引用 delta 时注明族名与面板号。
3. **配置代差**：S-09 族与产品缺省基本一致（只差 `emission`）；C-13 族是
   `confidence.min 0.3`、`coverage.repair.enabled true`、`languageRules false`、
   `genericReview` 自定义抑制——其绝对值与 tips 投影只能作协议锚点，不能直接
   当产品缺省下的承诺。
4. **稳定性**：balanced 有稳定性回退（中间态 75→89、17/70 稳定命中被扰动、
   发射未命中 27%→42%）；单次检视无感，重复检视 / CI 门禁型用法需标注。

## 3. 文件级修改清单（~430 行，1-1.5 天）

| 文件 | 改动 | 量 |
|---|---|---:|
| `shared/config-limits.ts` | 类型 + 键表 + 异缺省（mr precision / repo balanced）+ parseLimits 校验 | ~60 |
| `shared/config.ts` + `PiAgent.example.jsonc` | 模板两行 + 数据状态注释（recall 区间、repo 零证据） | ~8 |
| `loop/system-prompt.ts` | MR 三档 + repo 三档 replace 派生 + severity 附注（两 base 冻结） | ~120 |
| `loop/phases.ts` | `buildStageInstruction` 加 priority 参数；MR Phase 5/6 按档替换；SCAN Phase 5 同构 + **SCAN Phase 6 随档** | ~80 |
| `run/review-pass.ts:463` | Zone A 按 (reviewMode × priority) 二维选档 | ~15 |
| `loop/agent-review-loop.ts` | 穿透一个参数 | ~8 |
| 测试 | config 枚举/异缺省 / 变体往返 + 实测臂字节核对 / 三档互异 / phases 零漂移 + scan Phase 6 / 选档矩阵 | ~170 |
| ADR + 讨论归档 | ADR-0153：数据状态矩阵、repo 赌注、A3 边界、scan Phase 6 | 文档 |

实现模式：S-09 的 replace 派生（`LOOSE_X = X.replace(STRICT_SENTENCE, LOOSE_SENTENCE)`，
base 常量逐字节冻结）——测试用「变体 replace 回原文 == base」的往返校验把守；
再加「六变体两两互异」与「MR balanced/recall 与实测臂逐字节一致」两条硬测试。

## 4. MR 侧文案（逐字抄写源——已实测）

### 抄写源 A：S-09（exp-stability `234a6fb`，39×3 实测）

**A1. system-prompt 范围句（precision 原文）**：

```text
只报**本次 diff 新增/修改行能直接支撑、且由本次变更引入或加重**的问题，并给出具体失败场景。finding 的 file/line 必须落在本遍 diff 的变更 hunk 内；证据优先引用新增行。不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**A2. system-prompt 范围句（balanced / loose 版）**：

```text
报告**本次 diff 新增/修改行能直接支撑、且由本次变更引入或加重**的潜在问题与可疑设计后果，并说明行为影响（这段代码做了什么 → 会导致什么）。无法确定是否为作者有意为之的行为，以「事实+后果」方式报出、交由作者确认，不要因存疑而不报；不要把「可能是设计意图」当作不报的理由。已确认的缺陷照常给出具体失败场景。finding 的 file/line 必须落在本遍 diff 的变更 hunk 内；证据优先引用新增行。仍不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**A3. severity 附注（仅 MR balanced 与 repo balanced/recall 追加在 P3 行后）**：

```text
存疑设计后果类候选按其对运行行为的实际影响定级（通常 P2），不要因为存疑而降为 P3。
```

> **边界**：MR recall **不加 A3**——C-13 实测臂只替换范围句/Phase 5/Phase 6，没有
> severity 尾句；加上就变成未测变体。若未来要加，按新变体进 RM-02。

**A4. Phase 5 范围句（precision 原文，`PHASE_INSTRUCTIONS[4]` 与现行完全一致）**：

```text
只报本次 diff 新增/修改行直接支撑、由本次变更引入或加重、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。
```

**A5. Phase 5 范围句（balanced / loose 版）**：

```text
报告本次 diff 新增/修改行直接支撑、由本次变更引入或加重的潜在问题与可疑设计后果，并说明行为影响（这段代码做了什么 → 会导致什么）；无法确定是否为作者有意为之的行为，以「事实+后果」陈述报出、交由作者确认，不要因存疑而不报，也不要把「可能是设计意图」当作不报的理由。已确认的缺陷照常给出具体失败场景。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。仍不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。
```

### 抄写源 B：C-13（exp-context-impact `902b81c`，全量 108 实测）

**B1. system-prompt 范围句（recall 版）**：

```text
只报**本次 diff 新增/修改行能直接支撑**的问题，并给出具体失败场景。finding 的 file/line 必须落在本遍 diff 的变更 hunk 内；证据优先引用新增行。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议，以及仓库中已有的问题；每条意见仍须有 diff 证据与具体失败场景。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**B2. Phase 5 范围句（recall 版）**：

```text
只报本次 diff 新增/修改行直接支撑、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议，以及仓库中已有的问题；search_code 的命中只能作为上下文，不能单独发起候选。
```

**B3. Phase 6 判句（recall 版——去掉「引入或加重」来源判定）**：

```text
若候选位置不在本遍 diff 的变更 hunk 内、或只有 search_code 上下文而没有 diff 证据，判 pass=false。
```

### 4.1 档位组合规则

| 档 | system prompt | Phase 5 | Phase 6 | severity |
|---|---|---|---|---|
| precision | `SYSTEM_PROMPT` | `PHASE_INSTRUCTIONS[4]` | 现行 | 现行 |
| balanced | `SYSTEM_PROMPT` replace A1→A2 + append A3 | replace A4→A5 | 现行（保留来源闸） | A3 |
| recall | `SYSTEM_PROMPT` replace A1→B1 | replace A4→B2 | replace 现行→B3 | **无 A3** |

组合顺序：先选档得到基础 system prompt / Phase 5/6，再追加 `lite` 说明
（`review-pass.ts:93`）、testFiles 提示（`phases.ts:178`）、languageRules、
skill brief（`agent-review-loop.ts:1632`）和 compact 替换。precision 下这些
叠加结果必须与当前逐字节相同。

## 5. Repo 侧文案（新写草案——零实测，repo 缺省 balanced 需 ADR）

**scan precision 原文（`SCAN_SYSTEM_PROMPT` 现行，冻结）**：

```text
检视对象是仓库中**已存在**的代码。只报能给出具体失败场景、且修复能避免真实缺陷的问题；finding 的 file/line 必须指向仓库文件中的真实行，证据摘录必须来自该文件该行附近。不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**scan balanced 草案**：

```text
检视对象是仓库中**已存在**的代码。报告能说明具体行为后果的潜在问题与可疑设计：无法确定是否为有意设计的代码，以「事实+后果」方式报出（这段代码会做 X → 导致 Y），交由维护者确认，不要因存疑而不报；已确认的缺陷照常给出具体失败场景。finding 的 file/line 必须指向仓库文件中的真实行，证据摘录必须来自该文件该行附近。仍不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**scan recall 草案**：

```text
检视对象是仓库中**已存在**的代码。报告能说明具体行为后果的问题，包括潜在问题、可疑设计与维护性隐患；无法确定是否为有意设计的，以「事实+后果」报出、交由维护者确认。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议。finding 的 file/line 必须指向仓库文件中的真实行，证据摘录必须来自该文件该行附近。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**SCAN Phase 5（`SCAN_PHASE_INSTRUCTIONS[4]`）precision 原文**：

```text
只报仓库中已存在代码里、有具体失败场景、且修复能避免真实缺陷的问题；finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。不要报测试缺失、文档/注释/命名/格式类建议。
```

**SCAN Phase 5 balanced 草案**：

```text
报告仓库中已存在代码里的潜在问题与可疑设计，并说明行为影响（这段代码做了什么 → 会导致什么）；无法确定是否为有意设计的，以「事实+后果」陈述报出、交由维护者确认，不要因存疑而不报；已确认的缺陷照常给出具体失败场景。finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。仍不要报测试缺失、文档/注释/命名/格式类建议。
```

**SCAN Phase 5 recall 草案**：

```text
报告仓库中已存在代码里的问题，包括潜在问题、可疑设计与维护性隐患；无法确定是否为有意设计的，以「事实+后果」陈述报出、交由维护者确认。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议。finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。
```

**SCAN Phase 6 随档（第三轮定版：只去定性判据）**：

- precision（原句，冻结）：

```text
若候选没有具体失败场景、位置不在真实文件内、或只有 search_code 上下文而没有代码证据，判 pass=false。
```

- balanced / recall（去掉「没有具体失败场景」，保留位置与证据判据）：

```text
若候选位置不在真实文件内、或只有 search_code 上下文而没有代码证据，判 pass=false。
```

**severity 附注（A3）**：repo balanced/recall 两档追加；precision 不加。

**数据状态**：repo 三档均无当前协议 P/R/B；balanced/recall 只有机制同构 +
普查语义；缺省 balanced 是产品赌注（退路 precision）。RM-03 ① 归因前置，
若确认是覆盖型，发射门放宽可能不对症，ADR 赌注回落。

## 6. 测试计划

1. **config**：枚举合法/非法（`must be "precision", "balanced" or "recall"`）；
   **异缺省断言**：未配置时 `mr === "precision"` 且 `repo === "balanced"`；
   单路径配置（只写 mr 不影响 repo 缺省，反之亦然）；
2. **system-prompt 往返校验**：六个变体各自 `变体.replace(变体句, 原句) === base`；
   MR precision === `SYSTEM_PROMPT` 逐字节；SCAN precision === `SCAN_SYSTEM_PROMPT`
   逐字节；装配性质（非空、无首尾空白、六阶段点名）对全部变体成立；
3. **实测臂字节核对**（硬测试）：
   - MR balanced === S-09 臂（A2 + A3 + A5；Phase 6 原句）；
   - MR recall === C-13 臂（B1 + B2 + B3；**无 A3**）；
   - MR precision === 现行 base；
   - 六变体两两互异（防假配置值）；
4. **phases 零漂移**：MR precision（缺省）六阶段与现行逐字节一致；MR
   balanced/recall 只换 Phase 5/6 指定句；repo precision 六阶段与现行一致；
   repo balanced/recall 只换 Phase 5 范围句 + Phase 6 定性判据；
5. **选档矩阵**：`(diff|repo) × (precision|balanced|recall)` → 对应 system prompt
   与 Phase 5/6 指令（review-pass Zone A + buildStageInstruction）；
6. **组合不变性**：MR precision + lite / compact / testFiles skip / languageRules
   下的提示词字节与当前一致；balanced/recall 与这些附加段的组合顺序固定；
7. **replay 6/6**：MR 缺省 precision 不改字节——应全绿（若 miss 先查 trace 时间）；
8. 集成冒烟：一次 sharded MR（三档各一遍）+ 一次 repo 组检视（三档各一遍），
   检查 review_output 可解析、severity 分布方向符合预期（balanced/recall 意见
   更多、P3 占比可控；repo balanced/recall 重点看无失败场景候选是否被放行）。

## 7. 实现顺序

config 键（含字节测试）→ system-prompt 六变体（MR 抄 §4、repo 按 §5 草案定稿）
→ phases 替换点（MR Phase 5/6、SCAN Phase 5/6）+ 穿透 → 测试全绿 → ADR-0153
（数据状态矩阵 + repo 赌注 + A3 边界 + scan Phase 6）→ build + replay。
**先 ADR 后合入**——「未测即默认」必须留决策记录。实现完成后，RM-03 ①
（零成本归因）优先做；若结论是覆盖型，repo 缺省按 ADR 退路回落 precision。
