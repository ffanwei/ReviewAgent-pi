# 0137. tasks 根支持配置与 `/opt` 部署缺省

**状态**：已接受（2026-12-07）
**关联**：[ADR-0033](0033-task-id-output-location.md)（任务模型与 `--tasks-dir`；本 ADR 修订其决策 2 的「不新增配置键」）、[ADR-0036](0036-cwd-session-index-and-export.md)（`export` 的 tasks 根判定）、[ADR-0025](0025-user-config-file.md)（`PiAgent.jsonc`）、[ADR-0134](0134-repo-review-mcp-call-log.md)（全仓运行日志与 `<out>/runs/`）
**跨仓**：本 ADR 为本仓 pi 线序列 0137；DSH 兄弟仓决策须引用全限定语「DSH 线 ADR-XXXX」。

## Context

ADR-0033 把产物落点定为 `<home>/.PiAgent/tasks/<taskId>/`，并刻意规定 tasks 根**不进配置**，只留 `--tasks-dir` 作为测试 / CI / 沙箱的覆盖口。部署侧现在需要：

- 服务器 / 容器上把运行记录放到固定位置 `/opt/review-pi/tasks`，而不是每个用户目录；
- 允许在用户级 `PiAgent.jsonc` 里配置 tasks 根，避免每次命令行都拼 `--tasks-dir`；
- 命令行显式传入时仍然优先；
- 既有机器（Windows、`/opt` 不存在或不可写的 Linux）行为不变；
- `review-pi export` 不能在配置缺席时失效，也不能被配置错误拖垮。

## Decision

### 1. 缺省根：`/opt/review-pi/tasks`（可用时）→ `~/.PiAgent/tasks`

`resolveTasksRoot` 在既没有 `--tasks-dir`、也没有配置 `tasksDir` 时：

- **POSIX** 且 `/opt` 存在、是目录、**当前进程可写** ⇒ `/opt/review-pi/tasks`；
- 其余情况（Windows、`/opt` 缺失、`/opt` 不可写）⇒ `<home>/.PiAgent/tasks`，与 ADR-0033 完全一致。

可写检查避免「`/opt` 存在但归 root」的常见 CI / 非 root 开发机在首次落盘时才 EACCES：这类机器直接走 home 回落。目录本身由既有落盘路径递归创建（`runs/` 的 `mkdir -p`），不需要额外的初始化命令。

### 2. 新增顶层配置键 `tasksDir`

```jsonc
"tasksDir": null
```

- `null` / 缺席 = 自动（按第 1 条）；
- 非空字符串 = 显式 tasks 根；相对路径按**进程 cwd** 解析（与 `--tasks-dir` 同口径）；
- 空串 / 纯空白 = 装载期 fail fast（`tasksDir must be a non-empty path or null`）；
- 进入 `config show` / 审计配置快照与 `digest`（不是秘密）。

判定优先级（高 → 低）：

```
--tasks-dir <dir>  →  配置 tasksDir  →  /opt/review-pi/tasks（可用时）  →  ~/.PiAgent/tasks
```

`--tasks-dir` 仍然只覆盖**根**，产物继续落 `<tasksRoot>/<taskId>/`。

### 3. `export` 的影响

- **cwd 索引路径不受影响**：`.review-pi-session.json` 里存的是绝对 `tasksDir`，`export` 缺省读索引，行为与字节级输出都不变。
- **`--taskId` 反推路径**的判定顺序改为：`cwd 索引 tasksDir` → `--tasks-dir`（既有契约，索引存在时索引优先）→ **配置 `tasksDir`** → 缺省根。
- 配置读取是 **best-effort**：`export` 命令内部尝试 `loadConfig` 取 `tasksDir`，缺文件 / 解析失败 / 权限错误一律静默回落缺省根——`export` 继续满足「没有配置、没有 key 也能用」，只是有配置时能少传一个旗标。

### 4. 全仓命令的运行日志

`repo-review` / `repo-spike` 真跑时，运行日志必须在配置装载**之后**打开，否则日志会落到缺省根而产物落到配置根。dry-run 仍保持「不加载配置」的纯文件系统语义（日志按当前可用缺省根落）。

## Consequences

- ADR-0033 决策 2 的「不新增配置键：tasks 根不参与 `PiAgent.jsonc`」被本 ADR **取代**；其余（`--tasks-dir` 只覆盖根、taskId 校验、主目录为空 fail fast）继续有效。
- ADR-0036 的「`export` 不加载配置」收窄为「不依赖配置」：缺省索引路径不读配置；只有 `--taskId` 反推且无旗标时 best-effort 读取 `tasksDir`。
- 新机器 / 容器只要 `/opt` 可写就自动切到 `/opt/review-pi/tasks`；迁移既有 home 记录需要显式 `--tasks-dir` 或配置键。
- `tasksDir` 进入配置 `digest`：改动它会在 `--resume` 的配置一致性检查里体现（与其它配置键一致）。

## Verification

- `shared/tasks-dir.test.ts`：旗标 / 配置 / `/opt` / home 四层优先级、POSIX 与 Windows 分支、空 home fail fast。
- `shared/config.test.ts`：`tasksDir` 缺省 null、文件值进 `overridden` 与快照、空串 fail fast；`PiAgent.example.jsonc` 与模板逐字节同源。
- `export/session-export.test.ts`：无索引时配置根生效、`--tasks-dir` 优先于配置、索引优先于两者。
- `cli/bin.process.test.ts`：缺省 home 落盘用例在 `/opt` 可用的机器上跳过（该分支由单测注入覆盖），其余 71 条进程用例通过。
