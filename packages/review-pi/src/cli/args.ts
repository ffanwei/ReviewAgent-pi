import { basename } from "node:path";

import { checkTaskId, DEFAULT_TASKS_ROOT_LABEL } from "../shared/tasks-dir.js";

/**
 * #7 review-pi CLI 参数解析（进程内主缝第一层）：`review-pi review` 与
 * `review-pi smoke` 两个子命令的用法契约。
 * 形态对齐 DSH 线 review-agent args.ts（union 结果、不抛异常——用户输入
 * 错误是预期路径，不是完整性事故）。
 *
 * pi 线差异（自立决策，不从 DSH 仓导入）：
 * - 检视形态唯一（ADR-0024：A–E 配置矩阵删除，Skill 是唯一形态）；
 * - `--config` 指向用户级 JSONC 配置（ADR-0025）；流程 Skill 由 `--skill` 传入，
 *   规则 Skill 由 `--rule-skill-zip` / `--rule-skill` 传入，`--strict-rule-skill`
 *   控制装载失败是否 fail fast（ADR-0027：仓库内约定目录不再自动扫描；ADR-0034：一次可传多个包，
 *   一个包就是一个 skill，包内消歧用的 `--rule-skill-name` 已移除；ADR-0144：流程 / 规则分车道）；
 * - 无 --language 旗标（输出语言是 DSH 线后分家决策，pi 线自立 ADR 前不实装）；
 * - smoke 只认 --model（双探针自检不跑检视，参数面自然更窄）。
 *
 * 检视模型单源（ADR-0093 阶段 1）：只取配置文件 `model.default`（自由 id 透传，
 * 无 model 环境变量）。`review` 仍**接受** `--model` 以兼容既有脚本，但值被忽略，
 * 并在开跑前显式告警；`smoke` 是诊断命令，保留 `--model` 作为探针目标覆盖。
 * 与 DSH 线 review bin 的「flash/pro 别名 + 退役 id 拒绝」口径有意分家
 * （ADR-0008 别名面属核外实验 CLI；pi 内核 reviewModelOf 对目录外 id 一律以
 * 钉住画像透传，无别名目录）。
 */

/** review 子命令的已知旗标（未知旗标 = 用法错误；无值布尔旗标 `--strict-rule-skill` / `--no-progress` 进旗标循环前剥离；
 * `--model` 不在此列——ADR-0093 阶段 1 在旗标循环前整段剥离，值被忽略） */
const KNOWN_REVIEW_FLAGS: readonly string[] = [
  "--repo",
  "--mr-diff",
  "--mr-json",
  "--issue",
  "--taskId",
  "--tasks-dir",
  "--config",
  "--rule-skill-zip",
  "--rule-skill",
  "--skill",
  "--include",
  "--exclude",
];

/** review 面可重复旗标（ADR-0014：多规则包按 CLI 顺序叠加；ADR-0018：目录同款；
 * ADR-0078：检视范围正则一条一个 argv，不做逗号列表） */
const REPEATABLE_REVIEW_FLAGS: readonly string[] = [
  "--rule-skill-zip",
  "--rule-skill",
  "--skill",
  "--include",
  "--exclude",
];

/** 检视范围正则旗标（ADR-0078）：空值 = 清空该维度（可见留痕，不静默） */
const PATH_FILTER_FLAGS: readonly string[] = ["--include", "--exclude"];

/** 逗号列表旗标（ADR-0034：一次可传多个 skill 包，`--rule-skill-zip a.zip,b.zip`） */
const COMMA_LIST_FLAGS: readonly string[] = ["--rule-skill-zip", "--rule-skill", "--skill"];

/** smoke 子命令的已知旗标 */
const KNOWN_SMOKE_FLAGS: readonly string[] = ["--model", "--config"];

/** config 子命令的已知旗标（init/show 共用；无用组合各自拒绝） */
const KNOWN_CONFIG_FLAGS: readonly string[] = ["--config", "--force", "--from-env", "--json"];

/** export 子命令的已知旗标（ADR-0036 只寻址与复制 + ADR-0072 `--native` 表示切换 + ADR-0074 `--trace`，不碰配置） */
const KNOWN_EXPORT_FLAGS: readonly string[] = ["--taskId", "--tasks-dir", "--path", "--trace"];

/** clean 子命令的已知旗标（ADR-0138：只清理 tasks 根下的任务目录） */
const KNOWN_CLEAN_FLAGS: readonly string[] = ["--older-than", "--keep-latest", "--task", "--root", "--config"];

/** clean 可重复旗标：多个任务 id / 多个根 */
const REPEATABLE_CLEAN_FLAGS: readonly string[] = ["--task", "--root"];

/** clean 的无值布尔旗标 */
const CLEAN_BOOLEAN_FLAGS = new Set(["--dry-run", "--apply", "--all-known", "--only-logs", "--json", "--quiet"]);

/** repo-spike（一次性全仓探针）的已知旗标 */
const KNOWN_REPO_SPIKE_FLAGS: readonly string[] = [
  "--repo",
  "--out",
  "--taskId",
  "--tasks-dir",
  "--group-by",
  "--max-files-per-group",
  "--max-group-chars",
  "--max-groups",
  "--max-files",
  "--max-file-chars",
  "--max-rounds",
  "--group-concurrency",
  "--max-total-tokens",
  "--group-attempts",
  "--group-time-budget",
  "--path",
  "--files",
  "--include",
  "--exclude",
  "--config",
  "--rule-skill-zip",
  "--rule-skill",
  "--skill",
];

/** repo-spike 可重复旗标（与 review 的规则包 / 路径过滤口径一致） */
const REPEATABLE_REPO_SPIKE_FLAGS: readonly string[] = [
  "--files",
  "--include",
  "--exclude",
  "--rule-skill-zip",
  "--rule-skill",
  "--skill",
];

/** repo-spike 的无值布尔旗标 */
const REPO_SPIKE_BOOLEAN_FLAGS = new Set(["--dry-run", "--strict-rule-skill", "--include-tests", "--no-progress", "--resume", "--allow-config-change"]);

