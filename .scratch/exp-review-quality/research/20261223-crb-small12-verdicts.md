# CRB precision · verdict 持久化 + 小样本 12 PR 结果（2026-12-23）

> 目的：验证 `audit.verification.verdicts[]` 持久化，并观察 4 个后置拦截 run / 4 个 token 异常 PR / 2 个保留未匹配 PR / 2 个对照 PR 的逐候选裁决分布。
> 运行配置：与 CRB P 全量一致（`phase6-refute-ranked` + `findingSelection={enabled:true,mode:"shadow"}`），**仅代码新增 verdict 持久化，不改检视行为**。
> arm：`work/arms/tier-precision-phase6-refute-small12`；CLI 指向工作树 worktree（`REVIEW_PI_ROOT` 覆盖），12/12 成功；诊断脚本 `research/20261223-crb-small12-inspect.mjs`。

## 1. 持久化结果

- 全部 12 个 run：`verification.verdicts.length === verification.candidates`（共 107 条候选），字段完整，可用于离线分析。
- 107 条裁决：`pass=false` 6 条；`coerced=0`；`synthetic=0`（本样本没有低价值 pass=false 改写，也没有缺失裁决）。
- `reasonCode` 分布：`none` 71、`duplicate_root_cause` 14、`low_salience` 13、`wrong_claim` 5、`generic_advice` 2、`style_nit` 1、`impossible_failure_path` 1。
- 选择层 shadow 丢 3 条：calcom#22532 `generic_advice`、discourse 4f8 `generic_advice`、grafana#94942 `style_nit`。

## 2. 逐 PR 汇总

| PR | 分组 | findings | candidates/verdicts | pass=false | 选择 drop | token | budgetExhausted | contextTruncated |
|---|---|---:|---:|---:|---:|---:|---|---|
| calcom#10967 | 保留未匹配 | 19 | 19/19 | 0 | 0 | 2,606,244 | true | false |
| calcom#14740 | 后置拦截 | 12 | 19/19 | 3 | 0 | 811,475 | true | false |
| calcom#14943 | 后置拦截 | 3 | 3/3 | 0 | 0 | 160,766 | true | false |
| discourse 4f8aed2 | 后置拦截 | 16 | 16/16 | 0 | 1 | 1,032,144 | true | false |
| grafana#94942 | 后置拦截 | 4 | 5/5 | 1 | 1 | 429,234 | true | false |
| sentry#95633 | token 异常 | 5 | 5/5 | 0 | 0 | 498,714 | true | true |
| calcom#22532 | token 异常 | 10 | 11/11 | 1 | 1 | 2,129,768 | true | false |
| keycloak#37038 | token 异常 | 7 | 7/7 | 0 | 0 | 3,417,738 | true | false |
| grafana#80329 | token 异常 | 6 | 7/7 | 0 | 0 | 172,987 | false | false |
| calcom#8330 | 对照 | 7 | 8/8 | 1 | 0 | 628,848 | false | false |
| discourse ecfa17b5 | 对照 | 4 | 5/5 | 0 | 0 | 500,711 | true | false |
| grafana#90939 | 保留未匹配 | 2 | 2/2 | 0 | 0 | 91,572 | false | false |
| **合计** | | **95** | **107/107** | **6** | **3** | **12,480,201** | 9/12 true | 1/12 true |

token 对照：同一 12 PR 基线 9,695,131、全量 P arm 13,936,925、本次 12,480,201（±run 方差，说明 token 尾部以生成波动为主）。

## 3. 6 条 pass=false 裁决（均有具体 counterEvidence）

| PR | 候选 | reasonCode | 裁决要点 |
|---|---|---|---|
| calcom#14740 | F003 `AddGuestsDialog.tsx:49`（空输入兜底永远不生效） | wrong_claim | MultiEmail 删除会把数组 splice 成 `[]`，`length === 0` 分支可达 |
| calcom#14740 | F002 `attendee-add-guests-email.ts:17`（收件人头部畸形） | wrong_claim | 证据行号实际是 `method: "REQUEST"`，模板在 19 行；同目录既有模板同样写法 |
| calcom#14740 | F003 `addGuests.handler.ts:168`（过滤后的地址仍会收到邮件） | wrong_claim | `email-manager.ts:539-547` 收件人来自 `calendarEvent.attendees`；被过滤邮箱不在 attendees，不会收到邮件 |
| calcom#22532 | F002 `deleteCache.handler.ts:28`（绕开仓储层删除实现） | wrong_claim | 完整读过 `calendar-cache.repository.ts`：无 `deleteManyByCredential`，只有 mock 存根 |
| calcom#8330 | F004 `slots.ts:107`（utcOffset 取反方向错误） | wrong_claim | override.start 的 UTC 分量是组织者本地墙上时间，`* -1` 方向正确，与旧代码 getUTCHours 约定一致 |
| grafana#94942 | F001 `sql_command.go:100`（Execute 换成桩导致 SQL 必然失败） | impossible_failure_path | `enableSqlExpressions` 恒 false，ReadQuery 提前拦截，Execute 路径不可达；且移除 go-duck 是该 MR 明确意图 |

观察：

- 6 条硬驳回都有具体的 `counterEvidence`（file:line/代码事实），没有看到无证据的随机驳回；`wrong_claim` 主要是候选 claim 与代码事实不符或过强（如“必然失败”/“绕开仓储层”）。
- 在 4 个后置拦截 PR 上，小样本独立生成时 golden 对应根因仍由**保留的候选**覆盖：
  - calcom#14740：保留 F007 `email-manager.ts:541`（未过滤 guests 判定新参会人，salience 0.45）；
  - calcom#14943：3 条候选全部保留（含 `retryCount` 删除条件与并发自增，1 条低 salience）；
  - discourse 4f8aed2：embed 候选保留且 pass=true（salience 0.6，覆盖 targetOrigin + referer XSS）；
  - grafana#94942：DB stub 候选保留（TablesList/QueryFramesInto 以 `duplicate_root_cause`/`low_salience` 保留），被硬驳回的是 “Execute 必然失败” 这一步过强路径 claim。
- 因此上一轮全量诊断里的 “后置拦截导致 5 条 core lost” 需要细化：全量 run 中被丢弃的是当时的候选版本；小样本显示 Phase 6 主要是在**候选级**剔除 claim 不实/过强版本，同一根因若由更准确候选表达会被保留。是否要 blanket rescue 硬驳回要谨慎（可能重新引入 wrong_claim）。

## 4. 下一步建议

- 暂不做“一刀切保护 pass=false”；优先验证两件事：
  1. 在同一 12 PR 上跑带判分的对照（或补齐 `wrong_claim` 保护/`salience` 阈值变体），看小样本 precision/recall 与 FP 变化；
  2. 用已持久化的 `verdicts[]` 离线复盘：对 `wrong_claim`/`impossible_failure_path` 与低 `salience` 候选做阈值敏感性（尤其 `low_salience` 13 条、`duplicate_root_cause` 14 条），决定只对高置信/高风险候选放宽，还是保持硬驳回、转而改善生成候选精度。
- 持久化本身已验证可用：后续任何 run 的 `audit/*.json` 都能直接给出候选级 `reasonCode/salience/counterEvidence`，不再需要从 session 反推。
