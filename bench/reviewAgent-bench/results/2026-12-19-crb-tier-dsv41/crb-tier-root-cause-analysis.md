# CRB 三臂精度根因分析（2026-12-19 三档对照）

> 数据：`results/2026-12-19-crb-tier-dsv41/` 三臂（`reviewPriority.mr = precision / balanced / recall`，tencent/deepseek-v4.1-flash，rep1，testFiles.skip=true，单判官 deepseek-v4-pro 官方判分一次）。
> 过程证据：`work/arms/tier-*/runs/*/{audit,runs}`（session / audit / review-pi.log / reviews_*.json）。
> GT：CRB offline 50 PR、173 条 golden（strict 139 / core 158 / all 173；β=2）。
> 分析日期：2026-12-21。本报告不改动任何生成/判分产物，全部为离线分析。

## 0. 结论摘要

1. **差距不在“找不到 golden”，而在“多报”**：balanced 的 core 召回 65.8%，略高于榜一 Qodo Deep（64.6%），TP（104）与 Cubic（≈104）持平；但 FP 是 272，而榜单顶级工具约 50–65（4–5 倍）。core 158 条反推：Qodo Deep≈TP102/FP50，Cubic≈TP104/FP65。
2. **误报不是幻觉**：模型辅助分类（flash 全量 + deepseek-v4-pro 独立抽检 90 条，一致 80/90）显示 precision 臂 FP 中 70.3% 是 `valid_not_in_golden`（对本次变更是具体真实缺陷/风险，但不在该 PR 稀疏 golden 里），`wrong_claim` 仅 3.0%；independent pro 抽检同向（valid 73.3% / style 18.9% / wrong 1.1%）。核心矛盾是**穷举式 bug finder 与“人工评审实际只留 2–4 条评论”的取舍错位**。
3. **三臂边际收益断崖**：precision→balanced 候选 +87、TP +11（边际命中 12.6%）、FP +70；balanced→recall 候选 +97、TP +5（5.2%）、FP +91（新增 FP 中 +72 为 style_nit）。输出量 331→418→515，precision 32.4→28.4→23.7，recall 56.1→62.4→65.3，all F2 48.9→50.4→48.4（core：50.2→51.6→49.0）。
4. **量级与金标稀疏度失配**：golden 均值 3.46 条/PR（中位 3）；我们 precision 臂每 PR 产出 6.6 条候选（匹配 1.94 golden + 4.04 FP）。保持当前 202 个 FP 不变，即便匹配全部剩余 golden，all P 上限也只有 173/(173+202)=46.1%（core 43.9%）；TP 保持 97 时 P=60% 要求 FP≤65。
5. **206/334（62%）findings 零命中**：这些 finding 没有贡献任何一次 golden 匹配；有匹配候选的 128 条 findings 承载全部 97 条 golden TP。oracle 假设下只保留这些 findings：all P≈98% / R 56.1% / F2 61.3（近似上界）——潜力在取舍，不在多找。
6. **置信度是强信号但没被用于“报不报”**：precision 臂 0.8–0.9 档 P=0.76，0.5–0.6 档 P=0.13；60% 的候选（201/331）落在 0.5–0.7 区间，贡献 70% 的 FP（141/202）。conf≥0.7 可把 precision 推到 58.5%，但 all F2 掉到 35.0（β=2 偏召回）。
7. **过程层**：三臂均**未加载任何规则 Skill**（通用六阶段）；CRB 工装读 `reviews_all.json` 而非产品 presentation 过滤后的 `reviews_eval.json`；P6 来源闸会误杀搬迁代码真阳性（sentry#80528）；evidence grounding 为 warn 模式 dropped=0；大 PR 触发 `TOOL_BUDGET_EXHAUSTED` 且 FP 集中（top10 数量 PR 占 49% FP）。`reviews_eval` 口径重算后 precision 仅 +1.7/+2.5/+4.3pp，F2 基本不变，结论不变（§8）。

