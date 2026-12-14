# RM-01 设计 · P/R 优先级开关（方案同步自 exp-stability S-09 / exp-context-impact C-13）

> 基底：`exp/review-mode` @ `8562dd8`（v0.7.5）。已核：`buildStageInstruction`
> 4 参签名（`phases.ts:143`）、Zone A 选档点（`review-pass.ts:463`）、
> S-01 逐文件义务在位、无 promptMode / emission / commit 模式——干净基底。
> ⚠️ **不要 cherry-pick `234a6fb`（S-09）或 `902b81c`（C-13）**——各自长在实验分支
> 栈上（S-09 含 S-08 的 6 参签名上下文）。全部文案从本文档逐字取。

## 1. 键设计

```jsonc
"limits": {
  "reviewPriority": {
    "mr": "precision",    // 缺省（= 现行行为）
    "repo": "recall"      // 缺省（有意变更，见 ADR 要求）
  }
}
```

- 类型：`ReviewPriorityMode = "precision" | "balanced" | "recall"`；
  `ReviewPriorityLimits { readonly mr: ReviewPriorityMode; readonly repo: ReviewPriorityMode }`；
- 校验：两键各自枚举校验（`must be "precision", "balanced" or "recall"`）；
- 落点：`config-limits.ts`（类型 + `REVIEW_PRIORITY_KEYS` + 缺省 + parseLimits）+
  `config.ts` 模板 + `PiAgent.example.jsonc`（两行，字节一致测试过）。

## 2. 语义映射（三档 × 两路径）

| 档 | MR 路径 | Repo 路径 |
|---|---|---|
| precision | 现行范围句（`SYSTEM_PROMPT` 冻结） | 现行 scan 句（`SCAN_SYSTEM_PROMPT` 冻结） |
| balanced | **S-09 loose 句**（存疑设计后果也报）——实测 R +3.7 / P −4.3 / 成本 +2.7% | scan 版存疑句（**新写**，§5 草案） |
| recall | **C-13 recall 句**（类型/来源全开）——实测 R +9.0 / P −11.2 / 成本 +11% | scan 版全开句（**新写**，§5 草案） |

呈现侧三档不动。「均衡档」= 生成宽（balanced）+ 呈现分层（现行 confidence 0.5
过滤链）——这是有实测先例的组合（C-13：生成侧 P −11.2，tips 投影 B +2.3）。

## 3. 文件级修改清单（~400 行，1-1.5 天）

| 文件 | 改动 | 量 |
|---|---|---:|
| `shared/config-limits.ts` | 类型 + 键表 + 异缺省 + parseLimits 校验 | ~60 |
| `shared/config.ts` + `PiAgent.example.jsonc` | 模板两行 | ~4 |
| `loop/system-prompt.ts` | MR 三档 + repo 三档 replace 派生 + severity 附注（两 base 冻结） | ~120 |
| `loop/phases.ts` | `buildStageInstruction` 加 priority 参数；MR Phase 5 范围句按档替换（单一替换点）；SCAN Phase 5 同构 | ~60 |
| `run/review-pass.ts:463` | Zone A 按 (reviewMode × priority) 二维选档 | ~15 |
| `loop/agent-review-loop.ts` | 穿透一个参数 | ~8 |
| 测试 | config 枚举（含异缺省断言）/ system-prompt 往返校验 / phases 零漂移 / 选档矩阵 | ~150 |

实现模式：S-09 的 replace 派生（`LOOSE_X = X.replace(STRICT_SENTENCE, LOOSE_SENTENCE)`，
base 常量逐字节冻结）——测试用「变体 replace 回原文 == base」的往返校验把守。

## 4. MR 侧文案（逐字抄写源——已实测）

### 抄写源 A：S-09（exp-stability `234a6fb`，39×3 实测）

**A1. system-prompt 范围句（precision 原文）**：

```
只报**本次 diff 新增/修改行能直接支撑、且由本次变更引入或加重**的问题，并给出具体失败场景。finding 的 file/line 必须落在本遍 diff 的变更 hunk 内；证据优先引用新增行。不要报"仓库里本来存在"的问题，也不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**A2. system-prompt 范围句（balanced / loose 版）**：

```
报告**本次 diff 新增/修改行能直接支撑、且由本次变更引入或加重**的潜在问题与可疑设计后果，并说明行为影响（这段代码做了什么 → 会导致什么）。无法确定是否为作者有意为之的行为，以「事实+后果」方式报出、交由作者确认，不要因存疑而不报；不要把「可能是设计意图」当作不报的理由。已确认的缺陷照常给出具体失败场景。finding 的 file/line 必须落在本遍 diff 的变更 hunk 内；证据优先引用新增行。仍不要报"仓库里本来存在"的问题，也不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**A3. severity 附注（balanced/recall 档追加在 P3 行后）**：

```
存疑设计后果类候选按其对运行行为的实际影响定级（通常 P2），不要因为存疑而降为 P3。
```

**A4. Phase 5 范围句（precision 原文，`PHASE_INSTRUCTIONS[4]` 与现行完全一致）**：

```
只报本次 diff 新增/修改行直接支撑、由本次变更引入或加重、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。不要报"仓库里本来存在"的问题，也不要报测试缺失、文档/注释/命名/格式类建议。
```

**A5. Phase 5 范围句（balanced / loose 版）**：

```
报告本次 diff 新增/修改行直接支撑、由本次变更引入或加重的潜在问题与可疑设计后果，并说明行为影响（这段代码做了什么 → 会导致什么）；无法确定是否为作者有意为之的行为，以「事实+后果」陈述报出、交由作者确认，不要因存疑而不报，也不要把「可能是设计意图」当作不报的理由。已确认的缺陷照常给出具体失败场景。finding 位置必须落在本遍 diff 的变更 hunk 内。search_code 的命中只能作为上下文，不能单独发起候选。仍不要报"仓库里本来存在"的问题，也不要报测试缺失、文档/注释/命名/格式类建议。
```