/** 用法文案（stderr 错误路径的同款文案，单一来源） */
export const USAGE_TEXT = `usage: review-pi review --repo <path> (--mr-diff <diff-file> | --mr-json <files-json>) --taskId <id> [--issue <text>] [--tasks-dir <dir>] [--model <id>（已废弃，忽略）] [--config <path>] [--rule-skill-zip <path>[,<path>…]]... [--rule-skill <dir>[,<dir>…]]... [--skill <dir>[,<dir>…]]... [--include <regex>]... [--exclude <regex>]... [--strict-rule-skill] [--skill-only] [--no-progress]
       review-pi smoke [--model <id>] [--config <path>]
       review-pi config <init|show> [--config <path>] [--force] [--from-env <file>] [--json]
       review-pi export [--taskId <id>] [--tasks-dir <dir>] [--path <dir>] [--jsonl | --html] [--native] [--opencode] [--trace <dir>]
       review-pi clean (--task <id>... | --older-than <duration> [--keep-latest <n>]) [--apply] [--root <dir>]... [--all-known] [--only-logs] [--json] [--quiet] [--config <path>]
       review-pi repo-review --repo <path> --taskId <id> [--tasks-dir <dir>] [--out <dir>] [--model <id>（已废弃，忽略）] [--dry-run] [--resume] [--allow-config-change] [--group-by directory|files|language|none] [--max-files-per-group <n>] [--max-group-chars <n>] [--max-groups <n>] [--max-files <n>] [--max-file-chars <n>] [--max-rounds <n>] [--group-concurrency <n>] [--max-total-tokens <n>] [--group-attempts <n>] [--group-time-budget <minutes>] [--include-tests] [--path <prefix>] [--files <path[,path…]>]... [--include <regex>]... [--exclude <regex>]... [--config <path>] [--rule-skill-zip <path>[,<path>…]]... [--rule-skill <dir>[,<dir>…]]... [--skill <dir>[,<dir>…]]... [--strict-rule-skill] [--no-progress]
       review-pi repo-spike --repo <path> --taskId <id> [--tasks-dir <dir>] [--out <dir>] [--model <id>（已废弃，忽略）] [--dry-run] [--resume] [--allow-config-change] [--group-by directory|files|language|none] [--max-files-per-group <n>] [--max-group-chars <n>] [--max-groups <n>] [--max-files <n>] [--max-file-chars <n>] [--max-rounds <n>] [--group-concurrency <n>] [--max-total-tokens <n>] [--group-attempts <n>] [--group-time-budget <minutes>] [--include-tests] [--path <prefix>] [--files <path[,path…]>]... [--include <regex>]... [--exclude <regex>]... [--config <path>] [--rule-skill-zip <path>[,<path>…]]... [--rule-skill <dir>[,<dir>…]]... [--skill <dir>[,<dir>…]]... [--strict-rule-skill] [--no-progress]
       review-pi version [--json]
       review-pi --version
  （smoke = 网关冒烟自检，五探针：网关健康 + 模型可达 + 流式 + thinking-off + reasoning-effort，输出人话诊断）
  （config init = 写缺省 JSONC；config show = 脱敏打印生效配置与来源）
  （export = 单行打印导出路径；缺省/--jsonl 统一检视会话 JSONL、--html 单文件回放页；--native 原生转录、--opencode 兼容版；--path 复制/写到目录）
  （clean = tasks 目录清理：缺省 dry-run，--apply 才删；只处理任务目录，不跟随符号链接）
  （repo-review = 全仓扫描：枚举文件 → 按目录/文件数分组 → 每组一次现有检视流水线；repo-spike 为兼容别名）
  （version = 产品版本单行；--json 额外给出 Node 与内核四包实际版本，不加载配置）

配置（ADR-0025）：~/.PiAgent/PiAgent.jsonc（Linux $HOME / Windows %USERPROFILE%），JSONC。
环境变量不再被读取；--env 已移除（改用 --config）。

review 旗标：
  --repo    <path>       仓库快照根目录（必需）
  --mr-diff <file>       MR diff 文件路径（统一 diff 文本；caseId = 文件名去扩展名）
  --mr-json <file>       GitCode/GitLab 文件变更 JSON（数组，或 {diffs:[…]}）。路径取
                         new_path → filename → file_path → path、正文取 diff → patch（diff
                         为对象时取内层 diff.diff）；其余字段忽略，装载期补文件头转统一 diff。
                         与 --mr-diff 二选一
  --issue   <text>       MR 议题描述（缺省空）
  --taskId  <id>         任务 id（必需）。产物落到 <tasks 根>/<id>/ 下（runs/ + audit/）；
                         只允许单段目录名：不能含路径分隔符、盘符、<>:"|?* 或前导点，
                         Windows 保留设备名（CON / NUL / COM1…）与尾随点同样拒绝
  --tasks-dir <dir>      tasks 根目录覆盖（最高优先；相对路径按 cwd 解析）。
                         缺省：POSIX 上 /opt 存在且可写时用 /opt/review-pi/tasks，
                         否则 ${DEFAULT_TASKS_ROOT_LABEL}；配置 tasksDir 次之
  --model   <id>         已废弃（ADR-0093 阶段 1）：接受但忽略，检视模型一律取配置
                         model.default；每次传入都会在 stderr 显式告警
  --config  <path>       配置文件显式路径（相对路径按 cwd 解析；缺省用户级路径）
  --rule-skill-zip  <path[,path…]>  规则 Skill zip 显式路径，一次可传多个（逗号分隔，或重复旗标；
                                    顺序 = 执行顺序）。不自动扫描仓库内目录——不传就不装载规则包，ADR-0027
  --rule-skill      <dir[,dir…]>    规则 Skill 已解压目录，一次可传多个；排在全部
                                    --rule-skill-zip 之后
  --skill           <dir[,dir…]>    流程 Skill 已解压目录（独立检视流程，ADR-0144）；一次可传多个，
                                    排在全部规则 Skill 之前执行
  --include         <regex>          检视范围白名单（可重复，OR；大小写敏感）。命中者越过
                                    test / lockfile / generated / 配置 excludeGlobs 等启发式，
                                    binary 恒剔。CLI 出现即整体替换配置
                                    limits.mrFilter.includeRegex；传空值 = 本次清空该维度；
                                    非法正则条目忽略并提示（不中断）
  --exclude         <regex>          检视范围黑名单（可重复，OR）。命中即剔除，优先于 --include。
                                    CLI 出现即整体替换配置 limits.mrFilter.excludeRegex；
                                    传空值 = 本次清空该维度；非法正则条目同样忽略并提示。
                                    正则匹配前做 git 引号归一化
  --strict-rule-skill       规则 Skill 装载失败即报错（缺省降级、run 照常）
  --skill-only              Skill-only 检视（ADR-0153）：跳过通用检视，只跑
                            --skill / --rule-skill* 传入的 Skill；必须至少传一个
                            Skill 输入；全部 Skill 失败时非零退出，不回退通用检视
  --no-progress             关闭运行进度事件行（缺省打印：阶段 / 模型请求 / 工具调用 /
                            skill 会话；批跑收日志时显式静音）。
                            收尾的一行运行总结恒打印，不受此旗标影响

smoke 旗标：
  --model   <id>         冒烟模型 id（同缺省与校验；端点/key 取配置文件，绝不回显）
  --config  <path>       配置文件显式路径

config 旗标：
  init                   写缺省配置模板（已存在需 --force；POSIX 0600）
  show                   逐键打印生效值与来源（reviewer.apiKey 只显示 set/missing）
  --from-env <file>      init 时从 .env 文件一次性迁移（key / url / 呈现配置）
  --json                 show 输出机器可读 JSON（与审计 config 同形）

export 旗标：
  --taskId  <id>         指定任务 id（缺省读 cwd 的 .review-pi-session.json）
  --tasks-dir <dir>      任务根覆盖（cwd 有索引时以索引里的 tasksDir 为准；否则本旗标 → 配置 tasksDir → 缺省根）
  --path    <dir>        把本次 run 的 session 复制/写到该目录（统一 JSONL 命名 <taskId>_session.jsonl），返回绝对路径
  --jsonl                显式导出统一检视会话 JSONL（要求本次 run 有统一会话；与 --html / 旧表示互斥）
  --html                 生成内嵌原始 JSONL 的单文件 HTML 回放页（缺省写 runs/<taskId>_session.html；与 --jsonl / 旧表示互斥）
  --native               返回 pi 原生转录（缺省返回统一检视会话 JSONL；旧 run 回退兼容版）
  --opencode             返回 OpenCode 兼容版转录（需旧产物开关开启）
  --trace   <dir>        导出 opencode-trace 兼容 bundle（manifest.json + sessions/，见 ADR-0074）

clean 旗标（ADR-0138）：
  --task <id>            只清理指定任务（可重复；与 --older-than / --keep-latest 互斥）
  --older-than <dur>     只清理最近活动早于 <dur> 的任务（如 30d / 12h / 90m / 1w）
  --keep-latest <n>      每个根保留最新 n 个任务（按最近活动时间；与 --older-than 同时给时取 AND）
  --apply                真正删除（缺省 dry-run，只打印计划）
  --dry-run              显式 dry-run（与 --apply 互斥）
  --root <dir>           显式根（可重复；出现即只清理这些根，不再并入配置 / 缺省根）
  --all-known            在根集合中追加 /opt/review-pi/tasks 与 ~/.PiAgent/tasks
  --only-logs            只删转录 / opencode / opencode-trace，保留 run.json / reviews_*.json / audit
  --json                 机器可读清单（调度器消费）
  --quiet                不逐条打印，只给汇总
  --config <path>        配置文件显式路径（用于解析配置 tasksDir）

version 旗标：
  --json                 输出机器可读快照（产品 / Node / 内核四包实际解析版本）`;

/** 被忽略的非法范围正则（CLI 提示用；不中断检视） */
export interface IgnoredPathFilterPattern {
  readonly flag: "--include" | "--exclude";
  readonly pattern: string;
  readonly reason: string;
}

/** 解析后的 review 命令参数（caseId 由 --mr-diff / --mr-json 派生） */
export interface ReviewCliArgs {
  readonly repo: string;
  /** MR 输入路径：`--mr-diff` 的 diff 文件，或 `--mr-json` 的文件变更 JSON */
  readonly mr: string;
  /**
   * 输入形态（省键 = 统一 diff 文本；ADR-0029）。`"json"` 时装载期经
   * `mrJsonToUnifiedDiff` 补文件头，之后与 `--mr-diff` 同一条解析路径。
   */
  readonly mrFormat?: "json";
  /** 检视单元身份：--mr-diff / --mr-json 的文件名去扩展名（一案一 MR 文件约定） */
  readonly caseId: string;
  readonly issue: string;
  /**
   * 任务 id（ADR-0033，必需）：一次 `--taskId` 就是一次 run 的输出目录名，
   * 产物落在 `<tasks 根>/<taskId>/{runs,audit}/`。
   */
  readonly taskId: string;
  /** tasks 根目录显式覆盖（`--tasks-dir`；缺席 = `~/.PiAgent/tasks`，按 cwd 解析相对路径） */
  readonly tasksDir?: string;
  /**
   * 传过的 `--model`（ADR-0093 阶段 1：已废弃，值被忽略）。存在即表示传过；
   * `raw` = 首个非空传入值（裸旗标 / 空值缺席）。生效模型只取配置 `model.default`。
   */
  readonly ignoredModel?: { readonly raw?: string };
  /** 配置文件显式路径（`--config`）；缺席 = 用户级缺省路径 */
  readonly configPath?: string;
  /** 规则 Skill zip 显式路径列表（`--rule-skill-zip`；逗号列表或重复旗标，顺序 = 执行顺序；缺席省键） */
  readonly ruleSkillZips?: readonly string[];
  /** 规则 Skill 已解压目录列表（`--rule-skill`；排在全部 zip 之后；缺席省键） */
  readonly ruleSkillDirs?: readonly string[];
  /**
   * 流程 Skill 已解压目录列表（`--skill`，ADR-0144）：独立检视流程，排在全部
   * 规则 Skill 之前执行（缺席省键）。
   */
  readonly skillDirs?: readonly string[];
  /**
   * 检视范围白名单正则（`--include`，ADR-0078）。缺席省键 = 用配置
   * `limits.mrFilter.includeRegex`；出现且为空数组 = 本次清空该维度
   * （空值旗标在 `emptyPathFilterFlags` 留痕，CLI 打一行提示）。
   */
  readonly includePatterns?: readonly string[];
  /** 检视范围黑名单正则（`--exclude`，ADR-0078）；缺席/空数组语义同上 */
  readonly excludePatterns?: readonly string[];
  /**
   * 传了但**没有值**（或值为空串/纯空白）的 `--include` / `--exclude`
   * （缺席省键）。按「清空该维度」处理，由 CLI 打一行提示（零静默）。
   */
  readonly emptyPathFilterFlags?: readonly string[];
  /**
   * 传了但**不是合法正则**的模式（ADR-0078 后续修订）：按「忽略该条」处理，
   * 有效模式照常生效；由 CLI 逐条打 stderr 提示，不中断检视。
   */
  readonly ignoredPathFilterPatterns?: readonly IgnoredPathFilterPattern[];
  /**
   * 传了但**没有值**的规则包旗标（`--rule-skill` / `--rule-skill-zip` / `--skill`；缺席省键）。
   *
   * 缺值按「未传」处理（不报用法错误），由 CLI 打一行提示——规则包旗标常由脚本
   * 按变量拼出来，PowerShell 在变量为空时会把这个参数整个丢掉，那种「机器上变量
   * 没设」不该让整条命令起不来。零静默：忽略必须可见，故本字段回传给调用方。
   */
  readonly emptyRuleSkillFlags?: readonly string[];
  /** 规则 Skill 严格模式（--strict-rule-skill；缺席省键） */
  readonly strictRuleSkill?: boolean;
  /**
   * Skill-only 检视模式（`--skill-only`，ADR-0153）：跳过通用检视，只跑用户
   * Skill；至少要配一个 Skill 输入（缺席省键 = 默认路径）。
   */
  readonly skillOnly?: boolean;
  /**
   * 运行进度投影开关（ADR-0055，取代 ADR-0016 的 TTY 自动档）：`--no-progress`
   * → false、缺席省键 = 缺省打印（不再区分 TTY）。
   */
  readonly progress?: boolean;
}