---

## 1. 数据、口径与方法

- **三臂原始结果**：`work/arms/tier-{precision,balanced,recall}/results/*.json`（findings 元数据：category/severity/confidence/file/line/rule）与 `runs/<taskId>/runs/`（`reviews_all.json` / `reviews_eval.json` / `reviews_submit.json` / session / logs），`audit/*.json`（轮次、工具调用、拒绝计数、grounding、tipsFilter、coverage、shards）。
- **官方判分**：`work/official-tier-<arm>/results/deepseek-v4-pro/evaluations.json`（TP/FP/FN 明细）、`candidates.json`、`dedup_groups.json`、`benchmark_data.json`。官方 profile：strict={bug,security,concurrency,data,api}；core 加 {perf,test_gap,doc_defect}；all 全量。precision 精确定义：`TP/(TP+FP)`，TP=匹配到的 golden 条数，FP=未匹配任何 golden 的 candidate 数；匹配到 golden 但非“最佳候选”的额外匹配候选（EXTRA）既不计 TP 也不计 FP。baseline 复现与 `crb-tier-*-report-summary.json` 完全一致。
- **FP 性质分类**：用 flash 模型对 938 条 FP（三臂）按 6 标签分类；再用官方同款判官 deepseek-v4-pro 对随机 90 条（每臂 30）独立盲评复核（一致 72/90=80%）。标签定义：duplicate_of_golden / valid_not_in_golden / wrong_claim / speculative / style_nit / other。仍属 LLM 辅助归类，非人工全量标注；人工抽读约 15 条与结论一致。
- **candidate → finding 映射**：step2 抽取会改写/翻译/合并 comment，使用 LLM 对齐得到 150 个 PR 的映射（另用相似度兜底；仅 1 条未能映射，保持保留处理）。用于按 finding 元数据切片与过滤仿真。
- **仿真边界**：离线过滤重算均基于现有逐条匹配结果（类似 README 的 `reviews_all` vs `reviews_eval` 离线对比），近似假设被丢弃候选的匹配关系不变；不等于完整重跑 step2/step3。
- **判官差异**：本三臂判官为 deepseek-v4-pro；榜单默认判官为 claude-opus-4-5（core、β=2）。12-16 同数据三判官（deepseek-v4-pro / hy4-flash / MiniMax-M3.1-Flash）差异约 ±3pp precision，结论方向不变；本轮未复跑其他判官。

---

## 2. 总表与榜单反推

| 臂 | 候选 | TP/FP/FN | all P/R/F2 | core P/R/F2 | strict P/R/F2 |
|---|---:|---|---|---|---|
| precision | 331 | 97/202/76 | 32.4/56.1/48.9 | 31.5/58.9/50.2 | 29.9/61.9/50.9 |
| balanced | 418 | 108/272/65 | 28.4/62.4/50.4 | 27.7/65.8/51.6 | 25.9/68.3/51.5 |
| recall | 515 | 113/363/60 | 23.7/65.3/48.4 | 22.9/68.4/49.0 | 21.4/71.2/48.6 |

按 core 158 条 golden 反推榜单工具（榜单数字四舍五入，仅作量级对照）：

| 工具（core） | P | R | 反推 TP | 反推 FP |
|---|---:|---:|---:|---:|
| Qodo Deep | 67.1 | 64.6 | ≈102 | ≈50 |
| Cubic Dev | 61.5 | 65.8 | ≈104 | ≈65 |
| Augment | 59.5 | 64.0 | ≈94 | ≈53 |
| GitLab Duo | 52.7 | 53.5 | ≈85 | ≈76 |
| Greptile | 51.2 | 50.9 | ≈80 | ≈77 |
| CodeRabbit | 51.1 | 32.6 | ≈52 | ≈49 |
| 我们 balanced | 27.7 | 65.8 | 104 | 272 |
| 我们 precision | 31.5 | 58.9 | 93 | 202 |

