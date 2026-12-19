# 外部测评集 code-review-bench 可行性、成本与 diff 区间（2026-12-03）

> 目标：评估 `D:\Project\bench\code-review-benchmark`（Martian Code Review Bench 离线集）能否用本仓 `review-pi` 跑，预估成本，并统计 diff 变更区间。
> 数据：offline 50 PR / 5 仓库 / 173 条 golden comment。
> 方法：读取 `offline/golden_comments/*.json` 与 `offline/results/pr_labels.json`；从 PR/commit URL 拉取真实 diff（50/50），解析文件数、增删行、字符数、hunk 数。

## 1. 数据集概况

| 项 | 值 |
|---|---|
| PR 数 | 50（cal.com / discourse / grafana / keycloak / sentry 各 10） |
| Golden comments | 173，带 severity（Low/Medium/High/Critical）与 category（bug/security/concurrency/data/api/perf/test_gap/doc_defect/style/speculative） |
| 评分 profile | Strict 139 / Core 158 / All 173 |
| 判官 | Claude Opus 4.5、Claude Sonnet 4.5、GPT-5.2 |
| 语言 | TypeScript 10、Go 10、Java 9、Python 8；discourse 的 Ruby 10 条未打语言标签（共 13 条无标签） |
| 上下文标注 | cross_file 25、file 11、local 1、无标签 13 |
| PR 规模标注 | small 17、medium 14、large 6、无标签 13 |

## 2. diff 变更区间

| 指标 | min | median | p90 | max |
|---|---:|---:|---:|---:|
| 变更文件数 | 1 | 7.5 | — | **106** |
| 新增+删除行 | 16 | 280 | 957 | **3,293** |
| diff 字符数 | 1,197 | 21,459 | 62,379 | **252,075** |
| hunk 数 | — | 22 | — | 326 |

按文件数分桶（用于套本仓路由）：

| 桶 | PR 数 | 文件中位 | 变更行均值 | 字符均值 | GT 数 |
|---|---:|---:|---:|---:|---:|
| 1 | 1 | 1 | 16 | 1,197 | 2 |
| 2–4 | 13 | 4 | 220 | 13,784 | 32 |
| 5 | 4 | 5 | 215 | 12,628 | 9 |
| 6–10 | 13 | 7 | 386 | 28,039 | 40 |
| 11–20 | 11 | 15 | 472 | 31,418 | 40 |
| 21+ | 8 | 34 | 880 | 73,402 | 50 |

对比本仓 iterF91-108：

| 桶 | 本仓 PR 数 | 本仓变更行均值 | 外部集 PR 数 | 外部集变更行均值 |
|---|---:|---:|---:|---:|
| 1 | 13 | 93 | 1 | 16 |
| 2–10 | 70 | 162 | 30 | 291 |
| 11–20 | 21 | 343 | 11 | 472 |
| 21+ | 4 | 560 | 8 | 880 |

外部集**大 MR 占比更高**（11+ 占 38%，本仓 23%），且有一个 106 文件 / 3,293 行的极端 PR。

## 3. 能不能跑

**可以跑，但不是开箱即用**，需要补三块：

1. **数据集适配**：golden_comments 只有 PR URL，没有 diff / base / head。需要为 50 条补 base/head commit 或直接生成 diff；其中 10 条 discourse 是 commit URL，不是 PR，要按 commit 的 parent 作为 base。
2. **仓库准备**：本仓 11+ 的 E/C 需要仓库工作树（工具读文件）。5 个仓库（sentry/grafana/cal.com/discourse/keycloak）需要 clone 或 `--filter=blob:none` 拉取；50 个 PR 的 head 不同，需 fetch PR ref 或指定 SHA。2–10 的 diffOnly 不需要仓库。
3. **输出/判官适配**：
   - 本仓输出英文 findings，可映射为 benchmark 的 `path/line/body` 候选；
   - benchmark 默认判官是 Claude/GPT，本仓判官是 `deepseek-v4-pro`；用本仓判官跑出的分数不能直接与 leaderboard 对比，需标注，或改用他们的判官 pipeline（需要对应 API key）。

### 已知阻塞/风险