/** 解析后的 repo-spike 命令参数（一次性全仓探针；不是产品化 scan 契约） */
export interface RepoSpikeCliArgs {
  readonly repo: string;
  /**
   * 显式输出目录覆盖（`--out`）。缺席 = 任务目录
   * `<tasks 根>/<taskId>`（与 review 同口径，ADR-0033）。
   */
  readonly outDir?: string;
  /** 任务 id（必需）：产物落到 `<tasks 根>/<taskId>/` */
  readonly taskId: string;
  /** `--tasks-dir`：只覆盖 tasks 根，taskId 语义不变 */
  readonly tasksDir?: string;
  readonly groupBy?: "directory" | "files" | "language" | "none";
  readonly maxFilesPerGroup?: number;
  readonly maxGroupChars?: number;
  readonly maxGroups?: number;
  readonly maxFiles?: number;
  readonly maxFileChars?: number;
  readonly maxRounds?: number;
  readonly groupConcurrency?: number;
  readonly maxTotalTokens?: number;
  readonly groupAttempts?: number;
  /**
   * 单组墙钟预算（毫秒）。CLI 旗标是 `--group-time-budget <minutes>`，
   * 解析时已换算成毫秒；0 = 不限。
   */
  readonly groupTimeBudgetMs?: number;
  readonly resume: boolean;
  /**
   * `--allow-config-change`：`--resume` 时放行配置变化（模型 / 规则 Skill /
   * 运行参数），已完成组保留旧结果，剩余组按新配置跑；快照与分组计划仍必须
   * 一致（ADR-0135）。缺席 = 保持严格校验。
   */
  readonly allowConfigChange?: boolean;
  /** `--include-tests` 出现才为 true；缺席 = 用配置 `limits.repoScan.includeTests` */
  readonly includeTests?: boolean;
  readonly dryRun: boolean;
  /** 只检视该仓库相对路径前缀（POSIX；缺席 = 全仓） */
  readonly pathPrefix?: string;
  /** 只检视这些仓库相对路径（POSIX，精确匹配） */
  readonly files?: readonly string[];
  /**
   * 检视范围白名单正则（`--include`，与 review 同语义，作用于仓库相对 POSIX
   * 路径）。缺席省键 = 不过滤；空数组不产生。
   */
  readonly includePatterns?: readonly string[];
  /** 检视范围黑名单正则（`--exclude`）；命中即剔除，优先于白名单 */
  readonly excludePatterns?: readonly string[];
  /** 非法正则（已按「忽略该条」处理；CLI 逐条提示） */
  readonly ignoredPathFilterPatterns?: readonly IgnoredPathFilterPattern[];
  /** 传过的 `--model`（ADR-0093：接受但忽略，仅回显告警） */
  readonly ignoredModel?: { readonly raw?: string };
  readonly configPath?: string;
  readonly ruleSkillZips?: readonly string[];
  readonly ruleSkillDirs?: readonly string[];
  /** 流程 Skill 目录（`--skill`，ADR-0144） */
  readonly skillDirs?: readonly string[];
  readonly strictRuleSkill?: boolean;
  /** `--no-progress` → false；缺席 = 打印 */
  readonly progress?: boolean;
}

/** 解析后的 smoke 命令参数 */
export interface SmokeCliArgs {
  readonly model?: string;
  readonly configPath?: string;
}

/** 解析后的 config 子命令参数 */
export interface ConfigCliArgs {
  readonly action: "init" | "show";
  readonly configPath?: string;
  readonly force?: boolean;
  /** 一次性迁移源（.env 文件路径；只在 init 有效） */
  readonly fromEnv?: string;
  /** show 的机器可读输出 */
  readonly json?: boolean;
}

/** 解析后的 `version` 子命令参数（ADR-0079）：只有 `--json` 一个机器可读开关 */
export interface VersionCliArgs {
  /** 输出结构化版本快照（产品 / Node / 内核四包实际解析版本） */
  readonly json?: boolean;
}

/** 解析后的 export 子命令参数（ADR-0036 / ADR-0072） */
export interface ExportCliArgs {
  /** 指定任务 id；缺席 = 读 cwd 的 `.review-pi-session.json` */
  readonly taskId?: string;
  /** tasks 根覆盖（cwd 有索引时不生效） */
  readonly tasksDir?: string;
  /** 复制目标目录（相对 cwd） */
  readonly destPath?: string;
  /**
   * 切换表示（ADR-0072）：缺省返回统一检视会话（无统一文件时回退 OpenCode 兼容版），
   * `--native` 返回 pi 原生转录，`--opencode` 返回 OpenCode 兼容版。
   */
  readonly native?: boolean;
  /** 显式请求旧 OpenCode 兼容版转录 */
  readonly opencode?: boolean;
  /** 显式导出统一检视会话 JSONL（缺省即该表示；显式时无统一会话不回退旧格式） */
  readonly jsonl?: boolean;
  /** 生成内嵌原始 JSONL 的单文件 HTML 回放页 */
  readonly html?: boolean;
  /** opencode-trace 导出目标目录（ADR-0074）；出席 = 走 trace bundle 模式 */
  readonly traceDir?: string;
}

/**
 * 解析后的 `clean` 子命令参数（ADR-0138）：tasks 目录清理。
 *
 * 缺省 dry-run；`--apply` 才删。删除范围必须至少给一个边界
 * （`--task` 或 `--older-than` / `--keep-latest`），拒绝无条件全删。
 */
export interface CleanCliArgs {
  /** true = 真正删除；false / 缺席 = dry-run，只打印计划 */
  readonly apply: boolean;
  /** 只清理「最近活动时间」早于此值的任务（毫秒） */
  readonly olderThanMs?: number;
  /** 每个根保留最新 N 个任务（按最近活动时间） */
  readonly keepLatest?: number;
  /** 定向清理的任务 id（可重复；与 olderThanMs / keepLatest 互斥） */
  readonly tasks?: readonly string[];
  /** 显式根（可重复；出现即替换默认根集合） */
  readonly roots?: readonly string[];
  /** 在根集合中追加 `/opt/review-pi/tasks` 与 `~/.PiAgent/tasks` */
  readonly allKnown?: boolean;
  /** 只删转录 / opencode / opencode-trace，保留结果与审计 */
  readonly onlyLogs?: boolean;
  /** 机器可读输出（调度器消费） */
  readonly json?: boolean;
  /** 不逐条打印，只给汇总 */
  readonly quiet?: boolean;
  /** 配置文件显式路径（用于解析配置 `tasksDir`） */
  readonly configPath?: string;
}

/** 解析结果：子命令 + 参数，或用法错误消息（调用方负责呈现与退出码） */
export type ParseCliArgsResult =
  | { readonly ok: true; readonly command: "review"; readonly args: ReviewCliArgs }
  | { readonly ok: true; readonly command: "smoke"; readonly args: SmokeCliArgs }
  | { readonly ok: true; readonly command: "config"; readonly args: ConfigCliArgs }
  | { readonly ok: true; readonly command: "export"; readonly args: ExportCliArgs }
  | { readonly ok: true; readonly command: "clean"; readonly args: CleanCliArgs }
  | { readonly ok: true; readonly command: "repo-spike"; readonly args: RepoSpikeCliArgs }
  | { readonly ok: true; readonly command: "repo-review"; readonly args: RepoSpikeCliArgs }
  | { readonly ok: true; readonly command: "version"; readonly args: VersionCliArgs }
  | { readonly ok: false; readonly message: string };

/** 旗标循环（两子命令共用）：未知旗标 / 重复旗标 / 值缺席（含值吞旗标）都是用法错误。
 * **唯一例外**是逗号列表旗标（`--rule-skill` / `--rule-skill-zip`）：无值的那种在
 * `joinCommaListTokens` 里已被摘成「未传」，走不到这里（缺值不报错，由 CLI 提示一行）。
 * `repeatableFlags` 中的旗标可重复（只按出现顺序累积进 `repeated`；`values` 不收，
 * 免同一事实两种表示——可重复旗标的调用方一律读 `repeated`）。 */