F2 对 precision 的杠杆（固定 R=65.8）：P 27.7→F2 51.6；P 40→58.3；P 50→61.9（约前四）；P 60→64.4。**在召回已经到顶的情况下，砍 FP 是最大单一杠杆。**

---

## 3. 根因 #1：输出量与金标稀疏度失配

- golden：50 PR / 173 条，均值 3.46、中位 3（min 1、max 9）；core 3.16 条/PR。
- 我们：candidates/PR = 6.62 / 8.36 / 10.30；匹配 golden/PR = 1.94 / 2.16 / 2.26；FP/PR = 4.04 / 5.44 / 7.26。
- 三臂边际：precision→balanced（+87 候选 / +11 TP / +70 FP，12.6%）；balanced→recall（+97 / +5 / +91，5.2%）。
- 体量分布（precision 臂）：top10 数量 PR 占 150 候选 / 97 FP（48% of FP），P=0.30、R=0.68；其余 40 PR 181 候选 / 105 FP，P=0.35、R=0.50。>400 行 PR（20 个）占 64% 候选与 64% FP；单 PR 最多 24–30 条 findings（sentry-greptile#5：106 文件、3293 行、9 shards、P 12%–17%）。lines~candidates 相关 0.58，lines~golden 仅 0.33。
- 过程侧无数量治理：rounds 为 1 的占 47/50（precision）、49/50（balanced）、48/50（recall）；无 per-PR top-K、价值排序、跨 shard 合并去重。
- 数学边界：保持 precision 臂 202 FP 不变，all TP 顶格 173 时 P≤173/375=46.1%（core 158/360=43.9%）；TP 保持 97 要 P=60% 需 FP≤65（砍 137/202）；balanced TP 104 要 P=60% 需 FP≤69（砍 203/272）。
- **oracle 上界（近似）**：precision 臂 206/334（61.7%）findings 为 pure-FP（无任何匹配候选），128 条有匹配候选的 findings 承载 97 条 golden TP；只保留后者近似 all P 98.0 / R 56.1 / F2 61.3，core 97.9/58.9/64.0。

---

## 4. 根因 #2：FP 性质分类（不是幻觉，是“非金标”）

| FP 标签 | precision (202) | balanced (272) | recall (363) | pro 抽检 (90) |
|---|---:|---:|---:|---:|
| valid_not_in_golden | 142 (70.3%) | 168 (61.8%) | 174 (47.9%) | 66 (73.3%) |
| style_nit | 27 (13.4%) | 42 (15.4%) | 114 (31.4%) | 17 (18.9%) |
| speculative | 14 (6.9%) | 36 (13.2%) | 45 (12.4%) | 3 (3.3%) |
| duplicate_of_golden | 13 (6.4%) | 15 (5.5%) | 12 (3.3%) | 3 (3.3%) |
| wrong_claim | 6 (3.0%) | 11 (4.0%) | 18 (5.0%) | 1 (1.1%) |

- 三臂 FP 增量（balanced−precision / recall−balanced）：valid +26 / +6，style_nit +15 / +72，speculative +22 / +9，wrong_claim +5 / +7，duplicate +2 / −3。**recall 放开的类型闸主要生产金标里没有的风格 nit**（golden 的 style 仅 10 条且只进 all profile；recall 臂 style 召回也仅 2/10）。
- 典型 `valid_not_in_golden`（人工抽读）：cal.com#10967 updateEvent organizer 固定取 `destinationCalendar[0]`；sentry#90045 Update 错误分支误记 legacy 指标；cal.com#14943 retryCount 并发自增；sentry#92393 4 条 spans/Redis 具体缺陷。大量是真实问题，但该 PR 人工评审没有留这些评论。
- 结论：**应加“报告价值/显著性”选择层**（像人类评审一样只留最值得说的 2–4 条），而不是继续加防幻觉/证据校验。

---

