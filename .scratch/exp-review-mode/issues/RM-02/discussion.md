# RM-02 讨论归档

## 2026-12-14 · 启动：预注册与实验杠杆

用户决定开始 RM-02。实验设计见 `ticket.md`：

- 四臂：precision / balanced(loose) / recall(C-13) / **combo（loose + 类型闸）**；
- 主集 39×3；小 MR 69 集 ×1（exploratory）；
- 三判官：deepseek-v4-pro 锚 / MiniMax-M3.1-Flash 宽松翼 / qwen3.8-flash 严翼；
- 预注册判据已写死（Q1 可加性、Q2 来源闸贡献、Q3 小 MR）；
- **combo 不是产品档位**：用临时 `limits.priorityExperiment = "combo-type-gate"`
  实验键实现，不进模板/ADR；实验后按胜负决定删除或另立产品决策。

**开工顺序**：实验杠杆 → 四套配置 → 69 子集数据集 → 3 实例 smoke →
全量生成（39×3 + 69×1）→ 三判官 → 分析归档。

## 2026-12-14 · 杠杆落地与 smoke

- `limits.priorityExperiment = "combo-type-gate"` 实验键已实现（不进模板/ADR）；
- 四套配置 `benchmark-rm02-{precision,balanced,recall,combo}.jsonc` 从 S-09 loose
  配置迁移（archive 单位 MiB 适配 v0.7.5，去掉 `emission`）；
- 69 小集 `data/iterF91-108-small69.jsonl` 由 108 减 39 生成；
- **3 实例 smoke**（39 主集前 3 条）：findings 数 precision 19 / balanced 23 /
  recall 40 / combo 43；combo 审计里确认使用「允许报告测试缺失」的 combo 句，
  不是 balanced 句。
- 全量生成已在后台启动：39×3×4 + 69×1×4，串行（共享 repo 检出不能并发）；
  日志 `D:/Project/bench/aacr-bench/evaluation/rm02-run.log`。
- 判官脚本 `judge-rm02.sh` 已备好，生成完成后跑三判官。

## 2026-12-14 · combo-rep1 污染与重跑

- 中途为提交 RM-00/RM-01，从工作树移除实验杠杆并重建了 `dist`；RM-01 提交完成后
  才发现 **`priorityExperiment` 是未知键只告警、不 fail fast**，combo-rep1 已跑出的
  样本实际按 `limits.reviewPriority = balanced` 执行（审计 `config.values` 无
  experiment 键，仅 `limits.reviewPriority.* = balanced`）——这批数据无效。
- 处理：停掉后台生成与残留 review-pi 子进程 → 删整个
  `results/.../20261214-rm02-combo-rep1` → 从 `lever-backup/` 还原杠杆源码 →
  重建 `dist` → 重跑 `run-rm02.sh`（bridge 对 precision/balanced/recall 已完成样本
  报 `cached: 39`，不会重烧；combo-rep1 从零开始）。
- precision / balanced / recall 的 rep1 数据在杠杆移除前已完成，未受影响。

## 2026-12-14 · rep2/rep3 暂缓：先等 rep1 判官，控并发

- rep1 四臂 39/39 完成后，precision-rep2 刚起步即按用户要求暂停：**先让 rep1
  三判官跑完，再恢复 rep2/rep3 与 69 小集生成**，避免生成与判官并发叠加触发
  网关封号。
- 已停 `run-rm02.sh` 及其 bridge / 残留 review-pi 子进程；rep1 四臂结果与
  期中判官不受影响。precision-rep2 已落盘的 9 个完整结果保留，恢复时按缓存跳过
  （未完成 / 半截文件会被 bridge 重跑）。
- 恢复方式：rep1 判官日志出现 `RM-02 rep1 judging done` 后，重新执行
  `run-rm02.sh`；rep1 四臂全部 `cached: 39`，从 precision-rep2 继续。

## 2026-12-14 · 改为「逐 rep 生成 + 判官」串行流水线