function parseFlags(
  rest: readonly string[],
  knownFlags: readonly string[],
  repeatableFlags: readonly string[] = [],
): {
  readonly ok: true;
  readonly values: Map<string, string>;
  readonly repeated: ReadonlyMap<string, readonly string[]>;
} | { readonly ok: false; readonly message: string } {
  const values = new Map<string, string>();
  const repeated = new Map<string, string[]>();
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    if (flag === undefined || !knownFlags.includes(flag)) {
      return { ok: false, message: `unknown flag ${JSON.stringify(flag)}` };
    }
    const repeatable = repeatableFlags.includes(flag);
    if (!repeatable && values.has(flag)) {
      return { ok: false, message: `duplicate flag ${flag}` };
    }
    const value = rest[index + 1];
    // 值以 -- 开头 = 相邻旗标被吞（如 `--issue --taskId x`）——fail fast 不静默
    if (value === undefined || value.startsWith("--")) {
      return { ok: false, message: `flag ${flag} requires a value` };
    }
    if (repeatable) {
      const list = repeated.get(flag);
      if (list === undefined) {
        repeated.set(flag, [value]);
      } else {
        list.push(value);
      }
      continue;
    }
    values.set(flag, value);
  }
  return { ok: true, values, repeated };
}

/**
 * 逗号列表旗标的**多 token 归并**（ADR-0034）：`--rule-skill-zip r1.zip, r2.zip, r3.zip`
 * 在 shell 里会被按空白切成多个 argv——bash 留下尾逗号（`r1.zip,`），
 * PowerShell 连逗号都吃掉（`r1.zip`）。所以列表旗标的值位置**连续的非旗标 token
 * 全部计入列表**，用 `,` 拼成一个值，再由 `parseRuleSkillList` 拆开。
 *
 * 本命令没有位置参数，所有值都必须挂在旗标名下，所以贪心吃非旗标 token 不产生歧义。
 *
 * 缺值（argv 结束，或下一个 token 就是旗标）**不报用法错误**：该旗标被摘掉、
 * 等价于未传，并登记进 `emptyFlags` 交给调用方喊一声。规则包旗标几乎总是由脚本
 * 按变量拼出来（`--rule-skill $dir`），PowerShell 在变量为空时会把这个参数整个
 * 丢掉——「机器上变量没设」不该让整条命令起不来，但也不能悄悄少装载一个 skill。
 *
 * 值位置给了 token 但**没有任何有效路径**（`--skill ""` / `--rule-skill " , "`）同样
 * 按「未传」处理：bash 里 `--skill "$dirs"` 在变量为空时就是这样（空串参数确实会
 * 传进来），与 PowerShell 的「整个参数被丢掉」是同一件事，口径必须一致。
 */
function joinCommaListTokens(tokens: readonly string[]): {
  readonly tokens: readonly string[];
  readonly emptyFlags: readonly string[];
} {
  const out: string[] = [];
  const emptyFlags: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    if (!COMMA_LIST_FLAGS.includes(token)) {
      out.push(token);
      continue;
    }
    const items: string[] = [];
    let cursor = index + 1;
    for (let next = tokens[cursor]; next !== undefined && !next.startsWith("--"); next = tokens[cursor]) {
      items.push(next);
      cursor += 1;
    }
    // 没给 token，或给的只是空串 / 纯空白 / 纯逗号（`--skill ""`、`--rule-skill " , "`）：
    // 都按「未传」处理——它们与「变量展开成空」不可区分，不该让整条命令起不来（ADR-0044）。
    const value = items.join(",");
    const usable = value.split(",").some((part) => part.trim().length > 0);
    if (!usable) {
      emptyFlags.push(token);
      index = cursor - 1; // 值 token 已被上面的向后看吃掉，别让它落到旗标循环里
      continue;
    }
    out.push(token, value);
    index = cursor - 1;
  }
  return { tokens: out, emptyFlags };
}

/**
 * 检视范围正则旗标的**空值剔除**（ADR-0078）：`--include` / `--exclude`
 * 没有值（argv 结束、下一个 token 是旗标）或值为空串/纯空白时，按「本次
 * 清空该维度」处理——摘掉整对 token，登记进 `emptyFlags` 由 CLI 喊一声。
 *
 * 与 `joinCommaListTokens` 分开：正则**不能**做逗号归并（`{m,n}`、`[,;]`
 * 都会被切坏），所以这里只做单条 k-v 识别，绝不吞并后续 token。
 */
function stripEmptyPathFilterFlags(tokens: readonly string[]): {
  readonly tokens: readonly string[];
  readonly emptyFlags: readonly string[];
} {
  const out: string[] = [];
  const emptyFlags: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    if (!PATH_FILTER_FLAGS.includes(token)) {
      out.push(token);
      continue;
    }
    const next = tokens[index + 1];
    if (next === undefined || next.startsWith("--")) {
      emptyFlags.push(token);
      continue;
    }
    if (next.trim() === "") {
      emptyFlags.push(token);
      index += 1;
      continue;
    }
    out.push(token, next);
    index += 1;
  }
  return { tokens: out, emptyFlags };
}

/**
 * 正则列表解析（ADR-0078，后续修订）：重复旗标收集，逐条试编译。
 * **非法正则不再中断命令**——丢弃该条、登记进 `invalid`，由 CLI 打 stderr
 * 提示；合法条目照常生效（去重保序）。**不 trim**——首尾空格可能是正则语义
 * 的一部分。
 */
function parseRegexPatterns(
  flag: "--include" | "--exclude",
  raw: readonly string[] | undefined,
): {
  readonly items?: readonly string[];
  readonly invalid: readonly IgnoredPathFilterPattern[];
} {
  if (raw === undefined) {
    return { invalid: [] };
  }
  const items: string[] = [];
  const invalid: IgnoredPathFilterPattern[] = [];
  for (const value of raw) {
    if (value.trim() === "") {
      continue; // stripEmptyPathFilterFlags 已摘；这里只作防御
    }
    try {
      new RegExp(value);
    } catch (error) {
      invalid.push({
        flag,
        pattern: value,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!items.includes(value)) {
      items.push(value);
    }
  }
  return { items, invalid };
}

/** --model 校验（**仅 smoke**：探针目标；review 的 `--model` 已废弃并忽略，见 stripIgnoredModelFlag） */
function parseModelFlag(
  values: Map<string, string>,
):
  | { readonly ok: true; readonly model?: string }
  | { readonly ok: false; readonly message: string } {
  const modelRaw = values.get("--model");
  if (modelRaw === undefined) {
    return { ok: true };
  }
  if (modelRaw.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --model ${JSON.stringify(modelRaw)}: must be a non-empty model id (free ids accepted)`,
    };
  }
  return { ok: true, model: modelRaw };
}

/** --config 校验（三子命令同口径） */
function parseConfigFlag(
  values: Map<string, string>,
):
  | { readonly ok: true; readonly configPath?: string }
  | { readonly ok: false; readonly message: string } {
  const raw = values.get("--config");
  if (raw === undefined) {
    return { ok: true };
  }
  if (raw.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --config ${JSON.stringify(raw)}: must be a non-empty file path`,
    };
  }
  return { ok: true, configPath: raw };
}

/** `--env` 已移除（ADR-0025）：给专用迁移提示，而不是裸 unknown flag */
function envFlagError(argv: readonly string[]): string | undefined {
  for (const token of argv) {
    if (token === "--env" || token.startsWith("--env=")) {
      return "--env 已移除（配置见 --config <file> 或 ~/.PiAgent/PiAgent.jsonc）";
    }
  }
  return undefined;
}

/** `--mr` 已拆成 `--mr-diff` / `--mr-json`（ADR-0029）：给专用迁移提示，而不是裸 unknown flag */
function legacyMrFlagError(argv: readonly string[]): string | undefined {
  for (const token of argv) {
    if (token === "--mr" || token.startsWith("--mr=")) {
      return "--mr 已改名（ADR-0029）：统一 diff 文件用 --mr-diff，接口 JSON 用 --mr-json";
    }
  }
  return undefined;
}

/** `--out` 已由 `--taskId` 取代（ADR-0033）：给专用迁移提示，而不是裸 unknown flag */
function legacyOutFlagError(argv: readonly string[]): string | undefined {
  for (const token of argv) {
    if (token === "--out" || token.startsWith("--out=")) {
      return `--out 已移除（ADR-0033）：产物改落 <tasks 根>/<taskId>/（缺省 /opt/review-pi/tasks 或 ${DEFAULT_TASKS_ROOT_LABEL}），改用 --taskId <id>（--tasks-dir <dir> 只覆盖 tasks 根目录）`;
    }
  }
  return undefined;
}

/** `--rule-skill-name` 已移除（ADR-0034：一个包就是一个 skill）：给专用迁移提示 */
function legacyRuleSkillNameFlagError(argv: readonly string[]): string | undefined {
  for (const token of argv) {
    if (token === "--rule-skill-name" || token.startsWith("--rule-skill-name=")) {
      return "--rule-skill-name 已移除（ADR-0034）：一个规则包就是一个 skill；多个包用 --rule-skill-zip a.zip,b.zip（或重复旗标）一次传入";
    }
  }
  return undefined;
}

/** `--progress` 已移除（ADR-0055：进度缺省打印）：给专用迁移提示，而不是裸 unknown flag */
function legacyProgressFlagError(argv: readonly string[]): string | undefined {
  for (const token of argv) {
    if (token === "--progress" || token.startsWith("--progress=")) {
      return "--progress 已移除（ADR-0055）：进度事件行缺省打印；不需要时传 --no-progress";
    }
  }
  return undefined;
}

/**
 * 规则包列表旗标的值解析（ADR-0034）：逗号列表与重复旗标等价，逐项 trim、
 * 空项丢弃（`a.zip,,b.zip` 仍取两项）。
 *
 * 「整值无有效项」在 CLI 侧已由 `joinCommaListTokens` 提前按「未传」摘除
 * （ADR-0044 后续修订），所以这里的拒绝分支只作内部防御：任何调用方绕过
 * 归并层直接传空列表，仍得到显式错误而不是静默的 0 个包。
 */
function parseRuleSkillList(
  flag: string,
  raw: readonly string[] | undefined,
): { readonly ok: true; readonly items?: readonly string[] } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  const items = raw
    .flatMap((value) => value.split(","))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (items.length === 0) {
    return {
      ok: false,
      message: `invalid ${flag} ${JSON.stringify(raw.join(","))}: must be a non-empty path list`,
    };
  }
  return { ok: true, items };
}