## 5. 根因 #3：置信度、类型闸与过滤口径

precision 臂焦虑度分桶（golden TP 归属 + FP）：

| confidence | TP | FP | P |
|---|---:|---:|---:|
| <0.5 | 2 | 22 | 0.08 |
| 0.5–0.6 | 12 | 78 | 0.13 |
| 0.6–0.7 | 28 | 63 | 0.31 |
| 0.7–0.8 | 25 | 29 | 0.46 |
| 0.8–0.9 | 28 | 9 | 0.76 |
| ≥0.9 | 2 | 1 | 0.67 |

- 60% 候选（201/331）在 0.5–0.7 区间，贡献 70% FP（141/202）；按 finding 口径 227/334（68%）<0.7。置信度没有参与“是否报告”的门控。
- precision 档按 rule family：`MAINTAINABILITY` TP0/FP20；`RELIABILITY` TP8/FP44；`CORRECTNESS` TP32/FP30（P0.52）；`CONCURRENCY` TP6/FP7（0.46）。recall 臂 `MAINTAINABILITY` TP5/FP67（0.07）、`READABILITY` TP1/FP18（0.05）、`DOC` 0/8、`SCSS` 0/7。
- 仿真（precision 臂；all 与 core）：

| 方案 | all P/R/F2 | core P/R/F2 |
|---|---|---|
| 基线（全部 findings） | 32.4/56.1/48.9 | 31.5/58.9/50.2 |
| 产品提交口径（conf≥0.5+generic，=`reviews_eval`） | 34.1/53.8/48.2 | 33.3/57.0/49.9 |
| conf≥0.6 | 44.9/48.0/47.3 | 44.0/50.6/49.1 |
| conf≥0.7 | 58.5/31.8/35.0 | 58.1/34.2/37.2 |
| conf≥0.8 | 75.0/17.3/20.5 | 74.4/18.4/21.6 |
| 每 PR top8（置信度） | 37.2/51.4/47.8 | 36.2/53.8/49.0 |
| 每 PR top6 | 39.9/48.0/46.1 | 39.0/50.6/47.8 |
| 去 P3 | 35.6/50.9/46.9 | 34.6/53.2/48.0 |
| 去 可维护 | 35.5/51.4/47.2 | 34.7/54.4/48.9 |
| 去 可维护+可读性+可移植+可测试性 | 34.3/47.4/44.0 | 33.8/50.6/46.0 |

- 结论：置信度阈值是 P/R 旋钮而非 F2 解药（β=2 偏召回）；单纯截断能提 P 但不能把 F2 拉上榜首级；需要对“中置信候选”做质量提升或更聪明的选择器。
- 产品过滤 vs 官方口径：官方 CRB 工装读 `reviews_all.json`；产品 `reviews_submit.json` / `reviews_eval.json` 应用 `confidence≥0.5` + genericReview（丢 可测试性 全部、可读性 P3）。三臂 reviews_eval 实际保留：precision 334→306（v 掉 26 条 <0.5 + 2 条 generic）、balanced 409→360（49 条 <0.5）、recall 515→419（51 条 <0.5 + 45 条 generic，其中 可读性 44、可测试性 6，含重叠 5）。对结论无影响（见 §8）。

---

## 6. 过程 session / 系统因素