用户决定后续不再「全部生成完再统一判」，改为：

1. rep2 四臂生成 → rep2 四臂三判官；
2. rep3 四臂生成 → rep3 四臂三判官；
3. 69 小集四臂生成 → 69 小集三判官；
4. 汇总（单判官 + 2/3 多数）。

目的：生成与判官严格不重叠，避免两侧并发叠加（生成峰值 ~40 + 判官 12）触发网关封号。

落地文件：

- `run-rm02-serial.sh`：等 rep1 judge 完成标记后自动执行上述串行流水线；
- `aggregate-rm02.py`：读各臂三判官 metrics，按 instance + 下标对齐做 2/3 多数，
  输出 `rm02-summary.{md,json}`（含单判官与多数口径、跨 rep 均值、相对 precision 的 Δ、成本）；
- `judge-rm02-rep1.sh` 保持不变，只负责 rep1 期中判官。

先前 `run-rm02.sh` / `judge-rm02.sh` 仍保留作全量重跑参考，但本次实验以串行脚本为准。

## 2026-12-14 · 追加第五臂：precision + skip test files

用户要求补充一组实验：在 precision 基础上加 `limits.testFiles.skip: true`，
输入阶段整块剔除测试文件。

- 新配置 `benchmark-rm02-precision-skip.jsonc`（由 precision 配置单键改动）；
- 协议与主实验一致：39×3 + 69×1，三判官 2/3 多数；ticket.md 已记为
  **exploratory 补充臂**，不进入 Q1–Q3 预注册判据；
- 流水线插入位置：rep1 四臂判官结束后，先生成并判 `precision-skip-rep1`；
  随后 rep2/rep3 与 69 小集都按五臂生成 + 五臂判官；
- `run-rm02-serial.sh` 已改为五臂列表，`aggregate-rm02.py` 已加入该臂与新的
  目录名解析（`precision-skip` 不会被误解析成 `precision`）。

## 2026-12-14 21:20 · 串行流水线被系统因低内存停止

- 后台任务 `b71uia1xj` 在空闲时被 Claude Code 以「系统内存极低」为由停止；
  不是脚本失败。
- 停止前已完成：`precision-skip-rep1` 生成 39/39（20:55–21:10）与三判官
  （21:10–21:20）；刚开始的 `precision-rep2` 只有 9 个缓存结果，无残留进程。
- 按要求未自动重启；恢复时重新执行 `run-rm02-serial.sh` 即可（rep1 判官标记已存在，
  skip-rep1 生成会命中缓存，判官会重跑一遍）。

## 2026-12-15 08:20 · 补 21+ 文件补充集（1 rep exploratory）

- 主实验文件数只覆盖 1–20；全集 108 中 21+ 仅 4 个实例，已落在
  `data/iterF91-108-21plus.jsonl`（23/24/37/53 文件）；
- 用户确认先跑 rep1：五臂 × 4 实例，先生成后判官，三判官同协议；
- 新增 `run-rm02-21plus.sh` + 自动恢复包装器（CONC 4 → 2 → 1，失败等 10 分钟）；
- 汇总脚本加入「21+ 文件（1 rep，exploratory）」分组；
- 预计生成 ~67M token、判官 ~200M，总 ~270M，约 1.5–2 小时。

## 2026-12-15 09:47 · 补「无分片 vs 五文件一组」对照

- 用户要求：不用五文件分组（每个 PR 一整批）与当前 p+skip（`maxFilesPerShard=5`）对比，
  体现分组带来的变化；
- 新配置 `benchmark-rm02-precision-skip-nosplit.jsonc`：只把 `limits.split.enabled` 改为 false，
  其余与 precision-skip 完全一致；
- 运行：主集 39 × 3 reps + 21+ × 1 rep，生成后立即三判官；CONC=6，失败自动 10 分钟
  后按 6 → 4 → 2 降并发重试；
- 产物目录 `20261215-rm02-nosplit-*`；完成后与现有 p+skip 结果逐 rep 对比 P/R/B/token。