### 抄写源 B：C-13（exp-context-impact `902b81c`，全量 108 实测）

**B1. system-prompt 范围句（recall 版）**：

```
只报**本次 diff 新增/修改行能直接支撑**的问题，并给出具体失败场景。finding 的 file/line 必须落在本遍 diff 的变更 hunk 内；证据优先引用新增行。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议，以及仓库中已有的问题；每条意见仍须有 diff 证据与具体失败场景。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**B2. Phase 5 范围句（recall 版）**：

```
只报本次 diff 新增/修改行直接支撑、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议，以及仓库中已有的问题；search_code 的命中只能作为上下文，不能单独发起候选。
```

**B3. Phase 6 判句（recall 版——去掉「引入或加重」来源判定）**：

```
若候选位置不在本遍 diff 的变更 hunk 内、或只有 search_code 上下文而没有 diff 证据，判 pass=false。
```

**MR recall 档取 B 原文**（单臂实测）。可选组合变体（B1/B2 句首换成 A2/A5 的
「报告…潜在问题与可疑设计后果」开头 + 保留 B 的「允许报告任何类型」从句）
**未一起测**——要上先跑 RM-02。

## 5. Repo 侧文案（新写草案——零实测，repo 缺省 recall 需 ADR）

**scan precision 原文（`SCAN_SYSTEM_PROMPT` 现行，冻结）**：

```
检视对象是仓库中**已存在**的代码。只报能给出具体失败场景、且修复能避免真实缺陷的问题；finding 的 file/line 必须指向仓库文件中的真实行，证据摘录必须来自该文件该行附近。不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**scan balanced 草案**：

```
检视对象是仓库中**已存在**的代码。报告能说明具体行为后果的潜在问题与可疑设计：无法确定是否为有意设计的代码，以「事实+后果」方式报出（这段代码会做 X → 导致 Y），交由维护者确认，不要因存疑而不报；已确认的缺陷照常给出具体失败场景。finding 的 file/line 必须指向仓库文件中的真实行，证据摘录必须来自该文件该行附近。仍不要报测试缺失、文档/注释/命名/格式类建议。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**scan recall 草案**：

```
检视对象是仓库中**已存在**的代码。报告能说明具体行为后果的问题，包括潜在问题、可疑设计与维护性隐患；无法确定是否为有意设计的，以「事实+后果」报出、交由维护者确认。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议。finding 的 file/line 必须指向仓库文件中的真实行，证据摘录必须来自该文件该行附近。review.search_code 的命中只能作为上下文，不能单独支撑一条 finding。
```

**SCAN Phase 5（`SCAN_PHASE_INSTRUCTIONS[4]`）precision 原文**：

```
只报仓库中已存在代码里、有具体失败场景、且修复能避免真实缺陷的问题；finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。不要报测试缺失、文档/注释/命名/格式类建议。
```

**SCAN Phase 5 balanced / recall 草案**（同上两档语义，去掉「修复能避免真实缺陷」
锚、recall 加「允许报告任何类型」）：

```
报告仓库中已存在代码里的潜在问题与可疑设计，并说明行为影响（这段代码做了什么 → 会导致什么）；无法确定是否为有意设计的，以「事实+后果」陈述报出、交由维护者确认，不要因存疑而不报；已确认的缺陷照常给出具体失败场景。finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。仍不要报测试缺失、文档/注释/命名/格式类建议。
```

```
报告仓库中已存在代码里的问题，包括潜在问题、可疑设计与维护性隐患；无法确定是否为有意设计的，以「事实+后果」陈述报出、交由维护者确认。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议。finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。
```

severity 附注（A3）balanced/recall 两路径通用。

## 6. 测试计划

1. **config**：枚举合法/非法（`must be "precision", "balanced" or "recall"`）；
   **异缺省断言**：未配置时 `mr === "precision"` 且 `repo === "recall"`；
   单路径配置（只写 mr 不影响 repo 缺省）；
2. **system-prompt 往返校验**：六个变体各自 `变体.replace(变体句, 原句) === base`；
   MR precision === `SYSTEM_PROMPT` 逐字节；SCAN precision === `SCAN_SYSTEM_PROMPT`
   逐字节；装配性质（非空、无首尾空白、六阶段点名）对全部变体成立；
3. **phases 零漂移**：MR priority=precision（或缺省）时六阶段指令与现行逐字节一致；
   balanced/recall 只换 Phase 5 范围句（其余字节不变）；repo 分支同构；
4. **选档矩阵**：`(diff|repo) × (precision|balanced|recall)` → 对应 system prompt
   与 Phase 5 指令（review-pass Zone A + buildStageInstruction）；
5. **replay 6/6**：MR 缺省 precision 不改字节——应全绿（若 miss 先查 trace 时间，
   见记忆「改 prompt 后需重录」——本设计 precision 档不该触发）；
6. 集成冒烟：一次 sharded MR（三档各一遍）+ 一次 repo 组检视（三档各一遍），
   检查 review_output 可解析、severity 分布方向符合预期（balanced/recall 意见更多、
   P3 占比可控）。

## 7. 实现顺序

config 键（含字节测试）→ system-prompt 六变体（MR 抄 §4、repo 按 §5 草案定稿）
→ phases 替换点 + 穿透 → 测试全绿 → ADR（repo 缺省 recall 决策 + 未测清单）
→ build + replay。**先 ADR 后合入**——「未测即默认」必须留决策记录。