export function parseCliArgs(argv: readonly string[]): ParseCliArgsResult {
  const [command, ...rest] = argv;
  const envError = envFlagError(rest);
  if (envError !== undefined) {
    return { ok: false, message: envError };
  }
  if (command === "review") {
    const mrError = legacyMrFlagError(rest);
    if (mrError !== undefined) {
      return { ok: false, message: mrError };
    }
    const outError = legacyOutFlagError(rest);
    if (outError !== undefined) {
      return { ok: false, message: outError };
    }
    const ruleSkillNameError = legacyRuleSkillNameFlagError(rest);
    if (ruleSkillNameError !== undefined) {
      return { ok: false, message: ruleSkillNameError };
    }
    const progressError = legacyProgressFlagError(rest);
    if (progressError !== undefined) {
      return { ok: false, message: progressError };
    }
  }
  if (command === "config") {
    return parseConfigCommand(rest);
  }
  if (command === "export") {
    return parseExportCommand(rest);
  }
  if (command === "clean") {
    return parseCleanCommand(rest);
  }
  if (command === "repo-spike" || command === "repo-review") {
    return parseRepoSpikeCommand(rest, command);
  }
  // 版本面（ADR-0079）：`version` 子命令与顶层 `--version` / `-v` 同义。
  // 放在配置装载之前（main 里直接返回），所以这里只认 `--json`，不接受
  // `--config`——版本命令不读配置，给了配置旗标是用法错误而不是静默忽略。
  if (command === "version" || command === "--version" || command === "-v") {
    return parseVersionCommand(rest);
  }
  if (command !== "review" && command !== "smoke") {
    return {
      ok: false,
      message:
        argv.length === 0
          ? "missing command (expected `review`, `smoke`, `config`, `export`, `clean`, `repo-review`, `repo-spike` or `version`)"
          : `unknown command ${JSON.stringify(command)} (expected \`review\`, \`smoke\`, \`config\`, \`export\`, \`clean\`, \`repo-review\`, \`repo-spike\` or \`version\`)`,
    };
  }
  const booleanFlags = command === "review" ? stripReviewBooleanFlags(rest) : undefined;
  if (booleanFlags !== undefined && !booleanFlags.ok) {
    return { ok: false, message: booleanFlags.message };
  }
  // `--model`（review）：ADR-0093 阶段 1 整段摘除，值不参与任何决定
  const modelStripped =
    command === "review" && booleanFlags !== undefined
      ? stripIgnoredModelFlag(booleanFlags.tokens)
      : undefined;
  const flagTokens =
    modelStripped !== undefined
      ? modelStripped.tokens
      : booleanFlags !== undefined && booleanFlags.ok
        ? booleanFlags.tokens
        : rest;
  const pathFilterStripped =
    command === "review" ? stripEmptyPathFilterFlags(flagTokens) : undefined;
  const afterPathFilters =
    pathFilterStripped !== undefined ? pathFilterStripped.tokens : flagTokens;
  const joined = command === "review" ? joinCommaListTokens(afterPathFilters) : undefined;
  const listTokens = joined !== undefined ? joined.tokens : afterPathFilters;
  const flags = parseFlags(
    listTokens,
    command === "review" ? KNOWN_REVIEW_FLAGS : KNOWN_SMOKE_FLAGS,
    command === "review" ? REPEATABLE_REVIEW_FLAGS : [],
  );
  if (!flags.ok) {
    return flags;
  }
  // smoke 的 `--model` 是探针目标（保留）；review 的已在上面摘除并忽略
  const model =
    command === "smoke"
      ? parseModelFlag(flags.values)
      : ({ ok: true } as const);
  if (!model.ok) {
    return model;
  }
  const config = parseConfigFlag(flags.values);
  if (!config.ok) {
    return config;
  }
  if (command === "smoke") {
    return {
      ok: true,
      command: "smoke",
      args: {
        ...(model.model !== undefined ? { model: model.model } : {}),
        ...(config.configPath !== undefined ? { configPath: config.configPath } : {}),
      },
    };
  }
  return parseReviewArgs(
    flags.values,
    flags.repeated,
    modelStripped?.ignoredModel,
    booleanFlags !== undefined && booleanFlags.ok ? booleanFlags.strict : false,
    booleanFlags !== undefined && booleanFlags.ok ? booleanFlags.progress : undefined,
    booleanFlags !== undefined && booleanFlags.ok ? booleanFlags.skillOnly : undefined,
    joined !== undefined ? joined.emptyFlags : [],
    pathFilterStripped !== undefined ? pathFilterStripped.emptyFlags : [],
  );
}

/**
 * repo-spike：一次性全仓探针。
 *
 * 参数面刻意比 review 窄：没有 MR 输入，只有仓库、分组、上限与规则包。
 * dry-run 不要求配置/API key；真跑仍走用户配置。
 */
