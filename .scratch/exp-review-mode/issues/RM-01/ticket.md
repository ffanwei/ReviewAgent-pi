# RM-01 · P/R 优先级开关（`limits.reviewPriority`）

## 需求

给 MR（PR 检视）与 Repo（全仓扫描）两条路径加统一的优先级开关，三档
`precision / balanced / recall`，**分路径异缺省**：

- **MR 缺省 `precision`**（P 优先）——与现行行为逐字节一致（已实测的 v0.7.5 缺省）；
- **Repo 缺省 `recall`**（R 优先）——**有意变更现行 repo 行为**（需 ADR，见风险）。

语义（设计定版，详见 `design.md` §语义映射）：

| 档 | 定性权 | 意见性质 | 数字锚点（见 evidence.md §7 矩阵） |
|---|---|---|---|
| precision | 检视器独占 | 断言（「这是缺陷，证据如下」） | 中大型 39×3：R 30.8 / P 35.0 / B 32.8 |
| balanced | 检视器初判、作者终判 | 断言+警报分层 | 中大型 39×3：R 34.5 / P 30.7 / B 32.5，成本 +2.7%；**1-5 桶未测** |
| recall | 移交作者 | 警报（「会 X → 导致 Y，请确认」） | **区间分裂**：小 MR R 38.7（间接）；中大型 R 29.4 / **B 29.3 净负**——全量 108 的 R 34.0 由小 MR 撑起 |

**方案定版：B（三档全做 + 数据状态标注）**——曾评估「首发 P+R、balanced 复用 P」
（否决：假配置值陷阱 + 证据排序倒挂，见 evidence §7.5）；若需裁档，正确顺序是
P+B 首发、R 延后。

呈现侧（`confidence.min` 0.5 / `severity.min` / `genericReview.suppress`）三档
**全部不动**——「均衡」的分流体在呈现层已存在（C-13 实测：recall 生成侧 P −11.2，
tips 投影面 B 反而 +2.3）。

## 验收清单

1. **键**：`limits.reviewPriority: { "mr": ..., "repo": ... }`，枚举校验，
   缺省 `{mr: "precision", repo: "recall"}`；`config.ts` 模板与
   `PiAgent.example.jsonc` 字节一致（既有测试过）；
2. **六提示词变体**：MR×3 + repo×3（replace 派生，两处 base 逐字节冻结）：
   - MR precision = `SYSTEM_PROMPT` 原文；balanced = S-09 loose 句（实测文案，
     `design.md` §抄写源 A）；recall = C-13 recall 句（实测文案，§抄写源 B）；
   - repo precision = `SCAN_SYSTEM_PROMPT` 原文；balanced / recall = scan 版新文案
     （`design.md` §repo 草案——**无 diff 语境需重写，零实测**）；
   - Phase 5 指令同步（MR 单一替换点覆盖；SCAN Phase 5 同构）；
3. **穿透**：`buildStageInstruction` 加 priority 参数 → `agent-review-loop` 透传；
   `review-pass.ts:463` Zone A 按 (reviewMode × priority) 二维选档；
4. **测试全绿**：config 枚举（含异缺省断言）/ system-prompt 往返校验
   （precision 双冻结）/ phases 零漂移（**注意**：repo 缺省 = recall 是有意变更，
   「缺省=现行」的不变量只对 MR 侧成立）/ 选档矩阵；
5. **ADR**：记录 repo 缺省 recall 的「未测即默认」决策 + MR recall 组合变体未测 +
   后续评测计划（RM-02 / RM-03）；
6. `pnpm --filter @baize/review-pi build` + 全测试 + replay 6/6（MR 缺省不改字节）。

## 风险（必须进 ADR）

1. **repo 缺省 recall = 未实测文案设为缺省**——「未测不动默认」的有意例外；
   **是产品赌注**（balanced 与 recall 数据上无从比较，凭普查语义赌了激进档），
   ADR 写明退路：实测不利则回落 precision/balanced；
2. **MR recall 档区间分裂**：中大型 MR 实测 B 净负（31.35→29.28）——档位文档
   **禁用「单调阶梯」叙事**，recall 推荐区间标 1-5 文件；MR recall 组合变体
   未一起测（RM-02）；
3. repo 召回缺口疑似 **coverage 型**（C-14 线归因，MR 专属；S-01 scan 义务的
   历史佐证 repo 有覆盖型病灶）——发射门放宽可能不对症，**RM-03 归因前置**；
4. 数据状态矩阵（evidence §7.1/§7.4）原样进 ADR——代码三档齐，叙事不超前证据。

## 后续任务

- RM-02：MR recall 臂 39×3 协议实测（验证组合可加性与 P 崩幅）
- RM-03：repo 侧档位 VUL4J 仓级口径对照（repo 缺省 recall 的证据补全）
