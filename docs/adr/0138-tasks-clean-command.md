# 0138. `review-pi clean`：tasks 目录的显式清理命令

**状态**：已接受（2026-12-07）
**关联**：[ADR-0033](0033-task-id-output-location.md)（任务目录 `<tasks 根>/<taskId>/`）、[ADR-0137](0137-tasks-root-config-and-opt-default.md)（tasks 根配置与 `/opt` 缺省）、[ADR-0036](0036-cwd-session-index-and-export.md)（`export` 与 cwd 索引）、[ADR-0034](0034-multi-rule-skill-packages.md)（无值布尔旗标先剥离的 CLI 形态）
**跨仓**：本 ADR 为本仓 pi 线序列 0138；DSH 兄弟仓决策须引用全限定语「DSH 线 ADR-XXXX」。

## Context

一次 run 会在 `<tasks 根>/<taskId>/` 下留下 `runs/session-*.json`、`runs/opencode/`、`runs/opencode-trace/`、`audit/<ts>.json` 等留痕；同一 taskId 重跑时结果文件覆盖、转录与审计继续累积。生产机（尤其是 `/opt/review-pi/tasks`）需要定期清理，否则磁盘只增不减。

清理是**破坏性**操作，且 tasks 根现在是四层判定（`--tasks-dir` > 配置 `tasksDir` > `/opt/review-pi/tasks` > `~/.PiAgent/tasks`，ADR-0137）。让外部脚本自己拼路径会删错根或漏删；把清理写进 review 运行路径又会变成静默销毁证据。因此需要：

- 删除语义放进 review-pi（路径解析单源 + 安全护栏 + 可测试）；
- 调度（何时跑、保留多久）留在外部 cron / systemd timer / Windows 任务计划程序；
- 默认不删，必须显式 `--apply`。

## Decision

### 1. 新增子命令 `review-pi clean`

- **缺省 dry-run**：只打印候选任务、年龄、大小与跳过原因；`--apply` 才真正删除。
- `--dry-run` 可显式写；与 `--apply` 同时出现 = 用法错误。
- `clean` 正常装载配置（取 `tasksDir`），但不需要 apiKey、不调模型。

### 2. 删除范围必须给边界

| 模式 | 参数 | 语义 |
|---|---|---|
| 定向 | `--task <id>`（可重复） | 只处理指定任务；与批量过滤**互斥** |
| 批量（时间） | `--older-than <n><s\|m\|h\|d\|w>` | 最近活动早于该时长才删 |
| 批量（数量） | `--keep-latest <n>` | 每个根保留最新 n 个任务，其余才删 |

- 两种批量参数可同时给：**AND**（既要超龄、又要不在最新 n 个之内）。
- 一个边界都不给 = 用法错误，拒绝“删全部”。
- 「最近活动时间」= `max(任务目录 mtime, run.json mtime, job.json mtime, runs/ 与 audit/ 直接子项 mtime)`；重跑会刷新。

### 3. 根集合

- 缺省：`resolveTasksRoot({ configTasksDir: config.tasksDir })`，与 review / repo-review 完全同源；
- `--root <dir>`（可重复）：**替换**默认根集合，不再自动并入配置 / 缺省根；
- `--all-known`：在根集合中追加 `/opt/review-pi/tasks` 与 `~/.PiAgent/tasks`；
- 所有根 `realpath` 归一后去重；自动根不存在 = 跳过并记录，显式 `--root` 不存在 = fail fast。

### 4. 安全护栏（实现必须满足）

- 只处理根的**直接子目录**，目录名过 `checkTaskId`，且必须有 `runs/` 目录或 `job.json`（不是任意目录）；
- **不跟随符号链接**：任务目录与删除目标都用 `lstat` 判定；根为 `/`、用户 home、cwd 时拒绝；
- cwd 位于任务目录内时跳过（`cwd-inside`）；
- `job.json.status === "running"` 的任务永不删除；
- 单条删除失败不中断，最后汇总；有失败退出码 1；
- 删除前再次校验路径仍在根内，防止扫描后被替换成符号链接。

### 5. 删除单位与 `--only-logs`

- 缺省：整个 `<root>/<taskId>/`；
- `--only-logs`：只删 `runs/` 下的 `session-*.json`（含分片）、`opencode/`、`opencode-trace/`；保留 `run.json`、`reviews_*.json`、`mcp.json`、`audit/`、`review-pi.log`。

### 6. 输出与调度

- 人读：一行汇总 + 逐任务 `delete` / `deleted` / `skip`；`--quiet` 只留汇总；
- `--json`：`{ mode, onlyLogs, roots, missingRoots?, candidates, deleted, skipped, errors?, plannedBytes, freedBytes }`，供调度器消费；
- 调度在外部：cron / systemd timer / Windows 任务计划程序定期调用 `review-pi clean --apply ...`；review 运行路径**永不自动清理**。

## Consequences

- 新增一块破坏性 CLI 面，但默认 dry-run、边界必填、根与任务双重护栏；
- 被清理的任务目录如果仍是某个 cwd 索引的目标，`export` 会 `exit 1` 并给人话报错（不返回幽灵路径）——这是既有契约，clean 不修改索引；
- `--keep-latest` 单独使用时可能删到较新的任务；生产调度建议与 `--older-than` 同用（AND）；
- 外部脚本不再需要自己解析 tasks 根；只需要按调度调用命令并消费 `--json`。

## Verification

- `cli/args.test.ts`：dry-run 缺省、时长单位、边界必填、`--task` 与批量互斥、`--apply/--dry-run` 冲突、非法值、重复布尔旗标、usage 文案。
- `cli/clean-command.test.ts`：dry-run 不删、`--apply` + 时间 / 数量 / AND 过滤、定向模式与缺失任务整体报错、`--only-logs` 保留结果与审计、running job 跳过、非任务目录不删、符号链接不跟随、危险根拒绝、JSON 输出。
- `cli/bin.process.test.ts`：进程面解析根并输出 dry-run JSON 计划。
