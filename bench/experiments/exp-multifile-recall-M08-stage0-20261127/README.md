# exp-multifile-recall-M08-stage0-20261127

> 目的：不重跑 review / judge，直接回放 M-08 的 142 条 no-issue，测 hunk-only 独立证伪器能否在写账本前抓住含 GT 的 no-issue。
> 结论：**No-Go**。严格 unsafe 只抓到 3/19（15.8%），且 3 条标的都不是 GT 关注点；宽口径抓到 16/19，但把 71.5% 的无 GT 回执也拒掉。hunk-only 证伪器无法区分，M-09 收口。

## 输入

- 源 run：`exp-multifile-recall-M08-stage1-20261127`
- 142 条 no-issue 从 M-08 的请求历史（`audit.requests[].messages`）还原，含 `reason` / `evidence`
- hunk 正文：`git diff --unified=3 base..head`
- GT：M-08 有效 judge `metrics_claude_20261127_164701.json`
- 证伪模型：`deepseek-v4-pro`，`temperature=0`，并发 5

## 证伪器

- 输入：hunk 正文 + 上一检视者的 no-issue `reason` / `evidence`
- 约束：只读 hunk，不读仓库、不调用工具
- 输出：`safe` / `unsafe` / `insufficient`
- 提示词要求：不要相信上一检视者的 evidence；不能正面证明安全就输出 `insufficient`

## 结果

| verdict | 数量 | 占比 |
|---|---:|---:|
| safe | 38 | 26.8% |
| unsafe | 6 | 4.2% |
| insufficient | 86 | 60.6% |
| error（回包不可解析） | 12 | 8.5% |

| 指标 | 值 |
|---|---|
| 含 GT 回执 | 19 |
| 严格 unsafe 抓到 | 3 / 19 = 15.8% |
| 宽口径抓到（unsafe + insufficient + error） | 16 / 19 = 84.2% |
| 不含 GT 回执 | 123 |
| 严格 unsafe 误判 | 3 / 123 = 2.4% |
| 宽口径误判 | 88 / 123 = 71.5% |

## 严格 unsafe 的 3 条 GT 回执

| 文件 | GT 关注点 | 证伪器标的 | 是否对齐 |
|---|---|---|---|
| `Checkmate/client/src/Components/Table/index.jsx:3` | `Math.random()` 做 React key | `config` 空值解引用 | ❌ 不同问题 |
| `Checkmate/client/src/Validation/validation.js:1` | regex 允许前导 `/`、`var` | regex 拒绝尾部 `-_.` | ❌ 不同问题 |
| `Checkmate/server/src/db/mongo/MongoDB.js:2` | `runMigrations()` 在日志之后 / 每连接执行 | 迁移异常被 catch 吞掉 | ⚠️ 同区域但不同关注点 |

## 判读

1. **严格 unsafe 没有实用 catch**：3/19 只是“在同一个 hunk 找到了别的问题”，不是抓住 GT；真正的 GT 对齐约 0–1/19。
2. **宽口径不可用**：insufficient 占 60.6%，把 71.5% 的无 GT 回执也拒掉，等于“几乎全部拒绝”。
3. **12 条回包不可解析**（8.5%），把 error 当拒绝只会放大误杀。
4. **根因**：hunk-only 看不到方法后续、调用方、默认值，只能大量 `insufficient`；要让它能判断，必须给仓库/工具，那等于再做一次检视，成本与 M-08 同级，且仍受 hunk 级检出能力限制。
5. **结论：M-09 No-Go / DROPPED**，不做 Stage 1，也不做工具版证伪器；no-issue 验证器路线收口。

## 证据

- `stage0-verify.mjs`：回放 + 证伪脚本
- `stage0-report.{json,md}`：逐条 verdict、GT 对齐样例、统计
- `run.log`：运行日志

## 备注

- 严格 unsafe = `verdict === "unsafe"`；宽口径 = `verdict !== "safe"`（含 insufficient / error）。
- 含 GT 回执 19 条全部是“埋掉 GT”（GT 未被其他 finding 覆盖）。
