# RM-01 讨论归档

> **最新定版**：2026-12-14 第三轮——repo 缺省 `balanced`；MR recall 不加 A3；
> scan Phase 6 随档放宽（只去定性判据）。历史段按日期读，结论以最后一节为准。

## 2026-12-14 · 立项与方案同步（自 exp-stability / exp-context-impact）

**来源**：用户决定在 `exp/review-mode`（v0.7.5 基底）开发 P/R 优先级开关
（MR 缺省 precision / repo 缺省 recall，三档 precision/balanced/recall）。
方案、实测数据与结论从两条实验线同步至此：

- **方案**：`design.md`——文件级修改清单（~400 行 / 1-1.5 天）+ MR 侧逐字文案
  （S-09 loose / C-13 recall，均已实测）+ repo 侧新写草案 + 测试计划 + 实现顺序；
- **证据**：`evidence.md`——S-09（balanced 档锚点：R +3.7 / P −4.0 / 成本 +2.7%）
  与 C-13（recall 档锚点：R +9.0 / P −11.2 / 成本 +11%）完整数字、OCR 对照、
  召回杠杆全景、五条设计结论、commit 级抄写源（`234a6fb` / `902b81c`）与评测协议备忘。

**基底核查**（同步时实测）：`exp/review-mode` @ `8562dd8` = v0.7.5（output-layout
已合）；`buildStageInstruction` 4 参干净签名（`phases.ts:143`）；Zone A 选档点
（`review-pass.ts:463`）；无 promptMode / emission / commit 模式。
⚠️ 不 cherry-pick 两个源 commit（各自长在实验栈上），文案从 design.md 逐字取。

**三个必须进 ADR 的决策点**（ticket.md 风险区）：

1. repo 缺省 recall = 未实测文案设为缺省（本仓「未测不动默认」的有意例外；
   稳妥备选：repo 缺省先 balanced/precision，RM-03 实测后转正）；
2. MR recall 组合变体（loose 从句 × 类型闸全开）未一起测（RM-02 验证可加性）；
3. repo 召回缺口疑似 coverage 型（C-14 线归因）——发射门放宽在 repo 侧的预期
   收益存疑，不做未测承诺。

## 2026-12-14 · 第二轮同步：最终数据状态矩阵 + 方案 B 定版

用户三轮质询（「有没有可信的数据支持」→「2 的 P/B 能对比 3 的 R 吗」→「repo 三档
有依据吗」）驱动出三个新结论，全部进 evidence.md §7：

1. **recall 桶分裂**（C-13 存量数据零成本重算）：39 子集同族配对 B 31.35→29.28
   **净负**、R 只 +5.0；69 子集（基本 1-5 桶）分解 R 25.7→**38.7（+13.0）**——
   recall 的地盘在小 MR，中大型上被 balanced 严格占优（R 同级、P 代价 3.6 倍、
   B 一负一平）。「单调阶梯」叙事删除；recall 档推荐区间改 1-5 文件；
2. **跨面板比较纪律**：c14def 族与 C-13/matched 族是两代配置（同 precision
   提示词在两族同 39 实例：意见 167 vs 273、P 43.7 vs 35.2）——同指标只有 B
   近似可比（1.5pp），P/R 绝对值禁止跨表；C-13 delta 族内干净、跨族只许方向；
3. **repo 依据矩阵**：precision 有身份+全仓实跑调参+VUL4J 旧数；balanced/recall
   零直接证据（只有机制同构假设 + 普查语义）；**反面空白：repo 缺口病根从未
   归因**（C-14 not-reached 是 MR 专属）——RM-03 改两步（归因前置 → VUL4J
   三档对照），repo 缺省 recall 记为产品赌注 + 退路。

**方案定版：B（三档全做 + 数据状态标注）**。评估过方案 A（首发 P+R、balanced
复用 P）——否决：假配置值陷阱（后续 balanced 数据全脏）+ 证据排序倒挂（balanced
是三档中唯一协议级实测的，recall 反而中大型方向不利）；若裁档正确顺序为
P+B 首发、R 延后。map.md 纪律区已同步（禁假配置值 / 禁阶梯叙事 / 跨面板纪律）。

## 2026-12-14 · 第三轮：三项定版（repo 缺省 balanced / recall 不加 A3 / scan Phase 6 随档放宽）

用户就第二轮分析提出的三个决策点拍板：