function parseRepoSpikeCommand(
  rest: readonly string[],
  command: "repo-spike" | "repo-review" = "repo-spike",
): ParseCliArgsResult {
  // `--model` 与 review 同策略（ADR-0093）：接受但忽略，只回传「传过」供告警。
  const modelStripped = stripIgnoredModelFlag(rest);
  const stripped = stripRepoSpikeBooleanFlags(modelStripped.tokens);
  if (!stripped.ok) {
    return stripped;
  }
  const flags = parseFlags(
    stripped.tokens,
    KNOWN_REPO_SPIKE_FLAGS,
    REPEATABLE_REPO_SPIKE_FLAGS,
  );
  if (!flags.ok) {
    return flags;
  }

  const repo = flags.values.get("--repo");
  if (repo === undefined || repo.trim().length === 0) {
    return { ok: false, message: `${command} requires --repo <path>` };
  }
  // 任务 id 必需（ADR-0033 同口径）：落盘位置由它决定，不设缺省。
  const taskIdRaw = flags.values.get("--taskId");
  if (taskIdRaw === undefined) {
    return {
      ok: false,
      message: `missing required flag --taskId (output goes to <tasks root>/<taskId>)`,
    };
  }
  const taskId = checkTaskId(taskIdRaw);
  if (!taskId.ok) {
    return taskId;
  }
  const tasksDirRaw = flags.values.get("--tasks-dir");
  if (tasksDirRaw !== undefined && tasksDirRaw.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --tasks-dir ${JSON.stringify(tasksDirRaw)}: must be a non-empty directory path`,
    };
  }
  // `--out` 只是显式覆盖；缺席时由命令层解析 `<tasks 根>/<taskId>`。
  const outDir = flags.values.get("--out");
  if (outDir !== undefined && outDir.trim().length === 0) {
    return { ok: false, message: "--out must be a non-empty directory" };
  }
  // 以下数值 / 枚举旗标只在显式传入时进入 args；缺席交给
  // `limits.repoScan`（配置）→ 内置缺省合并（CLI > 配置 > 缺省）。
  const groupBy = flags.values.get("--group-by");
  if (
    groupBy !== undefined &&
    groupBy !== "directory" &&
    groupBy !== "files" &&
    groupBy !== "language" &&
    groupBy !== "none"
  ) {
    return {
      ok: false,
      message: `invalid --group-by ${JSON.stringify(groupBy)} (expected directory, files, language or none)`,
    };
  }

  const maxFilesPerGroup = parseOptionalSpikeInt(
    flags.values.get("--max-files-per-group"),
    "--max-files-per-group",
    1,
    1_000,
  );
  if (!maxFilesPerGroup.ok) {
    return maxFilesPerGroup;
  }
  const maxGroupChars = parseOptionalSpikeInt(
    flags.values.get("--max-group-chars"),
    "--max-group-chars",
    1_000,
    10_000_000,
  );
  if (!maxGroupChars.ok) {
    return maxGroupChars;
  }
  const maxGroups = parseOptionalSpikeInt(
    flags.values.get("--max-groups"),
    "--max-groups",
    1,
    100_000,
  );
  if (!maxGroups.ok) {
    return maxGroups;
  }
  const maxFiles = parseOptionalSpikeInt(
    flags.values.get("--max-files"),
    "--max-files",
    1,
    100_000,
  );
  if (!maxFiles.ok) {
    return maxFiles;
  }
  const maxFileChars = parseOptionalSpikeInt(
    flags.values.get("--max-file-chars"),
    "--max-file-chars",
    1_000,
    10_000_000,
  );
  if (!maxFileChars.ok) {
    return maxFileChars;
  }
  const maxRounds = parseOptionalSpikeInt(
    flags.values.get("--max-rounds"),
    "--max-rounds",
    1,
    10,
  );
  if (!maxRounds.ok) {
    return maxRounds;
  }
  const groupConcurrency = parseOptionalSpikeInt(
    flags.values.get("--group-concurrency"),
    "--group-concurrency",
    1,
    16,
  );
  if (!groupConcurrency.ok) {
    return groupConcurrency;
  }
  const maxTotalTokens = parseOptionalSpikeInt(
    flags.values.get("--max-total-tokens"),
    "--max-total-tokens",
    0,
    1_000_000_000,
  );
  if (!maxTotalTokens.ok) {
    return maxTotalTokens;
  }
  const groupAttempts = parseOptionalSpikeInt(
    flags.values.get("--group-attempts"),
    "--group-attempts",
    1,
    10,
  );
  if (!groupAttempts.ok) {
    return groupAttempts;
  }
  const groupTimeBudgetMinutes = parseOptionalSpikeInt(
    flags.values.get("--group-time-budget"),
    "--group-time-budget",
    0,
    1_440,
  );
  if (!groupTimeBudgetMinutes.ok) {
    return groupTimeBudgetMinutes;
  }

  const config = parseConfigFlag(flags.values);
  if (!config.ok) {
    return config;
  }

  const includeRaw = flags.repeated.get("--include");
  const excludeRaw = flags.repeated.get("--exclude");
  const include = parseRegexPatterns("--include", includeRaw);
  const exclude = parseRegexPatterns("--exclude", excludeRaw);

  const ruleSkillZips = splitCommaList(flags.repeated.get("--rule-skill-zip"));
  const ruleSkillDirs = splitCommaList(flags.repeated.get("--rule-skill"));
  const skillDirs = splitCommaList(flags.repeated.get("--skill"));
  const pathPrefix = flags.values.get("--path");
  const files = splitCommaList(flags.repeated.get("--files"));

  return {
    ok: true,
    command,
    args: {
      repo,
      taskId: taskId.taskId,
      ...(outDir !== undefined ? { outDir: outDir.trim() } : {}),
      ...(tasksDirRaw !== undefined ? { tasksDir: tasksDirRaw.trim() } : {}),
      ...(groupBy !== undefined ? { groupBy } : {}),
      ...(maxFilesPerGroup.value !== undefined
        ? { maxFilesPerGroup: maxFilesPerGroup.value }
        : {}),
      ...(maxGroupChars.value !== undefined ? { maxGroupChars: maxGroupChars.value } : {}),
      ...(maxGroups.value !== undefined ? { maxGroups: maxGroups.value } : {}),
      ...(maxFiles.value !== undefined ? { maxFiles: maxFiles.value } : {}),
      ...(maxFileChars.value !== undefined ? { maxFileChars: maxFileChars.value } : {}),
      ...(maxRounds.value !== undefined ? { maxRounds: maxRounds.value } : {}),
      ...(groupConcurrency.value !== undefined
        ? { groupConcurrency: groupConcurrency.value }
        : {}),
      ...(maxTotalTokens.value !== undefined
        ? { maxTotalTokens: maxTotalTokens.value }
        : {}),
      ...(groupAttempts.value !== undefined ? { groupAttempts: groupAttempts.value } : {}),
      ...(groupTimeBudgetMinutes.value !== undefined
        ? { groupTimeBudgetMs: groupTimeBudgetMinutes.value * 60_000 }
        : {}),
      resume: stripped.resume,
      ...(stripped.allowConfigChange ? { allowConfigChange: true } : {}),
      ...(stripped.includeTests ? { includeTests: true } : {}),
      dryRun: stripped.dryRun,
      ...(pathPrefix !== undefined && pathPrefix.trim().length > 0
        ? { pathPrefix: pathPrefix.trim() }
        : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(includeRaw !== undefined ? { includePatterns: include.items ?? [] } : {}),
      ...(excludeRaw !== undefined ? { excludePatterns: exclude.items ?? [] } : {}),
      ...(include.invalid.length + exclude.invalid.length > 0
        ? { ignoredPathFilterPatterns: [...include.invalid, ...exclude.invalid] }
        : {}),
      ...(modelStripped.ignoredModel !== undefined
        ? { ignoredModel: modelStripped.ignoredModel }
        : {}),
      ...(config.configPath !== undefined ? { configPath: config.configPath } : {}),
      ...(ruleSkillZips.length > 0 ? { ruleSkillZips } : {}),
      ...(ruleSkillDirs.length > 0 ? { ruleSkillDirs } : {}),
      ...(skillDirs.length > 0 ? { skillDirs } : {}),
      ...(stripped.strict ? { strictRuleSkill: true } : {}),
      ...(stripped.progress === false ? { progress: false } : {}),
    },
  };
}

function stripRepoSpikeBooleanFlags(rest: readonly string[]): {
  readonly ok: true;
  readonly tokens: readonly string[];
  readonly dryRun: boolean;
  readonly strict: boolean;
  readonly includeTests: boolean;
  readonly resume: boolean;
  readonly allowConfigChange: boolean;
  readonly progress?: boolean;
} | { readonly ok: false; readonly message: string } {
  const counts = new Map<string, number>();
  const tokens: string[] = [];
  for (const token of rest) {
    if (REPO_SPIKE_BOOLEAN_FLAGS.has(token)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    } else {
      tokens.push(token);
    }
  }
  for (const flag of REPO_SPIKE_BOOLEAN_FLAGS) {
    if ((counts.get(flag) ?? 0) > 1) {
      return { ok: false, message: `duplicate flag ${flag}` };
    }
  }
  return {
    ok: true,
    tokens,
    dryRun: counts.has("--dry-run"),
    strict: counts.has("--strict-rule-skill"),
    includeTests: counts.has("--include-tests"),
    resume: counts.has("--resume"),
    allowConfigChange: counts.has("--allow-config-change"),
    ...(counts.has("--no-progress") ? { progress: false } : {}),
  };
}

function parseSpikeInt(
  raw: string | undefined,
  flag: string,
  fallback: number,
  min: number,
  max: number,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) {
    return { ok: true, value: fallback };
  }
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    return { ok: false, message: `invalid ${flag} ${JSON.stringify(raw)}: expected an integer` };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return {
      ok: false,
      message: `invalid ${flag} ${JSON.stringify(raw)}: expected ${String(min)}..${String(max)}`,
    };
  }
  return { ok: true, value };
}

function parseOptionalSpikeInt(
  raw: string | undefined,
  flag: string,
  min: number,
  max: number,
): { readonly ok: true; readonly value?: number } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  const parsed = parseSpikeInt(raw, flag, min, min, max);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, value: parsed.value };
}

function splitCommaList(values: readonly string[] | undefined): readonly string[] {
  return (values ?? [])
    .flatMap((value) => value.split(","))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** config 子命令：`config <init|show>` + 四个旗标（布尔与有值分开处理） */
function parseConfigCommand(rest: readonly string[]): ParseCliArgsResult {
  const action = rest[0];
  if (action !== "init" && action !== "show") {
    return {
      ok: false,
      message:
        action === undefined
          ? "missing config action (expected `init` or `show`)"
          : `unknown config action ${JSON.stringify(action)} (expected \`init\` or \`show\`)`,
    };
  }
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  for (let index = 1; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === undefined || !KNOWN_CONFIG_FLAGS.includes(flag)) {
      return { ok: false, message: `unknown flag ${JSON.stringify(flag)}` };
    }
    if (flag === "--force" || flag === "--json") {
      if (booleans.has(flag)) {
        return { ok: false, message: `duplicate flag ${flag}` };
      }
      booleans.add(flag);
      continue;
    }
    if (values.has(flag)) {
      return { ok: false, message: `duplicate flag ${flag}` };
    }
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      return { ok: false, message: `flag ${flag} requires a value` };
    }
    values.set(flag, value);
    index += 1;
  }
  if (action === "show" && (booleans.has("--force") || values.has("--from-env"))) {
    return {
      ok: false,
      message: "--force / --from-env are only valid with `config init`",
    };
  }
  if (action === "init" && booleans.has("--json")) {
    return { ok: false, message: "--json is only valid with `config show`" };
  }
  const fromEnv = values.get("--from-env");
  if (fromEnv !== undefined && fromEnv.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --from-env ${JSON.stringify(fromEnv)}: must be a non-empty file path`,
    };
  }
  const config = parseConfigFlag(values);
  if (!config.ok) {
    return config;
  }
  return {
    ok: true,
    command: "config",
    args: {
      action,
      ...(config.configPath !== undefined ? { configPath: config.configPath } : {}),
      ...(booleans.has("--force") ? { force: true } : {}),
      ...(booleans.has("--json") ? { json: true } : {}),
      ...(fromEnv !== undefined ? { fromEnv } : {}),
    },
  };
}

/**
 * 剥离 review 的无值布尔旗标（`--strict-rule-skill` / `--no-progress` /
 * `--skill-only`；旗标循环是 k-v 成对，无值旗标必须先摘除）。单趟计数：
 * 重复出现 = 重复旗标（`--progress` 已移除，见 `legacyProgressFlagError`）。
 */
function stripReviewBooleanFlags(rest: readonly string[]): {
  readonly ok: true;
  readonly tokens: readonly string[];
  readonly strict: boolean;
  readonly skillOnly?: boolean;
  readonly progress?: boolean;
} | { readonly ok: false; readonly message: string } {
  const known = new Set(["--strict-rule-skill", "--no-progress", "--skill-only"]);
  const counts = new Map<string, number>();
  const tokens: string[] = [];
  for (const token of rest) {
    if (known.has(token)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    } else {
      tokens.push(token);
    }
  }
  for (const flag of known) {
    if ((counts.get(flag) ?? 0) > 1) {
      return { ok: false, message: `duplicate flag ${flag}` };
    }
  }
  return {
    ok: true,
    tokens,
    strict: counts.has("--strict-rule-skill"),
    ...(counts.has("--skill-only") ? { skillOnly: true } : {}),
    ...(counts.has("--no-progress") ? { progress: false } : {}),
  };
}

/**
 * `--model` 已废弃（ADR-0093 阶段 1）：review 面**接受但不使用**，值被忽略。
 * 在旗标循环前整段摘除——裸旗标 / 空值 / 重复出现都不再是用法错误（值已无意义），
 * 只把「传过」这一事实（及首个非空值）回传给调用方做可见告警（零静默）。
 * smoke 不走这里：它的 `--model` 是探针目标，仍按原口径校验。
 */
function stripIgnoredModelFlag(rest: readonly string[]): {
  readonly tokens: readonly string[];
  readonly ignoredModel?: { readonly raw?: string };
} {
  const tokens: string[] = [];
  let present = false;
  let raw: string | undefined;
  let index = 0;
  while (index < rest.length) {
    const token = rest[index];
    if (token !== "--model") {
      tokens.push(token as string);
      index += 1;
      continue;
    }
    present = true;
    const next = rest[index + 1];
    // 值位置吞旗标的判据与 parseFlags 同口径：以 -- 开头 = 没有值（裸旗标）
    if (next !== undefined && !next.startsWith("--")) {
      if (raw === undefined && next.trim().length > 0) {
        raw = next;
      }
      index += 2;
      continue;
    }
    index += 1;
  }
  return {
    tokens,
    ...(present ? { ignoredModel: raw !== undefined ? { raw } : {} } : {}),
  };
}

/**
 * export 子命令（ADR-0036 / ADR-0072）：三个有值旗标 + 一个布尔旗标
 * `--native`（表示切换）。`--taskId` 与 `review` 同口径校验（单段目录名）；
 * `--path` / `--tasks-dir` 只要求非空（相对路径按 cwd 解析，交给执行层）。
 */
function parseExportCommand(rest: readonly string[]): ParseCliArgsResult {
  const stripped = stripExportNativeFlag(rest);
  if (!stripped.ok) {
    return stripped;
  }
  const flags = parseFlags(stripped.tokens, KNOWN_EXPORT_FLAGS);
  if (!flags.ok) {
    return flags;
  }
  const taskIdRaw = flags.values.get("--taskId");
  let taskId: string | undefined;
  if (taskIdRaw !== undefined) {
    const checked = checkTaskId(taskIdRaw);
    if (!checked.ok) {
      return checked;
    }
    taskId = checked.taskId;
  }
  const tasksDir = flags.values.get("--tasks-dir");
  if (tasksDir !== undefined && tasksDir.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --tasks-dir ${JSON.stringify(tasksDir)}: must be a non-empty directory path`,
    };
  }
  const destPath = flags.values.get("--path");
  if (destPath !== undefined && destPath.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --path ${JSON.stringify(destPath)}: must be a non-empty directory path`,
    };
  }
  const traceDir = flags.values.get("--trace");
  if (traceDir !== undefined && traceDir.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --trace ${JSON.stringify(traceDir)}: must be a non-empty directory path`,
    };
  }
  if (traceDir !== undefined && (stripped.jsonl || stripped.html)) {
    return {
      ok: false,
      message: `${stripped.html ? "--html" : "--jsonl"} and --trace are mutually exclusive`,
    };
  }
  return {
    ok: true,
    command: "export",
    args: {
      ...(taskId !== undefined ? { taskId } : {}),
      ...(tasksDir !== undefined ? { tasksDir } : {}),
      ...(destPath !== undefined ? { destPath } : {}),
      ...(stripped.jsonl ? { jsonl: true } : {}),
      ...(stripped.html ? { html: true } : {}),
      ...(stripped.native ? { native: true } : {}),
      ...(stripped.opencode ? { opencode: true } : {}),
      ...(traceDir !== undefined ? { traceDir } : {}),
    },
  };
}