1. **未加载规则 Skill**：三臂日志均“未装载任何规则包（--rule-skill-zip / --rule-skill / --skill 未传）”，audit `ruleSkill` 为空；通用六阶段检视。AACR 三臂同样无规则包。当前 CRB 数字不代表 skill-only / 规则 Skill 形态。
2. **P6 来源闸误杀搬迁代码真阳性**：sentry#80528（重构 PR，golden 2 条）中，balanced 臂 P5 找到了 `get_monitor_environment_context` 返回未改写 config 的 golden bug，但 P6 因“删除 hunk 里有逐行相同代码”（moved code）判 `pass=false`，最终 0 findings / TP 0；recall 臂去掉“引入或加重”来源判定后 P6 通过，拿到 TP；precision 臂 P5 直接返回空候选。三臂该 PR 分别 0/0/1 TP。
3. **evidence grounding 为 warn 模式**：checked 396/466/554，unverified 90/85/133，dropped 0（三臂均如此）；弱证据意见照常输出。建议做一次严格丢弃对照实验。
4. **验证/拒绝量级远小于产出量**：precision/balanced/recall 的 rejectionCounts 分别为 VERIFICATION_FAILED 23/11/6、OUT_OF_SCOPE 27/42/25、DUPLICATE_ID 12/4/8。`tipsFilter` 在 audit 中记录 droppedTips 26/49/51（产品 presentation 过滤，未进官方判分）。
5. **预算耗尽集中在最大 PR**：每臂 3 个任务 `TOOL_BUDGET_EXHAUSTED`（sentry-greptile#5、cal.com#10967、keycloak#37634），恰是 FP 大户（如 #5：precision 21 FP / balanced 27 / recall 25；cal#10967 9/12/7；keycloak#37634 5/9/8）。toolCalls 中位 24.5/28.5/30，最大 317/305/356。样本仅 3 条，因果需进一步验证，但大 PR 上的探索预算分配值得单独看。
6. **官方 step2 抽取损耗**：中文 findings 由 deepseek-v4-pro 抽取/改写成 candidates；三臂分别有 10/7/12 条 findings 未产生任何候选（~2–3%）。按标识符核对，precision 臂被丢的 cal.com#10967 F017（createEvent 新增必填 credentialId 但实现未同步）对应一条 FN golden（可能损失 1 TP）。另有 39/42/42 条 EXTRA（匹配到已匹配 golden 的重复/非最佳候选，不计 TP/FP）——说明输出存在重复表达；“一条候选覆盖多条 golden”在官方口径下占便宜（precision 臂 90 个唯一最佳候选产出 97 条 TP）。
7. **测试文件跳过**：`testFiles.skip=true` 每臂丢弃 101 个测试文件。既有 `results/2026-12-16-crb-two-arms/gt-location-analysis.md`：173 条 golden 中 11 条（6.4%，含 4 条 test_gap 全部）位于测试文件，precision 臂 test_gap 召回 0/4、style 1/10。对 precision 有利、对 recall 上限有损（历史 filtered-B 去 test 意见只让 all P +1.5pp / F2 +0.3）。
8. **官方数据错标**：`getsentry/sentry#92393`（PR 标题 “Optimize spans buffer insertion with eviction during insert”，diff 仅 spans/Redis Lua 等）的 4 条 golden 全部是 `OptimizedCursorPaginator` 负偏移/datetime 分页器问题（实为 `ai-code-review-evaluation/sentry-greptile/pull/1` 的改写评论，`original_url` 被映射到 92393）。4/173（2.3%）golden 对正常评审该 diff 的工具不可达；三臂在该 PR 均为 0 TP / 4 FN（其中 recall 臂 2 条 findings 也不匹配）。榜单工具同受影响，但会压低我们 P/R 指标并制造 FN。
9. **召回天花板**：三臂合并看 46/173（26.6%）golden 三臂都没命中；按类别 bug18/style8/test_gap4/api3/doc_defect3/security3/speculative2/perf2/data2/concurrency1；severity Low21/Medium15/High7/Critical3。扣除 test 文件 11 + 92393 错标 4 + 疑似 hunk 外 2–6（已有 GT 定位分析保守不可达 17 条/9.8%），recall 上限约 83–90%；当前 core R 65.8% 已略高于榜一，继续靠 recall 档加量收益极低。
10. **与 12-16 历史对比**：同判官 dsv4-pro、all profile：balanced+skip 31.8/61.8/52.0 → 本次 28.4/62.4/50.4；precision+skip（≈filtered-B）36.0/56.6/50.8 → 32.4/56.1/48.9。生成模型换成 tencent/deepseek-v4.1-flash 后 precision 反而降约 3pp（其他变量不完全相同）；AACR 三臂也呈相同“多报→低精度”形状。

