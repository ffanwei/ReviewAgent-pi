# RM-01 · P/R 优先级开关（`limits.reviewPriority`）

## 需求

给 MR（PR 检视）与 Repo（全仓扫描）两条路径加统一的优先级开关，三档
`precision / balanced / recall`，**分路径异缺省**：

- **MR 缺省 `precision`**（P 优先）——与现行行为逐字节一致（已实测的 v0.7.5 缺省）；
- **Repo 缺省 `balanced`**（R 偏置的中间档）——**有意变更现行 repo 行为**（需 ADR，
  见风险）；`recall` 保留为显式可选档，待 RM-03 归因/实测后再评估是否翻转。

语义（设计定版，详见 `design.md` §语义映射）：

| 档 | 定性权 | 意见性质 | 数字锚点（见 evidence.md §7 矩阵） |
|---|---|---|---|
| precision | 检视器独占 | 断言（「这是缺陷，证据如下」） | 中大型 39×3：R 30.8 / P 35.0 / B 32.8 |
| balanced | 检视器初判、作者终判 | 断言+警报分层 | 中大型 39×3：R 34.5 / P 30.7 / B 32.5，成本 +2.7%；**1-5 桶未测** |
| recall | 移交作者 | 警报（产品语义；MR 实测文案仍是断言式，要求具体失败场景） | **区间分裂**：小 MR R 38.7（间接）；中大型 R 29.4 / **B 29.3 净负**——全量 108 的 R 34.0 由小 MR 撑起 |

**Repo 侧**：当前协议下三档均无直接 P/R/B 实测（precision 仅有现行身份与
VUL4J 旧口径）；缺省 `balanced` 是产品赌注（退路 `precision`），`recall` 保留
opt-in。**MR recall 不加 A3**——出货文案严格等于 C-13 实测臂（B1/B2/B3）；
A3 只用于 MR balanced 与 repo balanced/recall。**scan Phase 6 随档放宽**：
repo balanced/recall 只去掉「没有具体失败场景」定性判据，保留位置与证据判据。

**方案定版：B（三档全做 + 数据状态标注）**——曾评估「首发 P+R、balanced 复用 P」
（否决：假配置值陷阱 + 证据排序倒挂，见 evidence §7.5）；若需裁档，正确顺序是
P+B 首发、R 延后。**第三轮定版（2026-12-14）**：repo 缺省 `balanced`；MR recall
不加 A3；scan Phase 6 对 repo balanced/recall 只去定性判据。

呈现侧（`confidence.min` 0.5 / `severity.min` / `genericReview.suppress`）三档
**全部不动**——「均衡」的分流体在呈现层已存在（C-13 实测：recall 生成侧 P −11.2，
tips 投影面 B 反而 +2.3）。

## 验收清单

1. **键**：`limits.reviewPriority: { "mr": ..., "repo": ... }`，枚举校验，
   缺省 `{mr: "precision", repo: "balanced"}`；`config.ts` 模板与
   `PiAgent.example.jsonc` 字节一致（既有测试过）；
2. **六提示词变体**：MR×3 + repo×3（replace 派生，两处 base 逐字节冻结）：
   - MR precision = `SYSTEM_PROMPT` 原文；balanced = S-09 loose 句（实测文案，
     `design.md` §抄写源 A）；recall = C-13 recall 句（实测文案，§抄写源 B），
     **不加 A3**；A3 只用于 MR balanced 与 repo balanced/recall；
   - repo precision = `SCAN_SYSTEM_PROMPT` 原文；balanced / recall = scan 版新文案
     （`design.md` §repo 草案——**无 diff 语境需重写，零实测**）；
   - Phase 5 指令同步（MR 单一替换点覆盖；SCAN Phase 5 同构）；
   - **SCAN Phase 6 随档**：precision 保持原句；balanced/recall 去掉「没有具体
     失败场景」定性判据，保留位置与证据判据；
3. **穿透**：`buildStageInstruction` 加 priority 参数 → `agent-review-loop` 透传；
   `review-pass.ts:463` Zone A 按 (reviewMode × priority) 二维选档；
4. **测试全绿**：config 枚举（含异缺省断言：`mr === "precision"` 且
   `repo === "balanced"`）/ system-prompt 往返校验（precision 双冻结）/
   **三档提示词两两互异（防假配置值）** / **MR balanced 与 S-09 臂、MR recall
   与 C-13 臂逐字节核对** / phases 零漂移（**注意**：repo 缺省 = balanced 是有意
   变更，「缺省=现行」的不变量只对 MR 侧成立；repo balanced/recall 只换 Phase 5
   范围句与 Phase 6 定性判据）/ 选档矩阵；
5. **ADR**：记录 repo 缺省 balanced 的「未测即默认」产品赌注（退路 precision）+
   MR recall 不加 A3 的实测臂边界 + scan Phase 6 随档放宽（只去定性判据）+
   数据状态矩阵与跨面板纪律（evidence §7.1/§7.2/§7.4）+ C-13 配置代差 +
   后续评测计划（RM-02 / RM-03）；
6. `pnpm --filter @baize/review-pi build` + 全测试 + replay 6/6（MR 缺省不改字节）。

## 风险（必须进 ADR）

1. **repo 缺省 balanced = 未实测文案设为缺省**——「未测不动默认」的有意例外；
   **是产品赌注**（balanced 在 repo 侧零直接证据，凭机制同构 + 普查语义选了
   相对 recall 更保守的档），ADR 写明退路：实测不利则回落 `precision`；
   RM-03 ① 归因前置后再评估是否翻转缺省；
2. **MR recall 档区间分裂**：中大型 MR 实测 B 净负（31.35→29.28）——档位文档
   **禁用「单调阶梯」叙事**，recall 推荐区间标 1-5 文件；MR recall 不加 A3
   （保持 C-13 实测臂），组合变体未一起测（RM-02）；跨族「严格占优」措辞改为
   「方向不利、不建议默认」；
3. **scan Phase 6 随档放宽是第三处零实测文案**——repo balanced/recall 去掉
   「没有具体失败场景」判据后，验证阶段不再拦截无失败场景的候选；ADR 标注，
   RM-03 实测时重点观察噪声；
4. repo 召回缺口疑似 **coverage 型**（C-14 线归因，MR 专属；S-01 scan 义务的
   历史佐证 repo 有覆盖型病灶）——发射门放宽可能不对症，**RM-03 归因前置**；
5. 数据状态矩阵（evidence §7.1/§7.4）原样进 ADR——代码三档齐，叙事不超前证据；
   **C-13 配置与产品缺省有代差**（confidence 0.3 / repair on / languageRules off /
   自定义 suppress），其绝对值与 tips 投影只能作协议锚点，不是产品承诺。

## 后续任务

- RM-02：MR recall 臂 39×3 协议实测（验证组合可加性与 P 崩幅）；同族三臂
  （loose / C-13 recall 原句 / loose+类型闸组合）+ 1-5 桶对照；
- RM-03：repo 侧两步——① 零成本归因前置（repo 缺口是覆盖型还是发射型）；
  ② VUL4J 仓级口径三档对照；归因后评估 repo 缺省是否从 balanced 翻转。
