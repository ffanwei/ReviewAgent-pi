# AACR-Bench v2.1 全量 · precision 档 · 产品默认参数（2026-12-27）

> 目的：在 AACR-Bench v2.1 全量数据集（148 PR / 863 条参考意见）上运行 precision 档，并查看此前被排除在 108 子集之外的大 PR 的表现。
> 配置：`reviewPriority.mr=precision` + 产品默认筛选参数（`priorityExperiment=phase6-refute-ranked-precision`，阶段六对 precision 档生效；选择层 `enforce`，不设阈值；`confidence.min=0`；不抑制 genericReview）。评测设置（跳过测试文件等）沿用 bench 固定配置。模板：`configs/aacr-v21-default-precision-dsv41.jsonc`。
> 生成：`tencent/deepseek-v4.1-flash`，前 42 个 PR 并发 4，之后并发 2。实际配置放宽了重试等待上限与尝试次数（只影响遇到限流时的重试）；最后 11 个 PR 的仓库补拉取通过本地代理访问 GitHub。
> 判分：`deepseek-v4-pro` 单轮，官方 eval 读取 `reviews_all.json`。judge 代码未更新：上游到 v2.1 提交为止的改动不涉及评分逻辑（见 `vendor/aacr-bench/UPSTREAM.md`）。
> review-pi 版本：`27c7216`。原始结果：`work/aacr/results/v2_1/reviewpi/20261227-p-default/`（不入库）；归档：本目录。

## 1. 运行情况

| 状态 | 数量 | 说明 |
|---|---:|---|
| 成功 | 138 | |
| 跳过 | 1 | `dotnet__aspnetcore@2f372e8`，过滤后没有可检视的文件 |
| 失败 | 9 | 7 个 PR 的提交在上游已不存在（keycloak ×4、ComfyUI ×2、uv ×1）；2 个 ClickHouse PR 的代码下载失败 |

没有 PR 因为时间预算被中止：最长的单个 PR 耗时 882 秒（约 15 分钟）。47 个 PR 被拆成多个分片。138 个成功的 PR 中，6 个用完了工具调用额度，2 个的模型输出达到长度上限并被标记为不完整。

## 2. 成绩

| 范围 | PR 数 | P | R | Balanced | 意见数 | 命中 | 命中 GT / 参考意见 |
|---|---:|---:|---:|---:|---:|---:|---|
| 官方汇总，未运行的 PR 按 0 输出计 | 148 | 36.10 | 24.60 | 29.30 | 535 | 193 | 212 / 863 |
| 可运行的 PR（离线重算） | 139 | 36.07 | 26.34 | 30.45 | 535 | 193 | 212 / 805 |
| 其中：与旧 108 子集重合的 PR | 106 | 38.41 | 28.23 | 32.54 | 414 | 159 | 175 / 620 |
| 其中：旧 108 之外新增的 PR | 33 | 28.10 | 20.00 | 23.37 | 121 | 34 | 37 / 185 |

- 官方汇总把 9 个失败的 PR 当作没有产出来计分，它们的 58 条参考意见全部计入分母，所以召回被拉低。
- 新增的 33 个 PR 成绩明显低于原有子集：Balanced 低 9.2 个点。

## 3. 与上一轮 precision 档的对比

为了在相同口径下比较，把 2026-12-26 那轮 precision 档的生成结果按 v2.1 的参考意见重新判分（只重新判分，没有重新生成），范围是同样的 106 个 PR：

| 生成运行 | P | R | Balanced | 意见数 | 命中 | 命中 GT / 620 |
|---|---:|---:|---:|---:|---:|---:|
| 12-26（按 v2.1 参考意见重新判分） | 39.73 | 31.29 | 35.01 | 443 | 176 | 194 |
| 12-27（本轮） | 38.41 | 28.23 | 32.54 | 414 | 159 | 175 |

两轮的配置等效，Balanced 却相差 2.5 个点，命中相差 17 条。这说明同一配置下，单轮生成结果之间的波动可以到 2 个点以上。

## 4. 产物

- `aacr-v21-full-precision-summary.json`
- `metrics-v21-full-precision-deepseek-v4-pro.json`