---

## 7. 三臂 F1/F2 与关键解读

- all profile：F1 41.1→41.2→41.6，F2 48.9→50.4→48.4；core F2 50.2→51.6→49.0。balanced 是三臂 F2 最优，但优势来自召回略高、不是精度。
- 榜单比的是 F2（β=2，召回权重是精度的 4 倍）；我们“高 R、低 P”（形状≈CodeRabbit）被 F2 抬到中游；按 F1 仅在第 16–18 位区间。precision 的差距在 F2 上被部分掩盖。
- 若要冲 F2 60+：在 core R≈65.8 已具备的情况下，把 core FP 从 272 压到 ≈50–65（P≈60–65）即可到约 #1–#2 量级；这需要选择器/数量治理，而不是继续扩召回。

---

## 8. 如果 judge 改用 `reviews_eval.json` 口径

精确按 `reviews_eval.json` 保留的 finding id 离线过滤现有 candidate 匹配（不重跑判分；17 个 PR 之外无映射丢失，balanced 仅 1 条未映射候选保留）：

| 臂 | profile | all（`reviews_all`）P/R/F2 | eval（`reviews_eval`）P/R/F2 | ΔP / ΔR / ΔF2 (pp) | eval TP/FP/FN |
|---|---|---|---|---|---|
| precision | strict | 29.9/61.9/50.9 | 31.8/60.4/51.2 | +1.9 / −1.5 / +0.3 | 84/180/55 |
| precision | core | 31.5/58.9/50.2 | 33.3/57.0/49.9 | +1.8 / −1.9 / −0.3 | 90/180/68 |
| precision | all | 32.4/56.1/48.9 | 34.1/53.8/48.2 | +1.7 / −2.3 / −0.7 | 93/180/80 |
| balanced | strict | 25.9/68.3/51.5 | 28.1/64.7/51.4 | +2.2 / −3.6 / −0.1 | 90/230/49 |
| balanced | core | 27.7/65.8/51.6 | 30.1/62.7/51.5 | +2.4 / −3.1 / −0.1 | 99/230/59 |
| balanced | all | 28.4/62.4/50.4 | 30.9/59.5/50.2 | +2.5 / −2.9 / −0.2 | 103/230/70 |
| recall | strict | 21.4/71.2/48.6 | 25.8/68.3/51.4 | +4.4 / −2.9 / +2.8 | 95/273/44 |
| recall | core | 22.9/68.4/49.0 | 27.2/64.6/50.6 | +4.3 / −3.8 / +1.6 | 102/273/56 |
| recall | all | 23.7/65.3/48.4 | 28.0/61.3/49.5 | +4.3 / −4.0 / +1.1 | 106/273/67 |

被 `reviews_eval` 过滤掉的候选（按现有标签）：precision FP22/TP4/EXTRA2（28 条 findings：26 条 confidence<0.5 + 2 条 generic）；balanced FP43/TP5/EXTRA1（49 条全部 <0.5）；recall FP90/TP7（96 条：51 条 <0.5 + 45 条 generic，其中可读性 44、可测试性 6，重叠 5）。 

**结论**：
- 换成 `reviews_eval` 口径后，precision 三臂仅 +1.7~+4.3pp（all），仍只有 28–34%；**低精度结论不变**，与榜单 Top 的差距不是评测读文件口径造成的。
- F2：precision / balanced 基本不动（all −0.7/−0.2，core −0.3/−0.1）；recall 臂因 genericReview 剔除了 44 条可读性 + 6 条可测试性低价值意见，core F2 +1.6pp、strict +2.8pp。最佳臂仍是 balanced core 51.6（eval 51.5）。
- 若重跑完整 step2/step3（而非离线过滤），抽取输入从全量 comments 变为过滤后 comments，会有少量抽取差异（丢/拆条），但量级远小于上述差距，不影响结论。
- （若“用 eval”指换判官模型而非 `reviews_eval.json`：本轮未复跑；12-16 三判官差异约 ±3pp，同样不改变结论。）