/**
 * clean 子命令（ADR-0138）：tasks 目录清理。
 *
 * - 缺省 dry-run，`--apply` 才真正删除；
 * - 删除范围必须至少给一个边界：`--task`（定向）或 `--older-than` / `--keep-latest`（批量）；
 * - `--task` 与批量过滤互斥，避免「既指定任务又按年龄筛掉」的歧义；
 * - 旗标只做语法校验，根解析 / 安全护栏 / 实际删除在执行层。
 */
function parseCleanCommand(rest: readonly string[]): ParseCliArgsResult {
  const stripped = stripCleanBooleanFlags(rest);
  if (!stripped.ok) {
    return stripped;
  }
  const flags = parseFlags(stripped.tokens, KNOWN_CLEAN_FLAGS, REPEATABLE_CLEAN_FLAGS);
  if (!flags.ok) {
    return flags;
  }
  if (stripped.apply && stripped.dryRun) {
    return { ok: false, message: "conflicting flags --apply and --dry-run" };
  }

  const olderThanRaw = flags.values.get("--older-than");
  let olderThanMs: number | undefined;
  if (olderThanRaw !== undefined) {
    const parsed = parseDurationMs(olderThanRaw, "--older-than");
    if (!parsed.ok) {
      return parsed;
    }
    olderThanMs = parsed.ms;
  }

  const keepLatestRaw = flags.values.get("--keep-latest");
  let keepLatest: number | undefined;
  if (keepLatestRaw !== undefined) {
    const parsed = parseNonNegativeInt(keepLatestRaw, "--keep-latest");
    if (!parsed.ok) {
      return parsed;
    }
    keepLatest = parsed.value;
  }

  const tasks: string[] = [];
  for (const raw of flags.repeated.get("--task") ?? []) {
    const checked = checkTaskId(raw);
    if (!checked.ok) {
      return checked;
    }
    if (!tasks.includes(checked.taskId)) {
      tasks.push(checked.taskId);
    }
  }
  if (tasks.length > 0 && (olderThanMs !== undefined || keepLatest !== undefined)) {
    return {
      ok: false,
      message: "conflicting flags --task and --older-than / --keep-latest (choose one cleanup mode)",
    };
  }
  if (tasks.length === 0 && olderThanMs === undefined && keepLatest === undefined) {
    return {
      ok: false,
      message: "clean requires one of --task <id>, --older-than <duration>, or --keep-latest <n>",
    };
  }

  const roots: string[] = [];
  for (const raw of flags.repeated.get("--root") ?? []) {
    if (raw.trim().length === 0) {
      return {
        ok: false,
        message: `invalid --root ${JSON.stringify(raw)}: must be a non-empty directory path`,
      };
    }
    if (!roots.includes(raw)) {
      roots.push(raw);
    }
  }

  const config = parseConfigFlag(flags.values);
  if (!config.ok) {
    return config;
  }

  return {
    ok: true,
    command: "clean",
    args: {
      apply: stripped.apply,
      ...(olderThanMs !== undefined ? { olderThanMs } : {}),
      ...(keepLatest !== undefined ? { keepLatest } : {}),
      ...(tasks.length > 0 ? { tasks } : {}),
      ...(roots.length > 0 ? { roots } : {}),
      ...(stripped.allKnown ? { allKnown: true } : {}),
      ...(stripped.onlyLogs ? { onlyLogs: true } : {}),
      ...(stripped.json ? { json: true } : {}),
      ...(stripped.quiet ? { quiet: true } : {}),
      ...(config.configPath !== undefined ? { configPath: config.configPath } : {}),
    },
  };
}

function stripCleanBooleanFlags(rest: readonly string[]): {
  readonly ok: true;
  readonly tokens: readonly string[];
  readonly apply: boolean;
  readonly dryRun: boolean;
  readonly allKnown: boolean;
  readonly onlyLogs: boolean;
  readonly json: boolean;
  readonly quiet: boolean;
} | { readonly ok: false; readonly message: string } {
  const counts = new Map<string, number>();
  const tokens: string[] = [];
  for (const token of rest) {
    if (CLEAN_BOOLEAN_FLAGS.has(token)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    } else {
      tokens.push(token);
    }
  }
  for (const flag of CLEAN_BOOLEAN_FLAGS) {
    if ((counts.get(flag) ?? 0) > 1) {
      return { ok: false, message: `duplicate flag ${flag}` };
    }
  }
  return {
    ok: true,
    tokens,
    apply: counts.has("--apply"),
    dryRun: counts.has("--dry-run"),
    allKnown: counts.has("--all-known"),
    onlyLogs: counts.has("--only-logs"),
    json: counts.has("--json"),
    quiet: counts.has("--quiet"),
  };
}

const DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