1. **repo 缺省 = balanced**（原定 recall 收窄）：recall 在中大型 MR 上 B 净负、
   小 MR 仅间接支持，repo 侧又零直接证据；balanced 是相对保守的 R 偏置档，
   recall 保留为显式可选档。repo 缺省仍是从 precision 的**有意变更**，且
   balanced 同样零实测——ADR 仍按「产品赌注 + 退路」记录，退路为 precision；
   RM-03 ①（零成本归因）完成后可再评估是否翻转缺省；
2. **MR recall 不加 A3**：出货变体严格等于 C-13 实测臂（B1/B2/B3）；
   A3 只用于 MR balanced（S-09 臂）与 repo balanced/recall（草案本身引入
   「存疑设计」语义）。若未来要加，按新变体进 RM-02；
3. **scan Phase 6 随档放宽，只去定性判据**：repo balanced/recall 的 Phase 6
   删掉「没有具体失败场景」这一项，保留「位置不在真实文件内」「只有
   search_code 上下文而没有代码证据」；precision 保持原句。该改动是 repo
   侧第三处零实测文案，ADR 标注。

同时确认：方案 B（三档全做 + 数据状态标注）不变；「recall 被 balanced 严格
占优」的跨族量级措辞改为「中大型方向不利、不建议默认」，直接比较待 RM-02
同族三臂；C-13 配置与产品缺省的代差（confidence 0.3 / repair on /
languageRules off / 自定义 suppress）写进 ADR 的数据状态说明。

**文案校正**：design.md 的逐字抄写源引号已按源码校正（`“仓库里本来存在”`）；
旧稿的 ASCII 直引号与 `SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS` 字节不一致，
实现与测试一律以源码字节为准。

## 2026-12-14 · RM-00 修复 + RM-01 实现落地

**RM-00（基座 replay）**

- `scripts/offline-replay/lib/assert.mjs` / `expect-from-run.mjs` 的 tips 断言
  切到 `reviews_eval.json`（ADR-0152 产物）；
- `rule-skill-single-finding` trace 用 canned corpus 重录；
- `large-mr` 的 summary oneshot 请求体随 findings 计数变化，场景级加
  `allowOneshotMiss`（只豁免 oneshot，review 请求指纹门不放宽），报告留
  `ignoredOneshotMisses`；
- `pnpm test:replay` **6/6**。

**RM-01（实现）**

- `limits.reviewPriority: {mr, repo}`，枚举校验，缺省
  `{mr: "precision", repo: "balanced"}`；`config.ts` 模板与
  `PiAgent.example.jsonc` 字节一致；
- `system-prompt.ts`：六个变体 replace 派生（两 base 冻结）；A3 只给
  MR balanced / repo balanced+recall，**MR recall 不加**；
- `phases.ts`：`buildStageInstruction(..., priority)`；MR Phase 5/6、
  SCAN Phase 5/6 按档替换；repo precision 保持原句；
- `review-pass.ts` Zone A 用 `systemPromptFor`；`agent-review-loop` 用
  `reviewPriorityFor` 透传；
- 测试：config 枚举/异缺省/单路径；六变体互异/往返/wire 装配；Phase 5/6
  零漂移与选档矩阵；`reviewPriorityFor` 路径映射；
- 验证：build 通过；**1693 passed / 1 skipped**；**replay 6/6**。

**未做**：真实模型 smoke（sharded MR × 三档 + repo 组 × 三档）。repo 默认
balanced 没有 replay 覆盖，当前由字节/单元测试与配置缺省断言把守；需要真实
产物时按 RM-03 一起跑。

## 2026-12-14 · 范围收敛：repo 缺省维持 balanced，测评交用户自有集

- 用户确认 **repo 缺省保持 `balanced`**，不回落 precision / recall；代码、配置模板、
  `PiAgent.example.jsonc` 与 ADR-0153 已按此落地；
- **RM-01 实现完成并验证**：build 通过；1693 passed / 1 skipped；replay 6/6；
- **RM-02 / RM-03 暂不启动**：后续由用户自有测评集验证。判官协议保留在
  evidence §6.1（deepseek-v4-pro 锚 / MiniMax-M3.1-Flash 宽松翼 /
  qwen3.8-flash 严翼候选），需要时直接引用；
- 工作区未提交 git；需要时再整理 commit。