---

## 9. 发散假设与建议验证（不改产品代码即可先做）

| # | 假设 | 证据 | 建议验证 |
|---|---|---|---|
| H1 | 缺“人类评审显著性”选择层 | 70% FP 为 valid_not_in_golden；206/334 findings 零命中；oracle 潜力 F2 61+ | 设计候选池→价值排序→per-PR 预算→合并/去重；离线先在现有三臂 finding 集合上做演练（ID/元数据层面），再小样本真实生成 |
| H2 | “存疑也报/放开类型”是负收益 | balanced→recall +97 候选仅 +5 TP，新增 FP 72 条 style_nit；balanced 的“不确定就报”+22 speculative FP | 去掉 balanced/recall 的鼓励存疑句与类型放开，单独测 recall 损失与 FP 收益 |
| H3 | 置信度没有门控/校准 | 0.5–0.7 占 64% 候选、70% FP；0.8–0.9 P=0.76 | 做 confidence 阈值/校准实验；产品侧 precision 目标可用 0.6–0.7 档，F2 目标需配合选择器 |
| H4 | 无数量预算/去重 | 单 PR 最多 30 条；top10 数量 PR 占 49% FP；每臂 39–42 条重复/非最佳匹配候选 | per-PR top-K（6–8）与跨 shard 合并的离线与真实生成对照；大 PR 单独设预算 |
| H5 | P6 来源闸误杀 moved code | 80528 balanced 找到 golden bug 被 P6 拒；recall 通过 | 对纯移动/重命名代码放宽来源判定，测召回收益与 precision 代价 |
| H6 | evidence warn 模式无效 | unverified 90/85/133，dropped 0 | `evidence.mode` 严格/丢弃对照实验（先用 audit 数据估算） |
| H7 | 判分/产品口径不一致 | 官方读 reviews_all，产品 reviews_eval；§8 已量化 | 统一报告双轨或改判分入口；`reviews_eval`（产品真实输出）作为对外主口径需注明 |
| H8 | 规则 Skill / 模型是未测变量 | 三臂 0 个 ruleSkill 任务；模型 dsv4.1-flash；榜单不披露工具模型 | 用 general-code-review / skill-only 路径补测；评估更强模型或“候选生成+选择器”两段式 |
| H9 | 数据/工装噪声 | 92393 4 条 golden 错标；step2 丢 10/7/12 findings（≈1 条潜在 TP/臂）；testFiles.skip 丢 11 条测试文件 golden | 分析口径中标注 92393/测试文件不可达；如需冲 recall 可单独评估 testFiles.skip=false 的 F2 净影响 |

---

## 10. 局限与可复现说明

- FP 标签来自 LLM（flash 全量 + dsv4-pro 90 条抽检），未做全量人工标注；标签用于结构判断（“多数 FP 不是幻觉”），不应当作逐条真值。
- 仿真与 eval 口径为离线过滤现有匹配结果，未重跑官方 step2/step2_5/step3；对精确到 0.1pp 的差异不宜过度解读（尤其是 1–2 条 TP 的变动）。
- 三臂均为 rep1 单次生成；单次运行波动在大 PR 上可见（80528 三臂结果不同），但整体结构（三臂 P/R 形状、FP 分类、置信度分桶）跨 12-16/12-17/12-19 多批结果一致。
- 分析中间产物位于本机 `%TEMP%\hdr-test\`（`crb_llm_align.json`、`crb_rows_mapped.json`、`crb_pro_sample.json`、`crb-sim.py`、`crb-postproc.py` 等；未入库）。本目录同时归档 `crb-tier-root-cause-analysis-summary.json`（核心汇总数字）。