function parseDurationMs(
  raw: string,
  flag: string,
): { readonly ok: true; readonly ms: number } | { readonly ok: false; readonly message: string } {
  const match = /^(\d+)([smhdw])$/i.exec(raw.trim());
  if (match === null) {
    return {
      ok: false,
      message: `invalid ${flag} ${JSON.stringify(raw)}: expected <n><s|m|h|d|w> (e.g. 30d, 12h, 90m)`,
    };
  }
  const amount = Number(match[1] ?? "0");
  const unit = (match[2] ?? "").toLowerCase();
  const multiplier = DURATION_UNIT_MS[unit];
  if (multiplier === undefined) {
    return {
      ok: false,
      message: `invalid ${flag} ${JSON.stringify(raw)}: expected <n><s|m|h|d|w> (e.g. 30d, 12h, 90m)`,
    };
  }
  const ms = amount * multiplier;
  if (!Number.isSafeInteger(ms)) {
    return { ok: false, message: `invalid ${flag} ${JSON.stringify(raw)}: duration is too large` };
  }
  return { ok: true, ms };
}

function parseNonNegativeInt(
  raw: string,
  flag: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly message: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `invalid ${flag} ${JSON.stringify(raw)}: expected a non-negative integer`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return { ok: false, message: `invalid ${flag} ${JSON.stringify(raw)}: value is too large` };
  }
  return { ok: true, value };
}

/** 剥离 export 的无值布尔旗标（旗标循环是 k-v 成对，布尔必须先摘除） */
function stripExportNativeFlag(rest: readonly string[]): {
  readonly ok: true;
  readonly tokens: readonly string[];
  readonly native: boolean;
  readonly opencode: boolean;
  readonly jsonl: boolean;
  readonly html: boolean;
} | { readonly ok: false; readonly message: string } {
  const seen = new Set<string>();
  const booleanFlags = ["--native", "--opencode", "--jsonl", "--html"] as const;
  const tokens: string[] = [];
  for (const token of rest) {
    if ((booleanFlags as readonly string[]).includes(token)) {
      if (seen.has(token)) {
        return { ok: false, message: `duplicate flag ${token}` };
      }
      seen.add(token);
    } else {
      tokens.push(token);
    }
  }
  const native = seen.has("--native");
  const opencode = seen.has("--opencode");
  const jsonl = seen.has("--jsonl");
  const html = seen.has("--html");
  if (native && opencode) {
    return { ok: false, message: "--native and --opencode are mutually exclusive" };
  }
  if (jsonl && html) {
    return { ok: false, message: "--jsonl and --html are mutually exclusive" };
  }
  const format = jsonl ? "--jsonl" : html ? "--html" : undefined;
  if (format !== undefined && native) {
    return { ok: false, message: `${format} and --native are mutually exclusive` };
  }
  if (format !== undefined && opencode) {
    return { ok: false, message: `${format} and --opencode are mutually exclusive` };
  }
  return { ok: true, tokens, native, opencode, jsonl, html };
}

/**
 * version 子命令（ADR-0079）：只认无值布尔旗标 `--json`。
 * 版本命令要在任何配置装载之前完成，所以参数面刻意窄到不能再窄——
 * 未知旗标是用法错误（打印 usage + exit 1），不静默忽略。
 */
function parseVersionCommand(rest: readonly string[]): ParseCliArgsResult {
  let json = false;
  for (const flag of rest) {
    if (flag !== "--json") {
      return { ok: false, message: `unknown flag ${JSON.stringify(flag)}` };
    }
    if (json) {
      return { ok: false, message: "duplicate flag --json" };
    }
    json = true;
  }
  return { ok: true, command: "version", args: json ? { json: true } : {} };
}

/** review 面必填与缺省：--repo / （--mr-diff | --mr-json）（caseId = 文件名去扩展名）、--issue 缺省空 */
function parseReviewArgs(
  values: Map<string, string>,
  repeated: ReadonlyMap<string, readonly string[]>,
  ignoredModel: { readonly raw?: string } | undefined,
  strict: boolean,
  progress: boolean | undefined,
  skillOnly: boolean | undefined,
  emptyRuleSkillFlags: readonly string[],
  emptyPathFilterFlags: readonly string[],
): { readonly ok: true; readonly command: "review"; readonly args: ReviewCliArgs } | { readonly ok: false; readonly message: string } {
  const repo = values.get("--repo");
  if (repo === undefined) {
    return { ok: false, message: "missing required flag --repo" };
  }
  // 输入形态二选一（ADR-0029）：都省略或都给都是用法错误——不静默取其一
  const mrDiff = values.get("--mr-diff");
  const mrJson = values.get("--mr-json");
  if (mrDiff !== undefined && mrJson !== undefined) {
    return {
      ok: false,
      message: "conflicting flags --mr-diff and --mr-json (give exactly one)",
    };
  }
  const mr = mrDiff ?? mrJson;
  if (mr === undefined) {
    return { ok: false, message: "missing required flag --mr-diff (or --mr-json)" };
  }
  const mrFormat = mrJson !== undefined ? ("json" as const) : undefined;
  // 任务 id 必需（ADR-0033）：落盘位置由它决定，不设缺省——漏传是用法错误，不静默兜底
  const taskIdRaw = values.get("--taskId");
  if (taskIdRaw === undefined) {
    return { ok: false, message: "missing required flag --taskId (output goes to <tasks root>/<taskId>)" };
  }
  const taskId = checkTaskId(taskIdRaw);
  if (!taskId.ok) {
    return taskId;
  }
  const tasksDirRaw = values.get("--tasks-dir");
  if (tasksDirRaw !== undefined && tasksDirRaw.trim().length === 0) {
    return {
      ok: false,
      message: `invalid --tasks-dir ${JSON.stringify(tasksDirRaw)}: must be a non-empty directory path`,
    };
  }
  const ruleSkillZips = parseRuleSkillList("--rule-skill-zip", repeated.get("--rule-skill-zip"));
  if (!ruleSkillZips.ok) {
    return ruleSkillZips;
  }
  const ruleSkillDirs = parseRuleSkillList("--rule-skill", repeated.get("--rule-skill"));
  if (!ruleSkillDirs.ok) {
    return ruleSkillDirs;
  }
  const skillDirs = parseRuleSkillList("--skill", repeated.get("--skill"));
  if (!skillDirs.ok) {
    return skillDirs;
  }
  // --skill-only（ADR-0153）：至少要传一个 Skill 输入（流程或规则）；
  // 「只跳过通用检视」必须有检视者，否则没有意义——用法错误，不落 run。
  if (
    skillOnly === true &&
    (ruleSkillZips.items ?? []).length === 0 &&
    (ruleSkillDirs.items ?? []).length === 0 &&
    (skillDirs.items ?? []).length === 0
  ) {
    return {
      ok: false,
      message:
        "--skill-only 需要至少一个 Skill 输入（--skill / --rule-skill / --rule-skill-zip）——没有 Skill 就没有检视者，不回退通用检视（ADR-0153）",
    };
  }
  // 检视范围正则（ADR-0078）：缺席 = 用配置；出现且空 = 本次清空该维度；
  // 非法条目只忽略该条（可见提示），不中断命令。
  const includeRaw = repeated.get("--include");
  const excludeRaw = repeated.get("--exclude");
  const includeParsed = parseRegexPatterns("--include", includeRaw);
  const excludeParsed = parseRegexPatterns("--exclude", excludeRaw);
  const includePatterns =
    includeRaw !== undefined || emptyPathFilterFlags.includes("--include")
      ? (includeParsed.items ?? [])
      : undefined;
  const excludePatterns =
    excludeRaw !== undefined || emptyPathFilterFlags.includes("--exclude")
      ? (excludeParsed.items ?? [])
      : undefined;
  const ignoredPathFilterPatterns = [...includeParsed.invalid, ...excludeParsed.invalid];
  const config = parseConfigFlag(values);
  if (!config.ok) {
    return config;
  }

  return {
    ok: true,
    command: "review",
    args: {
      repo,
      mr,
      ...(mrFormat !== undefined ? { mrFormat } : {}),
      caseId: basename(mr).replace(/\.[^.]*$/, ""),
      issue: values.get("--issue") ?? "",
      taskId: taskId.taskId,
      ...(tasksDirRaw !== undefined ? { tasksDir: tasksDirRaw } : {}),
      ...(ignoredModel !== undefined ? { ignoredModel } : {}),
      ...(config.configPath !== undefined ? { configPath: config.configPath } : {}),
      ...(ruleSkillZips.items !== undefined ? { ruleSkillZips: ruleSkillZips.items } : {}),
      ...(ruleSkillDirs.items !== undefined ? { ruleSkillDirs: ruleSkillDirs.items } : {}),
      ...(skillDirs.items !== undefined ? { skillDirs: skillDirs.items } : {}),
      ...(includePatterns !== undefined ? { includePatterns } : {}),
      ...(excludePatterns !== undefined ? { excludePatterns } : {}),
      ...(emptyPathFilterFlags.length > 0
        ? { emptyPathFilterFlags: [...emptyPathFilterFlags] }
        : {}),
      ...(ignoredPathFilterPatterns.length > 0
        ? { ignoredPathFilterPatterns: [...ignoredPathFilterPatterns] }
        : {}),
      ...(emptyRuleSkillFlags.length > 0 ? { emptyRuleSkillFlags: [...emptyRuleSkillFlags] } : {}),
      ...(strict ? { strictRuleSkill: true } : {}),
      ...(skillOnly === true ? { skillOnly: true } : {}),
      ...(progress !== undefined ? { progress } : {}),
    },
  };
}
