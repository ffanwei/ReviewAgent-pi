# RQ-09 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析）

- 92393 的 4 条 golden 与 diff 完全无关（sentry-greptile#1 的 paginator 评论），属官方数据错标；榜单工具同受害。
- step2 抽取损耗约 2–3%，未改变结论；testFiles.skip 主要牺牲 recall 上限（测试文件 golden 不可达）换取少量 precision。
- 优先级低，作为分析/报告口径与数据质量跟踪。

## 2026-12-27 · AACR 缺省评测集改为 v2.1 可运行子集（139 PR）

- 用户决策：把 AACR-Bench v2.1 中本机能运行的 PR 标记为后续默认的 AACR 评测集。
- 数据：`bench/reviewAgent-bench/vendor/aacr-bench/evaluation/data/aacr_bench_v2_1_runnable.jsonl`，139 个 PR、805 条参考意见，由 `aacr_bench_v2_1.jsonl`（148 PR）按 2026-12-27 全量运行的结果筛出：138 个成功、1 个过滤后没有可检视文件（`dotnet__aspnetcore@2f372e8`，保留在集合内，按 0 输出计）。不含 9 个无法运行的 PR：7 个提交在上游已不存在（keycloak ×4、ComfyUI ×2、uv ×1），2 个 ClickHouse PR 的仓库下载失败。
- 接入：`scripts/aacr_v2.py` 与 `scripts/aacr_v2_from_reviewpi.py` 不传 `--dataset` 时使用该文件；bench README（数据集表、命令示例、口径说明）、bench `CLAUDE.md`、`vendor/aacr-bench/UPSTREAM.md`、`deps.lock` 与根 `CLAUDE.md` 的 harness 描述已同步。
- 口径提醒：该集合与此前所有 AACR 结果（旧 108 口径、v2 参考意见）不可直接比较；v2.1 去掉了部分参考意见，PR 范围也不同（旧 108 中有 2 个 PR 不在 v2.1 中，新增 33 个可运行的大 PR）。缺省集上的首轮 precision 档成绩：可运行 139 个 PR 为 36.07 / 26.34 / 30.45。
- 待定：2 个下载失败的 ClickHouse PR 若日后能取回，可并入缺省集（变为 141 个）。