| 风险 | 说明 | 处理 |
|---|---|---|
| **106 文件 PR** | 4 文件/片 = 27 片，超过 `maxShards=24`，会直接报错 | 把 `maxShards` 提到 32，或 21+ 改 8 文件/片 |
| **3,293 行 / 252k 字符** | 超过 `boundary.maxDiffLines=2000`、`maxFiles=10`，会标 degraded（警告，不阻断） | 接受 degraded，或为外部集放宽 boundary |
| 10 条 discourse 是 commit | 不是 PR range | base=commit parent，head=commit |
| 13 条 fork URL | 部分是 `ai-code-review-evaluation/*` 克隆仓 | 优先用 `original_url`；无则用 fork 的 base/head |
| Ruby 未索引 | discourse 10 条 Ruby，codeintel 不支持 | 仍可用 get_file/search_code，符号工具受限 |
| 训练集泄漏 | 这 50 条是公开知名 PR | 只作外部 sanity check，不作唯一上线依据 |

## 4. 成本预估

按本仓 11–20 的实测单实例成本，按变更行比例缩放（外部集 diff 约为本仓的 1.4–1.8×）：

| 桶 | PR 数 | 估算 token/PR | 小计 |
|---|---:|---:|---:|
| 1（A′） | 1 | 0.25M | 0.25M |
| 2–10（diffOnly） | 30 | 0.15–0.20M | 4.5–6.0M |
| 11–20（E） | 11 | 3.0–3.5M | 33–39M |
| 21+（C） | 8 | 6–7M | 48–56M |
| **合计** | **50** | — | **约 86–101M token** |

对照：本仓 iterF91-108 四段式约 **77M token**（712k × 108）。外部集 PR 数只有一半，但大 MR 更多，总成本反而略高。

其他方案：

| 方案 | 估算 token | 说明 |
|---|---:|---|
| 四段式（1 A′ / 2–10 diffOnly / 11–20 E / 21+ C） | **86–101M** | 推荐 |
| 三段式（1–10 diffOnly / 11–20 E / 21+ C） | 85–100M | 1 文件只省 ~0.2M，几乎无差别 |
| 21+ 改用 E | 150–180M | B 略高但成本翻倍，不建议 |
| 11–20 改用 C | 70–85M | 便宜，但 B 会明显下降 |

时间估算（concurrency 10，21+ 用 4）：

- 2–10 diffOnly 30 个：约 10–15 分钟；
- 11–20 E 11 个：约 10–15 分钟；
- 21+ C 8 个（含 106 文件）：约 30–50 分钟；
- 判官/评测：10–20 分钟；
- 首次仓库 clone/fetch：30–60 分钟。
- **首轮总墙钟约 1.5–2.5 小时**；后续复用仓库约 1 小时。

## 5. 建议的跑法

1. **先跑 2–10 diffOnly 的 30 个 PR**：不需要仓库，成本 ~5M token，1 小时内可出第一版，验证输出映射和判官。
2. 再跑 11–20 E 的 11 个；需要仓库，成本 ~36M。
3. 最后跑 21+ C 的 8 个；先把 `maxShards` 提到 32，单独处理 106 文件 PR。
4. 判官先用本仓 `deepseek-v4-pro` 做内部对比；若要和 leaderboard 对齐，再跑 Claude/GPT 判官。
5. 结果按 Strict/Core/All 三个 profile 报，不要只报一个总数。

## 6. 结论

- **能跑**：diff 数据完整、格式可映射；主要工作是补 base/head、准备 5 个仓库、处理 106 文件 PR 的片数上限。
- **diff 区间**：中位 7.5 文件 / 280 行 / 21k 字符；p90 约 957 行 / 62k 字符；最大 106 文件 / 3,293 行 / 252k 字符。
- **成本**：四段式约 **86–101M token**，与本仓 108 全量同量级；时间首轮约 1.5–2.5 小时。
- **价值**：50 PR / 173 GT 是比本仓更“外部”的 hold-out，尤其适合验证大 MR 路由和 21+；但每桶样本小（1 文件 1 个、21+ 8 个），不能替代本仓的分桶统计。

## 7. 产物

| 类型 | 路径 |
|---|---|
| 数据集 | `D:\Project\bench\code-review-benchmark\offline` |
| 拉取的 diff | `.scratch/code-review-bench/diffs/`（50 个） |
| 解析结果 | `.scratch/code-review-bench/stats.json`、`rows.json` |
| 本报告 | `.scratch/exp-context-impact/code-review-bench-feasibility-20261203.md` |
