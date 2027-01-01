import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import { reviewPriorityFor } from "./config-limits.js";

import {
  CONFIG_VERSION,
  ConfigError,
  DEFAULT_CODEINTEL,
  DEFAULT_CONFIG_TEMPLATE,
  DEFAULT_GATEWAY_MAX_TOKENS,
  DEFAULT_LIMITS,
  DEFAULT_MODEL_ID,
  OFFICIAL_REVIEWER_BASE_URL,
  configSnapshot,
  isOfficialReviewerBaseUrl,
  loadConfig,
  modelIdForGateway,
  requireApiKey,
  resolveConfigPath,
  writeConfigFile,
} from "./config.js";

const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagent-config-"));
  temps.push(dir);
  return dir;
}

function writeConfig(text: string): string {
  const path = join(tempDir(), "PiAgent.jsonc");
  writeFileSync(path, text, "utf8");
  return path;
}

function minimalConfig(extra = ""): string {
  return `{
    "version": 1,
    "reviewer": { "apiKey": "sk-sentinel", "baseUrl": "https://gw.example.com/v1/" }${extra}
  }`;
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveConfigPath", () => {
  test("--config 相对路径按 cwd 解析，且不碰 home", () => {
    expect(
      resolveConfigPath({
        configPath: "conf/pi.json",
        cwd: "C:\\work",
        env: {},
        platform: "win32",
      }),
    ).toBe("C:\\work\\conf\\pi.json");
  });

  test("Windows 读 USERPROFILE，POSIX 读 HOME", () => {
    expect(
      resolveConfigPath({ env: { USERPROFILE: "C:\\Users\\Li", HOME: "/home/li" }, platform: "win32" }),
    ).toBe("C:\\Users\\Li\\.PiAgent\\PiAgent.jsonc");
    expect(
      resolveConfigPath({ env: { USERPROFILE: "C:\\Users\\Li", HOME: "/home/li" }, platform: "linux" }),
    ).toBe("/home/li/.PiAgent/PiAgent.jsonc");
  });

  test("home 为空 = fail fast（不回落 os.homedir）", () => {
    expect(() => resolveConfigPath({ env: { HOME: "  " }, platform: "linux" })).toThrow(ConfigError);
    expect(() => resolveConfigPath({ env: {}, platform: "win32" })).toThrow(/--config/);
  });
});

describe("loadConfig：缺省与形状", () => {
  test("文件缺失 = 全缺省（不报错）", () => {
    const path = join(tempDir(), "absent.json");
    const { config, warnings } = loadConfig({ configPath: path });
    expect(warnings).toEqual([]);
    expect(config.exists).toBe(false);
    expect(config.version).toBe(CONFIG_VERSION);
    expect(config.reviewer).toEqual({
      apiKey: null,
      baseUrl: OFFICIAL_REVIEWER_BASE_URL,
      maxOutputTokens: null,
      contextWindow: 200_000,
      stripModelPrefix: true,
      modelFallback: "off",
    });
    expect(config.model).toEqual({ default: DEFAULT_MODEL_ID, presentation: null });
    expect(config.limits).toEqual(DEFAULT_LIMITS);
  });

  test("最小文件：reviewer 生效、baseUrl 尾斜杠归一并记录来源", () => {
    const path = writeConfig(minimalConfig());
    const { config } = loadConfig({ configPath: path });
    expect(config.exists).toBe(true);
    expect(config.reviewer.apiKey).toBe("sk-sentinel");
    expect(config.reviewer.baseUrl).toBe("https://gw.example.com/v1");
    expect(config.overridden).toEqual(["reviewer.apiKey", "reviewer.baseUrl"]);
    expect(config.digest).toMatch(/^[0-9a-f]{12}$/);
  });

  test("JSONC：注释 + 尾逗号", () => {
    const path = writeConfig(`{
      // 注释
      "version": 1,
      "reviewer": { "apiKey": "k", /* block */ },
    }`);
    expect(loadConfig({ configPath: path }).config.reviewer.apiKey).toBe("k");
  });

  test("BOM 不炸", () => {
    const path = writeConfig(`\uFEFF{"version":1,"reviewer":{"apiKey":"k"}}`);
    expect(loadConfig({ configPath: path }).config.reviewer.apiKey).toBe("k");
  });

  test("空 apiKey 视同缺失（模板初始态）", () => {
    const path = writeConfig(`{"version":1,"reviewer":{"apiKey":"   "}}`);
    const { config } = loadConfig({ configPath: path });
    expect(config.reviewer.apiKey).toBe(null);
    expect(() => requireApiKey(config)).toThrow(/config init/);
  });

  test("digest 是配置指纹：同值同摘要，改 limit 即变", () => {
    const a = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    const b = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(a.digest).toBe(b.digest);
    const c = loadConfig({
      configPath: writeConfig(
        minimalConfig(`, "limits": { "timeouts": { "skillBashMs": 60000 } }`),
      ),
    }).config;
    expect(c.digest).not.toBe(a.digest);
    expect(c.overridden).toContain("limits.timeouts.skillBashMs");
  });

  test("tasksDir（ADR-0137）：缺省 null；文件值进快照与 overridden；空串 fail fast", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.tasksDir).toBeNull();
    expect(configSnapshot(defaults).values["tasksDir"]).toBeNull();

    const config = loadConfig({
      configPath: writeConfig(minimalConfig(`,\n  "tasksDir": "/srv/review/tasks"`)),
    }).config;
    expect(config.tasksDir).toBe("/srv/review/tasks");
    expect(config.overridden).toContain("tasksDir");
    expect(configSnapshot(config).values["tasksDir"]).toBe("/srv/review/tasks");

    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,\n  "tasksDir": "  "`)) }),
    ).toThrow(/tasksDir must be a non-empty path or null/);
  });

  test("全量生效值进 values，secret 只记 set", () => {
    const path = writeConfig(minimalConfig());
    const snapshot = configSnapshot(loadConfig({ configPath: path }).config);
    expect(snapshot.secret).toEqual({ "reviewer.apiKey": "set" });
    expect(snapshot.values["limits.timeouts.skillPassMs"]).toBe(DEFAULT_LIMITS.timeouts.skillPassMs);
    expect(snapshot.values["model.default"]).toBe(DEFAULT_MODEL_ID);
    expect(JSON.stringify(snapshot)).not.toContain("sk-sentinel");
  });
});

describe("loadConfig：失败策略", () => {
  test("version 缺失 / 不等 = fail fast", () => {
    expect(() => loadConfig({ configPath: writeConfig(`{}`) })).toThrow(/version is required/);
    expect(() => loadConfig({ configPath: writeConfig(`{"version":2}`) })).toThrow(/version must be 1/);
  });

  test("类型错与越界都 fail fast，指出键路径", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(`{"version":1,"limits":{"concurrency":{"suggestion":"4"}}}`) }),
    ).not.toThrow(); // ADR-0091：concurrency 分区已删，未知键只警告
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"timeouts":{"skillPassMs":0}}`)) }),
    ).toThrow(/skillPassMs must be in 1000…3600000/);
  });

  test("0 对字数上限也非法", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"micro":{"queryEchoChars":0}}`)) }),
    ).toThrow(/queryEchoChars must be in 1…10000/);
  });

  test("未知键 = 警告继续（带最近键提示）", () => {
    const { warnings, config } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"boundary":{"maxFile":5}}`)),
    });
    expect(config.limits.boundary.maxFiles).toBe(DEFAULT_LIMITS.boundary.maxFiles);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("unknown key limits.boundary.maxFile");
    expect(warnings[0]).toContain("did you mean maxFiles?");
  });

  test("limits.loop.maxRounds 可配（缺省 3；越界 fail fast）", () => {
    const { config } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"loop":{"maxRounds":5}}`)),
    });
    expect(config.limits.loop.maxRounds).toBe(5);
    expect(DEFAULT_LIMITS.loop.maxRounds).toBe(3);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"loop":{"maxRounds":0}}`)) }),
    ).toThrow(/maxRounds must be in 1…20/);
  });

  test("limits.loop.phase5Sweep 可配（缺省 false）", () => {
    const { config } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"loop":{"phase5Sweep":true}}`)),
    });
    expect(config.limits.loop.phase5Sweep).toBe(true);
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.loop.phase5Sweep).toBe(false);
  });

  test("limits.retrieval：硬护栏缺省 0，软检查点缺省 4/8/24/1，可配且上限校验", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.retrieval).toEqual({
      maxReadsPerFile: 0,
      maxConsecutiveEmptySearches: 0,
      maxReadCharsPerRun: 0,
      softMaxReadsPerFile: 4,
      softCheckpointSearchCalls: 8,
      softCheckpointToolCalls: 24,
      softCheckpointMaxPerPhase: 1,
      diffOnly: false,
    });
    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"retrieval":{"maxReadsPerFile":3,"maxConsecutiveEmptySearches":4,"maxReadCharsPerRun":400000,"softMaxReadsPerFile":5,"softCheckpointSearchCalls":9,"softCheckpointToolCalls":30,"softCheckpointMaxPerPhase":2,"diffOnly":true}}`,
        ),
      ),
    }).config;
    expect(tuned.limits.retrieval.maxReadsPerFile).toBe(3);
    expect(tuned.limits.retrieval.maxConsecutiveEmptySearches).toBe(4);
    expect(tuned.limits.retrieval.maxReadCharsPerRun).toBe(400000);
    expect(tuned.limits.retrieval.softMaxReadsPerFile).toBe(5);
    expect(tuned.limits.retrieval.softCheckpointSearchCalls).toBe(9);
    expect(tuned.limits.retrieval.softCheckpointToolCalls).toBe(30);
    expect(tuned.limits.retrieval.softCheckpointMaxPerPhase).toBe(2);
    expect(tuned.limits.retrieval.diffOnly).toBe(true);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"retrieval":{"maxReadsPerFile":-1}}`)),
      }),
    ).toThrow(/maxReadsPerFile/);
  });

  test("limits.repoScan：缺省 5 文件 / 80k 组 / 120k 文件，工具预算统一走 limits.toolBudget", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.repoScan).toEqual(DEFAULT_LIMITS.repoScan);
    expect(defaults.limits.repoScan.maxFilesPerGroup).toBe(5);
    expect(defaults.limits.repoScan.maxGroupChars).toBe(80_000);
    expect(defaults.limits.repoScan.maxFileChars).toBe(120_000);
    expect(defaults.limits.repoScan.trackedOnly).toBe(true);
    expect(defaults.limits.repoScan.groupConcurrency).toBe(5);
    expect(defaults.limits.repoScan.groupAttempts).toBe(1);
    expect(defaults.limits.repoScan.groupTimeBudgetMs).toBe(1_800_000);
    expect(defaults.limits.repoScan.groupMaxMs).toBe(3_600_000);
    // A2：P1–P3 快档 90/180；P4–P6 慢档 660/660；一次性 660；重试 2 次。
    expect(defaults.limits.repoScan.timeouts).toEqual({
      reviewTurnMs: 90_000,
      reviewTurnIdleMs: 180_000,
      slowPhaseTurnMs: 660_000,
      slowPhaseIdleMs: 660_000,
      slowFromPhase: 4,
      oneShotMs: 660_000,
    });
    expect(defaults.limits.repoScan.retry).toEqual({
      streamReplayBudgetMs: 1_800_000,
      reviewTurnAttempts: 2,
      streamAttempts: 2,
    });
    expect(defaults.limits.repoScan.retrievalMaxReadChars).toBe(120_000);
    // ADR-0147：缺省跳过仓库根级隐藏路径（.github/**、.vscode/** 等）
    expect(defaults.limits.repoScan.excludeRegex).toEqual(["^\\."]);

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"repoScan":{"groupBy":"language","maxFilesPerGroup":8,"maxGroupChars":80000,"groupConcurrency":3,"groupAttempts":4,"groupTimeBudgetMs":1200000,"timeouts":{"reviewTurnMs":120000,"slowPhaseTurnMs":720000,"slowFromPhase":5},"retry":{"reviewTurnAttempts":3},"retrievalMaxReadChars":60000,"includeTests":true,"trackedOnly":false,"includeRegex":["^src/"],"excludeRegex":["\\\\.test\\\\.ts$"]}}`,
        ),
      ),
    }).config;
    expect(tuned.limits.repoScan).toMatchObject({
      groupBy: "language",
      maxFilesPerGroup: 8,
      maxGroupChars: 80_000,
      groupConcurrency: 3,
      groupAttempts: 4,
      groupTimeBudgetMs: 1_200_000,
      timeouts: {
        reviewTurnMs: 120_000,
        slowPhaseTurnMs: 720_000,
        slowFromPhase: 5,
      },
      retry: { reviewTurnAttempts: 3 },
      retrievalMaxReadChars: 60_000,
      includeTests: true,
      trackedOnly: false,
      includeRegex: ["^src/"],
      excludeRegex: ["\\.test\\.ts$"],
    });
    expect(tuned.overridden.some((key) => key.startsWith("limits.repoScan"))).toBe(true);

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"repoScan":{"groupBy":"module"}}`)),
      }),
    ).toThrow(/repoScan.groupBy/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"repoScan":{"maxFilesPerGroup":0}}`)),
      }),
    ).toThrow(/maxFilesPerGroup/);
    // 旧键已移除：不报错，但必须留下未知键告警（不静默）。
    const legacy = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"repoScan":{"maxToolCallsPerFile":6}}`)),
    });
    expect(legacy.warnings.some((warning) => warning.includes("maxToolCallsPerFile"))).toBe(
      true,
    );

    // groupConcurrency：1–16；16 是合法上界，17 拒绝。
    const maxConcurrency = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"repoScan":{"groupConcurrency":16}}`)),
    }).config;
    expect(maxConcurrency.limits.repoScan.groupConcurrency).toBe(16);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"repoScan":{"groupConcurrency":17}}`)),
      }),
    ).toThrow(/repoScan\.groupConcurrency/);

    // A2 慢阶段：slowFromPhase 1–6；0 与 7 拒绝。
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"repoScan":{"timeouts":{"slowFromPhase":7}}}`),
        ),
      }),
    ).toThrow(/slowFromPhase/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"repoScan":{"timeouts":{"slowPhaseTurnMs":0}}}`),
        ),
      }),
    ).toThrow(/slowPhaseTurnMs/);
  });

  test("limits.languageRules：mr / repo 独立开关，缺省全开", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.languageRules).toEqual({ mr: true, repo: true });

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"languageRules":{"mr":true,"repo":true}}`),
      ),
    }).config;
    expect(tuned.limits.languageRules).toEqual({ mr: true, repo: true });
    expect(tuned.overridden).toContain("limits.languageRules.mr");

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"languageRules":{"mr":"yes"}}`)),
      }),
    ).toThrow(/languageRules.mr/);
  });

  test("limits.reviewPriority：mr / repo 独立枚举，缺省 mr=precision / repo=balanced", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.reviewPriority).toEqual({ mr: "precision", repo: "balanced" });

    const mrOnly = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"reviewPriority":{"mr":"recall"}}`),
      ),
    }).config;
    expect(mrOnly.limits.reviewPriority).toEqual({ mr: "recall", repo: "balanced" });
    expect(mrOnly.overridden).toContain("limits.reviewPriority.mr");

    const repoOnly = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"reviewPriority":{"repo":"recall"}}`),
      ),
    }).config;
    expect(repoOnly.limits.reviewPriority).toEqual({ mr: "precision", repo: "recall" });

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"reviewPriority":{"repo":"aggressive"}}`),
        ),
      }),
    ).toThrow(/reviewPriority\.repo/);
  });

  test("reviewPriorityFor：repo 走 repo 键，diff / 缺省走 mr 键", () => {
    const limits = { mr: "recall", repo: "balanced" } as const;
    expect(reviewPriorityFor("diff", limits)).toBe("recall");
    expect(reviewPriorityFor(undefined, limits)).toBe("recall");
    expect(reviewPriorityFor("repo", limits)).toBe("balanced");
  });

  test("limits.priorityExperiment：缺省 precision-neutral-scope（仅 precision 档）；只接受已知取值（RM-02）", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.priorityExperiment).toBe("precision-neutral-scope");

    const combo = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"priorityExperiment":"combo-type-gate"}`),
      ),
    }).config;
    expect(combo.limits.priorityExperiment).toBe("combo-type-gate");

    const salience = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"priorityExperiment":"salience-1a"}`),
      ),
    }).config;
    expect(salience.limits.priorityExperiment).toBe("salience-1a");

    const salience1b = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"priorityExperiment":"salience-1b"}`),
      ),
    }).config;
    expect(salience1b.limits.priorityExperiment).toBe("salience-1b");

    const precisionConf = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"priorityExperiment":"precision-confidence"}`),
      ),
    }).config;
    expect(precisionConf.limits.priorityExperiment).toBe("precision-confidence");

    const precisionBroad = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"priorityExperiment":"precision-broad-scope"}`),
      ),
    }).config;
    expect(precisionBroad.limits.priorityExperiment).toBe("precision-broad-scope");

    const precisionNeutral = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"priorityExperiment":"precision-neutral-scope"}`),
      ),
    }).config;
    expect(precisionNeutral.limits.priorityExperiment).toBe("precision-neutral-scope");

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"priorityExperiment":"bogus"}`)),
      }),
    ).toThrow(/priorityExperiment/);
  });

  test("limits.loop.stageCompression：off/compact（缺省 off；非法值 fail fast）", () => {
    const compact = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"loop":{"stageCompression":"compact"}}`)),
    });
    expect(compact.config.limits.loop.stageCompression).toBe("compact");
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.loop.stageCompression).toBe("off");
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"loop":{"stageCompression":"lean"}}`)),
      }),
    ).toThrow(/stageCompression must be "off" or "compact"/);
  });

  test("limits.retry：路径次数缺省继承 maxAttempts，smoke 缺省 1", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.retry).toEqual(DEFAULT_LIMITS.retry);
    expect(defaults.limits.retry.smokeAttempts).toBe(1);

    const tuned = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"retry":{"maxAttempts":2}}`)),
    }).config;
    // 三个会话路径继承 maxAttempts；smoke 保持不重试的缺省
    expect(tuned.limits.retry.reviewTurnAttempts).toBe(2);
    expect(tuned.limits.retry.oneShotAttempts).toBe(2);
    expect(tuned.limits.retry.smokeAttempts).toBe(1);

    const perPath = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"retry":{"maxAttempts":2,"oneShotAttempts":4,"smokeAttempts":3}}`,
        ),
      ),
    }).config;
    expect(perPath.limits.retry.reviewTurnAttempts).toBe(2);
    expect(perPath.limits.retry.oneShotAttempts).toBe(4);
    expect(perPath.limits.retry.smokeAttempts).toBe(3);
  });

  test("limits.retry 越界 / 类型错 = fail fast，指出键路径", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"retry":{"maxAttempts":0}}`)),
      }),
    ).toThrow(/limits.retry.maxAttempts must be in 1…10/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"retry":{"oneShotAttempts":11}}`)),
      }),
    ).toThrow(/limits.retry.oneShotAttempts must be in 1…10/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"retry":{"baseDelayMs":"500"}}`)),
      }),
    ).toThrow(/limits.retry.baseDelayMs must be an integer/);
  });

  test("limits.confidence.min：缺省 0.5（生产降噪默认，ADR-0157 修订 2026-12-30），0–1 小数可配且进 digest", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.confidence).toEqual({ min: 0.5 });

    const tuned = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"confidence":{"min":0.7}}`)),
    }).config;
    expect(tuned.limits.confidence.min).toBe(0.7);
    expect(tuned.overridden).toContain("limits.confidence.min");
    expect(tuned.digest).not.toBe(defaults.digest);

    // 边界值合法：0 = 不过滤，1 = 只保留满置信
    expect(
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"confidence":{"min":0}}`)),
      }).config.limits.confidence.min,
    ).toBe(0);
    expect(
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"confidence":{"min":1}}`)),
      }).config.limits.confidence.min,
    ).toBe(1);
  });

  test("limits.confidence.min 越界 / 非小数 = fail fast，指出键路径", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"confidence":{"min":1.5}}`)),
      }),
    ).toThrow(/limits.confidence.min must be in 0…1/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"confidence":{"min":-0.1}}`)),
      }),
    ).toThrow(/limits.confidence.min must be in 0…1/);
    // 字符串不隐式转数字
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"confidence":{"min":"0.5"}}`)),
      }),
    ).toThrow(/limits.confidence.min must be a number/);
  });

  test("limits.severity.min：缺省 P3，P0–P3 可配（大小写归一）且进 digest", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.severity).toEqual({ min: "P3" });

    const tuned = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"severity":{"min":"p2"}}`)),
    }).config;
    expect(tuned.limits.severity.min).toBe("P2");
    expect(tuned.overridden).toContain("limits.severity.min");
    expect(tuned.digest).not.toBe(defaults.digest);

    for (const level of ["P0", "P1", "P3"]) {
      expect(
        loadConfig({
          configPath: writeConfig(minimalConfig(`,"limits":{"severity":{"min":"${level}"}}`)),
        }).config.limits.severity.min,
      ).toBe(level);
    }
  });

  test("limits.severity.min 非法值 = fail fast，指出键路径", () => {
    for (const bad of ["P4", "critical", "2"]) {
      expect(() =>
        loadConfig({
          configPath: writeConfig(minimalConfig(`,"limits":{"severity":{"min":${JSON.stringify(bad)}}}`)),
        }),
      ).toThrow(/limits.severity.min must be one of P0, P1, P2, P3/);
    }
  });

  test("limits.testFiles.skip：缺省 true，可关闭且进 digest", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.testFiles).toEqual({ skip: true });

    const tuned = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"testFiles":{"skip":false}}`)),
    }).config;
    expect(tuned.limits.testFiles.skip).toBe(false);
    expect(tuned.overridden).toContain("limits.testFiles.skip");
    expect(tuned.digest).not.toBe(defaults.digest);

    expect(
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"testFiles":{"skip":true}}`)),
      }).config.limits.testFiles.skip,
    ).toBe(true);
  });

  test("limits.testFiles.skip 非法值 = fail fast，指出键路径", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"testFiles":{"skip":"false"}}`)),
      }),
    ).toThrow(/limits\.testFiles\.skip must be true or false/);
  });

  test("limits.mrFilter.excludeGlobs：缺省排除 lock/fixtures/snap，可配置且进 digest", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.mrFilter).toEqual({
      excludeGlobs: ["**/*.lock", "**/fixtures/**", "**/*.snap"],
      includeRegex: [],
      excludeRegex: [],
    });

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"mrFilter":{"excludeGlobs":["**/*.md","docs/**"]}}`),
      ),
    }).config;
    expect(tuned.limits.mrFilter.excludeGlobs).toEqual(["**/*.md", "docs/**"]);
    expect(tuned.overridden).toContain("limits.mrFilter.excludeGlobs");
    expect(tuned.digest).not.toBe(defaults.digest);
  });

  test("limits.mrFilter.excludeGlobs：去重保序、空白归一、非法值 fail fast", () => {
    const deduped = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"mrFilter":{"excludeGlobs":[" *.md ","*.md","docs/**"]}}`),
      ),
    }).config;
    expect(deduped.limits.mrFilter.excludeGlobs).toEqual(["*.md", "docs/**"]);

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"mrFilter":{"excludeGlobs":"*.md"}}`)),
      }),
    ).toThrow(/limits\.mrFilter\.excludeGlobs must be an array of glob patterns/);

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"mrFilter":{"excludeGlobs":[""]}}`)),
      }),
    ).toThrow(/limits\.mrFilter\.excludeGlobs\[0\] must be a non-empty string/);
  });

  test("limits.mrFilter.includeRegex / excludeRegex：缺省空、去重保序、不 trim，非法正则 fail fast", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.mrFilter.includeRegex).toEqual([]);
    expect(defaults.limits.mrFilter.excludeRegex).toEqual([]);

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"mrFilter":{"includeRegex":["^src/","^src/","^pkg/"],"excludeRegex":["\\\\.test\\\\.ts$"]}}`,
        ),
      ),
    }).config;
    expect(tuned.limits.mrFilter.includeRegex).toEqual(["^src/", "^pkg/"]);
    expect(tuned.limits.mrFilter.excludeRegex).toEqual(["\\.test\\.ts$"]);
    expect(tuned.overridden).toContain("limits.mrFilter.includeRegex");
    expect(tuned.overridden).toContain("limits.mrFilter.excludeRegex");

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"mrFilter":{"includeRegex":"^src/"}}`)),
      }),
    ).toThrow(/limits\.mrFilter\.includeRegex must be an array of regular expressions/);

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"mrFilter":{"excludeRegex":["   "]}}`)),
      }),
    ).toThrow(/limits\.mrFilter\.excludeRegex\[0\] must be a non-empty string/);

    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"mrFilter":{"includeRegex":["*.java"]}}`)),
      }),
    ).toThrow(/limits\.mrFilter\.includeRegex\[0\] is not a valid regular expression/);
  });

  test("limits.findingScope：缺省开启、默认 hunk ±10，可配置且进 digest", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.findingScope).toEqual({ enabled: true, contextLines: 10 });

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"findingScope":{"enabled":false,"contextLines":0}}`),
      ),
    }).config;
    expect(tuned.limits.findingScope).toEqual({ enabled: false, contextLines: 0 });
    expect(tuned.overridden).toContain("limits.findingScope.enabled");
    expect(tuned.overridden).toContain("limits.findingScope.contextLines");
    expect(tuned.digest).not.toBe(defaults.digest);

    // 只写一个键时另一个回落缺省
    expect(
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"findingScope":{"contextLines":25}}`)),
      }).config.limits.findingScope,
    ).toEqual({ enabled: true, contextLines: 25 });
  });

  test("limits.findingScope 非法值 = fail fast，指出键路径", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"findingScope":{"enabled":"yes"}}`),
        ),
      }),
    ).toThrow(/limits\.findingScope\.enabled must be true or false/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"findingScope":{"contextLines":-1}}`),
        ),
      }),
    ).toThrow(/limits\.findingScope\.contextLines must be in 0…2000/);
  });

  test("limits.genericReview：缺省抑制 P3 可读性/可维护与校验；旧 severities/categories 兼容告警", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    // 2026-12-29 生产降噪默认（ADR-0140 修订）：抑制 P3 可读性/可维护。
    expect(defaults.limits.genericReview).toEqual({
      suppress: { rules: [{ severities: ["P3"], categories: ["可读性", "可维护"] }] },
    });

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"genericReview":{"suppress":{"rules":[{"severities":["P1","P2"],"categories":["可维护"]},{"severities":["P3"],"categories":["可读性"]}]}}}`,
        ),
      ),
    }).config;
    expect(tuned.limits.genericReview).toEqual({
      suppress: {
        rules: [
          { severities: ["P1", "P2"], categories: ["可维护"] },
          { severities: ["P3"], categories: ["可读性"] },
        ],
      },
    });
    expect(tuned.overridden).toContain("limits.genericReview.suppress");

    // 旧字段仍可读，等价于一条规则；装载期必须告警。
    const legacy = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"genericReview":{"suppress":{"severities":["P3"],"categories":["可维护"]}}}`,
        ),
      ),
    });
    expect(legacy.config.limits.genericReview).toEqual({
      suppress: { rules: [{ severities: ["P3"], categories: ["可维护"] }] },
    });
    expect(
      legacy.warnings.some((warning) => warning.includes("已废弃")) &&
        legacy.warnings.some((warning) => warning.includes("rules")),
    ).toBe(true);

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(
            `,"limits":{"genericReview":{"suppress":{"rules":[{"severities":["P4"],"categories":[]}]}}}`,
          ),
        ),
      }),
    ).toThrow(/limits\.genericReview\.suppress\.rules\[0\]\.severities must contain only P0, P1, P2, P3/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(
            `,"limits":{"genericReview":{"suppress":{"rules":[{"severities":["P3"],"categories":["风格"]}]}}}`,
          ),
        ),
      }),
    ).toThrow(/limits\.genericReview\.suppress\.rules\[0\]\.categories/);
  });

  test("limits.repoScan.historyTips：默认只查 PENDING + 语义裁决开，可配与校验", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(defaults.limits.repoScan.historyTips).toEqual({
      statuses: ["PENDING"],
      semanticVerdict: { enabled: true },
    });

    const tuned = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"repoScan":{"historyTips":{"statuses":["PENDING","ACCEPTED","REJECTED"],"semanticVerdict":{"enabled":false}}}}`,
        ),
      ),
    }).config;
    expect(tuned.limits.repoScan.historyTips).toEqual({
      statuses: ["PENDING", "ACCEPTED", "REJECTED"],
      semanticVerdict: { enabled: false },
    });
    expect(tuned.overridden).toContain("limits.repoScan.historyTips");

    const off = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"repoScan":{"historyTips":{"statuses":[]}}}`),
      ),
    }).config;
    expect(off.limits.repoScan.historyTips.statuses).toEqual([]);

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(
            `,"limits":{"repoScan":{"historyTips":{"statuses":["INVALIDATED"]}}}`,
          ),
        ),
      }),
    ).toThrow(/must contain only PENDING, ACCEPTED, REJECTED/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"repoScan":{"historyTips":{"statuses":["pending"]}}}`),
        ),
      }),
    ).toThrow(/must contain only PENDING, ACCEPTED, REJECTED/);
  });

  test("limits.timeouts 新增 reviewTurnMs / reviewTurnIdleMs / oneShotMs 可配且进 digest", () => {    const { config } = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"timeouts":{"reviewTurnMs":120000,"reviewTurnIdleMs":90000,"oneShotMs":45000}}`),
      ),
    });
    expect(config.limits.timeouts.reviewTurnMs).toBe(120_000);
    expect(config.limits.timeouts.reviewTurnIdleMs).toBe(90_000);
    expect(config.limits.timeouts.oneShotMs).toBe(45_000);
    expect(config.overridden).toContain("limits.timeouts.reviewTurnMs");
    expect(config.overridden).toContain("limits.timeouts.reviewTurnIdleMs");
    expect(config.overridden).toContain("limits.timeouts.oneShotMs");
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"timeouts":{"reviewTurnMs":0}}`)),
      }),
    ).toThrow(/reviewTurnMs must be in 1000…3600000/);
  });

  test("钉死键 = 警告「不会被采用」", () => {
    const { warnings, config } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"micro":{"toolResultBudgetChars":100}}`)),
    });
    expect(warnings[0]).toContain("已钉死");
    expect(config).toBeDefined();
  });

  test("非法 baseUrl 协议 = fail fast", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(`{"version":1,"reviewer":{"baseUrl":"ftp://x"}}`) }),
    ).toThrow(/must start with http/);
  });

  test("JSONC 语法错 = 带行列的人话", () => {
    expect(() => loadConfig({ configPath: writeConfig(`{"version": 1,,}`) })).toThrow(/parse error at line/);
  });

  test("不可读文件 = 人话错误", () => {
    const dir = tempDir();
    expect(() => loadConfig({ configPath: dir })).toThrow(/无法读取配置文件/);
  });

  test("POSIX 权限过宽 = 警告继续（Windows 无此语义）", () => {
    if (process.platform === "win32") {
      return;
    }
    const path = writeConfig(minimalConfig());
    chmodSync(path, 0o644);
    const { warnings } = loadConfig({ configPath: path });
    expect(warnings.some((line) => line.includes("宽于 0600"))).toBe(true);
  });
});

describe("loadConfig：边界", () => {
  test("boundary 的 null = 显式关闭（与「没写」可区分）", () => {
    const path = writeConfig(
      minimalConfig(`,"limits":{"boundary":{"maxFiles":null,"maxDiffLines":50}}`),
    );
    const { config } = loadConfig({ configPath: path });
    expect(config.limits.boundary).toEqual({
      maxFiles: null,
      maxDiffLines: 50,
      maxDiffChars: DEFAULT_LIMITS.boundary.maxDiffChars,
    });
    expect(config.overridden).toContain("limits.boundary.maxFiles");
  });

  test("maxDiffChars：缺省 / null 关闭 / 越界拒绝", () => {
    const defaults = loadConfig({ configPath: writeConfig(minimalConfig("")) });
    expect(defaults.config.limits.boundary.maxDiffChars).toBe(1_000_000);

    const disabled = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"boundary":{"maxDiffChars":null}}`)),
    });
    expect(disabled.config.limits.boundary.maxDiffChars).toBe(null);
    expect(disabled.config.overridden).toContain("limits.boundary.maxDiffChars");

    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"boundary":{"maxDiffChars":999}}`)) }),
    ).toThrow(/maxDiffChars/);
  });

  test("maxOutputTokens=null 保留为自动判档", () => {
    const path = writeConfig(
      `{"version":1,"reviewer":{"apiKey":"k","maxOutputTokens":null}}`,
    );
    const { config } = loadConfig({ configPath: path });
    expect(config.reviewer.maxOutputTokens).toBe(null);
    expect(config.reviewer.maxOutputTokens).not.toBe(DEFAULT_GATEWAY_MAX_TOKENS);
  });

  test("contextWindow：缺省 200000、正整数生效、显式 null 保留、越界 fail fast（ADR-0102）", () => {
    const omitted = loadConfig({
      configPath: writeConfig(`{"version":1,"reviewer":{"apiKey":"k"}}`),
    });
    expect(omitted.config.reviewer.contextWindow).toBe(200_000);
    const enabled = loadConfig({
      configPath: writeConfig(
        `{"version":1,"reviewer":{"apiKey":"k","contextWindow":204800}}`,
      ),
    });
    expect(enabled.config.reviewer.contextWindow).toBe(204_800);
    const explicitNull = loadConfig({
      configPath: writeConfig(
        `{"version":1,"reviewer":{"apiKey":"k","contextWindow":null}}`,
      ),
    });
    expect(explicitNull.config.reviewer.contextWindow).toBe(null);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          `{"version":1,"reviewer":{"apiKey":"k","contextWindow":0}}`,
        ),
      }),
    ).toThrow(/contextWindow/);
  });
});

describe("loadConfig：limits.evidence（F-04 证据接地）", () => {
  test("缺省：mode=off / minMatchChars=30", () => {
    const { config } = loadConfig({ configPath: writeConfig(minimalConfig("")) });
    expect(config.limits.evidence).toEqual({ mode: "warn", minMatchChars: 30 });
  });

  test("mode 与 minMatchChars 可覆盖", () => {
    const { config } = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"evidence":{"mode":"warn","minMatchChars":40}}`),
      ),
    });
    expect(config.limits.evidence).toEqual({ mode: "warn", minMatchChars: 40 });
  });

  test("非法 mode / minMatchChars fail fast", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"evidence":{"mode":"drop-all"}}`)) }),
    ).toThrow(/limits\.evidence\.mode/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"evidence":{"minMatchChars":7}}`)) }),
    ).toThrow(/limits\.evidence\.minMatchChars/);
  });
});

describe("loadConfig：limits.split（大 MR 分片，ADR-0039）", () => {
  test("缺省值：enabled=true / 120000 / 5 文件 / lite 10 文件 / 15 片 / 12 告警 / 8000 / concurrency=4", () => {
    const { config, warnings } = loadConfig({ configPath: writeConfig(minimalConfig("")) });
    expect(config.limits.split).toEqual({
      enabled: true,
      maxShardChars: 120_000,
      maxFilesPerShard: 5,
      maxFilesPerShardLite: 10,
      maxShards: 15,
      maxShardsWarn: 12,
      contextSummaryChars: 8_000,
      concurrency: 4,
      shardEstimateMs: 1_500_000,
    });
    expect(warnings.join("\n")).not.toContain("limits.split");
  });

  test("逐键覆盖生效并记入 overridden", () => {
    const { config } = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"split":{"enabled":false,"maxShardChars":10000,"maxFilesPerShard":3,"maxFilesPerShardLite":8,"maxShards":4,"maxShardsWarn":3,"contextSummaryChars":1000,"concurrency":3,"shardEstimateMs":600000}}`,
        ),
      ),
    });
    expect(config.limits.split).toEqual({
      enabled: false,
      maxShardChars: 10_000,
      maxFilesPerShard: 3,
      maxFilesPerShardLite: 8,
      maxShards: 4,
      maxShardsWarn: 3,
      contextSummaryChars: 1_000,
      concurrency: 3,
      shardEstimateMs: 600_000,
    });
    expect(config.overridden).toContain("limits.split.enabled");
    expect(config.overridden).toContain("limits.split.maxShards");
    expect(config.overridden).toContain("limits.split.concurrency");
  });

  test("enabled 必须是布尔值（不把字符串 \"false\" 当 false）", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"split":{"enabled":"false"}}`)) }),
    ).toThrow(/limits\.split\.enabled must be true or false/);
  });

  test("数值越界 fail fast（maxShardChars < 10000 / maxShards > 64 / maxShardsWarn > maxShards / maxFilesPerShard / shardEstimateMs / contextSummaryChars / concurrency）", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"split":{"maxShardChars":9999}}`)) }),
    ).toThrow(/limits\.split\.maxShardChars/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"split":{"maxShards":65}}`)) }),
    ).toThrow(/limits\.split\.maxShards/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"split":{"maxShards":10,"maxShardsWarn":11}}`)),
      }),
    ).toThrow(/limits\.split\.maxShardsWarn/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"split":{"maxFilesPerShard":0}}`)) }),
    ).toThrow(/limits\.split\.maxFilesPerShard/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"split":{"maxFilesPerShardLite":-1}}`)),
      }),
    ).toThrow(/limits\.split\.maxFilesPerShardLite/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"split":{"shardEstimateMs":999}}`)) }),
    ).toThrow(/limits\.split\.shardEstimateMs/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"split":{"contextSummaryChars":999}}`)),
      }),
    ).toThrow(/limits\.split\.contextSummaryChars/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"split":{"concurrency":9}}`)) }),
    ).toThrow(/limits\.split\.concurrency/);
  });

  test("未知键只警告不改行为", () => {
    const { config, warnings } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"split":{"maxShard":10000}}`)),
    });
    expect(config.limits.split).toEqual(DEFAULT_LIMITS.split);
    expect(warnings.some((line) => line.includes("limits.split.maxShard"))).toBe(true);
  });
});

describe("loadConfig：大 diff / lite / 工具预算配置面", () => {
  test("缺省值：mrSkip / lite / exploration / toolBudget 与方案一致", () => {
    const { config } = loadConfig({ configPath: writeConfig(minimalConfig("")) });
    expect(config.limits.mrSkip).toEqual({ maxFiles: 200, maxChangedLines: 60_000 });
    expect(config.limits.lite).toEqual({
      mode: "auto",
      minFiles: 20,
      minChangedLines: 0,
      maxRounds: 1,
    });
    expect(config.limits.exploration).toEqual({
      planMode: "phase3",
      maxPlanItems: 6,
      litePlanMode: "deterministic",
      fileCoverage: "off",
    });
    expect(config.limits.toolBudget).toEqual(DEFAULT_LIMITS.toolBudget);
    expect(config.limits.timeouts.mrHardMs).toBe(7_200_000);
    expect(config.limits.timeouts.mrWrapUpMs).toBe(600_000);
  });

  test("mrSkip 可关闭单个维度；lite / exploration / toolBudget 可覆盖", () => {
    const { config, warnings } = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{` +
            `"mrSkip":{"maxFiles":null,"maxChangedLines":1000},` +
            `"lite":{"mode":"on","minFiles":5,"minChangedLines":100,"maxRounds":1},` +
            `"exploration":{"planMode":"off","maxPlanItems":3,"litePlanMode":"oneshot","fileCoverage":"enforce"},` +
            `"toolBudget":{"perFileFloor":1,"perFileCap":4,"perFileCapFull":8,"phase6ReserveRatio":0.1,"externalFileCap":1,"maxHopDepth":2,"mode":"shadow","modeFull":"enforce","modeRepo":"off","attemptMultiplier":3,"lite":{"base":1,"perFile":2,"minCalls":3,"maxCalls":9},"repo":{"base":2,"perFile":3,"minCalls":4,"maxCalls":10},"fullShard":{"base":3,"perFile":4,"minCalls":5,"maxCalls":11},"singlePass":{"maxCalls":88},"disabledTools":["review.get_diff"]}}`,
        ),
      ),
    });
    expect(config.limits.mrSkip).toEqual({ maxFiles: null, maxChangedLines: 1_000 });
    expect(config.limits.lite).toEqual({
      mode: "on",
      minFiles: 5,
      minChangedLines: 100,
      maxRounds: 1,
    });
    expect(config.limits.exploration).toEqual({
      planMode: "off",
      maxPlanItems: 3,
      litePlanMode: "oneshot",
      fileCoverage: "enforce",
    });
    expect(config.limits.toolBudget).toMatchObject({
      perFileFloor: 1,
      perFileCap: 4,
      perFileCapFull: 8,
      phase6ReserveRatio: 0.1,
      externalFileCap: 1,
      maxHopDepth: 2,
      mode: "shadow",
      modeFull: "enforce",
      modeRepo: "off",
      attemptMultiplier: 3,
      lite: { base: 1, perFile: 2, minCalls: 3, maxCalls: 9 },
      repo: { base: 2, perFile: 3, minCalls: 4, maxCalls: 10 },
      fullShard: { base: 3, perFile: 4, minCalls: 5, maxCalls: 11 },
      singlePass: { maxCalls: 88 },
      disabledTools: ["review.get_diff"],
    });
    expect(warnings.filter((line) => line.includes("limits."))).toEqual([]);
  });

  test("非法枚举 / 越界 / 跨字段 fail fast", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"lite":{"mode":"sometimes"}}`)) }),
    ).toThrow(/limits\.lite\.mode/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"limits":{"lite":{"maxRounds":2}}`)) }),
    ).toThrow(/limits\.lite\.maxRounds/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"exploration":{"planMode":"always"}}`)),
      }),
    ).toThrow(/limits\.exploration\.planMode/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"exploration":{"litePlanMode":"auto"}}`)),
      }),
    ).toThrow(/limits\.exploration\.litePlanMode/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"exploration":{"fileCoverage":"shadow"}}`)),
      }),
    ).toThrow(/limits\.exploration\.fileCoverage/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"toolBudget":{"maxHopDepth":3}}`)),
      }),
    ).toThrow(/limits\.toolBudget\.maxHopDepth/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"toolBudget":{"mode":"block"}}`)),
      }),
    ).toThrow(/limits\.toolBudget\.mode/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(minimalConfig(`,"limits":{"toolBudget":{"phase6ReserveRatio":0.6}}`)),
      }),
    ).toThrow(/limits\.toolBudget\.phase6ReserveRatio/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"toolBudget":{"lite":{"minCalls":10,"maxCalls":9}}}`),
        ),
      }),
    ).toThrow(/limits\.toolBudget\.lite\.minCalls/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"toolBudget":{"disabledTools":["review.delete_file"]}}`),
        ),
      }),
    ).toThrow(/limits\.toolBudget\.disabledTools/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"timeouts":{"mrHardMs":2000000,"mrWrapUpMs":600000},"split":{"shardEstimateMs":1500000}}`),
        ),
      }),
    ).toThrow(/mrHardMs/);
  });
});

describe("loadConfig：codeintel.languages（语言开关，ADR-0040）", () => {
  test("缺省 auto = 跟随已实现语言；不进 overridden", () => {
    const { config, warnings } = loadConfig({ configPath: writeConfig(minimalConfig("")) });
    expect(config.codeintel).toEqual(DEFAULT_CODEINTEL);
    expect(config.codeintel.languages).toBe("auto");
    expect(config.overridden).not.toContain("codeintel.languages");
    expect(warnings.join("\n")).not.toContain("codeintel");
    expect(configSnapshot(config).values["codeintel.languages"]).toBe("auto");
  });

  test("数组 = 只启用列出语言；大小写/空白归一 + 去重保序", () => {
    const { config, warnings } = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"codeintel":{"languages":[" Java ","java","JAVA"]}`),
      ),
    });
    expect(config.codeintel.languages).toEqual(["java"]);
    expect(config.overridden).toContain("codeintel.languages");
    expect(warnings.join("\n")).not.toContain("未实现");
  });

  test("未实现语言：装载期告警并丢弃（不静默）", () => {
    const { config, warnings } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"codeintel":{"languages":["kotlin","java"]}`)),
    });
    expect(config.codeintel.languages).toEqual(["java"]);
    expect(warnings.some((line) => line.includes('"kotlin"') && line.includes("未实现"))).toBe(true);
    expect(warnings.some((line) => line.includes("已实现：java"))).toBe(true);
  });

  test("空数组 = 显式关闭（保留为空，不退化成 auto）", () => {
    const { config } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"codeintel":{"languages":[]}`)),
    });
    expect(config.codeintel.languages).toEqual([]);
  });

  test("非法取值 fail fast：非 auto 字符串 / 非字符串条目", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"codeintel":{"languages":"all"}`)) }),
    ).toThrow(/codeintel\.languages must be "auto" or an array/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"codeintel":{"languages":[""]}`)) }),
    ).toThrow(/codeintel\.languages entries must be non-empty strings/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"codeintel":{"languages":[1]}`)) }),
    ).toThrow(/codeintel\.languages entries must be non-empty strings/);
  });

  test("未知键只警告不改行为", () => {
    const { config, warnings } = loadConfig({
      configPath: writeConfig(minimalConfig(`,"codeintel":{"langs":["java"]}`)),
    });
    expect(config.codeintel.languages).toBe("auto");
    expect(warnings.some((line) => line.includes("unknown key codeintel.langs"))).toBe(true);
  });
});

describe("loadConfig：codeintel.excludeGlobs（扫描排除，ADR-0041）", () => {
  test("缺省 = 内置非源码目录清单；不进 overridden，但进快照", () => {
    const { config, warnings } = loadConfig({ configPath: writeConfig(minimalConfig("")) });
    expect(config.codeintel.excludeGlobs).toEqual(DEFAULT_CODEINTEL.excludeGlobs);
    expect(config.overridden).not.toContain("codeintel.excludeGlobs");
    expect(warnings.join("\n")).not.toContain("excludeGlobs");
    expect(configSnapshot(config).values["codeintel.excludeGlobs"]).toEqual(
      DEFAULT_CODEINTEL.excludeGlobs,
    );
  });

  test("自定义数组：trim + 去重保序；空数组 = 不排除任何东西", () => {
    const custom = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"codeintel":{"excludeGlobs":[" **/dist/** ","**/dist/**","**/vendor/**"]}`),
      ),
    });
    expect(custom.config.codeintel.excludeGlobs).toEqual(["**/dist/**", "**/vendor/**"]);
    expect(custom.config.overridden).toContain("codeintel.excludeGlobs");

    const none = loadConfig({
      configPath: writeConfig(minimalConfig(`,"codeintel":{"excludeGlobs":[]}`)),
    });
    expect(none.config.codeintel.excludeGlobs).toEqual([]);
  });

  test("非法取值 fail fast：非数组 / 空字符串条目", () => {
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"codeintel":{"excludeGlobs":"dist"}`)) }),
    ).toThrow(/codeintel\.excludeGlobs must be an array of glob patterns/);
    expect(() =>
      loadConfig({ configPath: writeConfig(minimalConfig(`,"codeintel":{"excludeGlobs":[""]}`)) }),
    ).toThrow(/codeintel\.excludeGlobs\[0\] must be a non-empty string/);
  });
});

describe("writeConfigFile", () => {
  test("写盘：目录自动创建 + 拒绝覆盖 + --force", () => {
    const path = join(tempDir(), "nested", "PiAgent.jsonc");
    writeConfigFile({ path });
    const text = readFileSync(path, "utf8");
    expect(text).toContain('"version": 1');
    expect(text).toContain("reviewer");
    expect(() => writeConfigFile({ path })).toThrow(/已存在/);
    writeConfigFile({ path, force: true, content: '{"version":1}' });
    expect(readFileSync(path, "utf8")).toBe('{"version":1}');
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o077).toBe(0);
      // 目录同样不放行：装着秘密的目录对同机其他用户也要不可见（0700）
      expect(statSync(dirname(path)).mode & 0o077).toBe(0);
    }
  });

  test("--force 覆盖既有 0644 文件后权限回到 0600（writeFileSync 的 mode 只在创建时生效）", () => {
    if (process.platform === "win32") {
      return;
    }
    const path = join(tempDir(), "PiAgent.jsonc");
    writeFileSync(path, "{}", { encoding: "utf8" });
    chmodSync(path, 0o644);
    expect(statSync(path).mode & 0o077).not.toBe(0);

    writeConfigFile({ path, force: true, content: '{"version":1}' });

    expect(statSync(path).mode & 0o077).toBe(0);
  });

  test("模板本身可被解析（写出来就能读回去）", () => {
    const path = join(tempDir(), "PiAgent.jsonc");
    writeConfigFile({ path });
    const { config } = loadConfig({ configPath: path });
    expect(config.version).toBe(CONFIG_VERSION);
    expect(config.limits).toEqual(DEFAULT_LIMITS);
  });
});

describe("常量对齐", () => {
  test("缺省模板与运行期缺省同源（防漂移）", () => {
    const dir = tempDir();
    const path = join(dir, "PiAgent.jsonc");
    writeConfigFile({ path });
    const { config } = loadConfig({ configPath: path });
    expect(config.limits.timeouts.skillPassMs).toBe(3_000_000);
    expect(config.limits.archive.maxTotalUncompressed).toBe(400 * 1024 * 1024);
    mkdirSync(join(dir, "unused"), { recursive: true });
  });

  test("仓库内 PiAgent.example.jsonc 与缺省模板逐字节同源", () => {
    const examplePath = fileURLToPath(
      new URL("../../../../PiAgent.example.jsonc", import.meta.url),
    );
    // Windows + core.autocrlf=true 会把工作区检出成 CRLF；仓库内容仍是 LF。
    // 比较前归一检出 EOL，不把平台检出差异当成模板内容差异。
    const normalizeEol = (text: string): string => text.replace(/\r\n/g, "\n");
    expect(normalizeEol(readFileSync(examplePath, "utf8"))).toBe(
      normalizeEol(DEFAULT_CONFIG_TEMPLATE),
    );
  });

  test("模板不再生成废弃键 / 假开关 / repo 旧预算键", () => {
    const { config, warnings } = loadConfig({
      configPath: writeConfig(DEFAULT_CONFIG_TEMPLATE),
    });
    expect(warnings).toEqual([]);
    for (const key of [
      "reviewer.modelFallback",
      "limits.lite.maxRounds",
      "limits.repoScan.maxToolCallsPerFile",
      "limits.repoScan.maxToolCallsPerGroup",
    ]) {
      expect(config.overridden).not.toContain(key);
    }
    for (const key of ["modelFallback", "maxToolCallsPerFile", "maxToolCallsPerGroup"]) {
      expect(DEFAULT_CONFIG_TEMPLATE).not.toContain(`"${key}"`);
    }
  });

  test("模板不含 $schema（ADR-0026：没有发布过的 schema，写一个 example.invalid 只是噪声；读取侧仍容忍旧文件的 $schema）", () => {
    expect(DEFAULT_CONFIG_TEMPLATE).not.toContain("$schema");
    // 旧配置文件带着 $schema 也能读：不报错、也不冒未知键警告
    const path = writeConfig(
      `{\n  "$schema": "https://example.invalid/piagent.schema.json",\n  "version": 1,\n  "reviewer": { "apiKey": "sk-x" }\n}`,
    );
    const { warnings } = loadConfig({ configPath: path });
    expect(warnings.join("\n")).not.toContain("$schema");
  });
});

describe("loadConfig：limits.archive 单位（O-01）", () => {
  function loadArchive(archive: string) {
    return loadConfig({
      configPath: writeConfig(minimalConfig(`, "limits": { "archive": ${archive} }`)),
    }).config;
  }

  test("缺省 200 MiB / 400 MiB（内部字节）", () => {
    const config = loadArchive("{}");
    expect(config.limits.archive.maxArchiveBytes).toBe(200 * 1024 * 1024);
    expect(config.limits.archive.maxTotalUncompressed).toBe(400 * 1024 * 1024);
    expect(config.limits.archive.maxEntries).toBe(2000);
  });

  test("配置整数按 MiB 解释", () => {
    const config = loadArchive(
      '{ "maxArchiveBytes": 256, "maxTotalUncompressed": 512 }',
    );
    expect(config.limits.archive.maxArchiveBytes).toBe(256 * 1024 * 1024);
    expect(config.limits.archive.maxTotalUncompressed).toBe(512 * 1024 * 1024);
  });

  test("旧字节写法越界 fail fast，错误带单位与迁移口径", () => {
    const archiveError = (): unknown => {
      try {
        loadArchive('{ "maxArchiveBytes": 8388608 }');
      } catch (error) {
        return error;
      }
      return undefined;
    };
    const error = archiveError();
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toMatch(/MiB/);
    expect((error as Error).message).toMatch(/1048576/);
    expect(() => loadArchive('{ "maxTotalUncompressed": 67108864 }')).toThrow(/MiB/);
  });

  test("非整数 / 越界拒绝", () => {
    expect(() => loadArchive('{ "maxArchiveBytes": 1.5 }')).toThrow(/integer number of MiB/);
    expect(() => loadArchive('{ "maxArchiveBytes": 0 }')).toThrow(/1…4096 MiB/);
    expect(() => loadArchive('{ "maxArchiveBytes": 4097 }')).toThrow(/1…4096 MiB/);
    expect(() => loadArchive('{ "maxTotalUncompressed": 65537 }')).toThrow(/1…65536 MiB/);
  });
});

describe("base URL 判档（ADR-0026 单源）", () => {
  test("官方缺省的等价写法都算官方：大小写、尾斜杠、空白", () => {
    for (const value of [
      undefined,
      null,
      "",
      OFFICIAL_REVIEWER_BASE_URL,
      `${OFFICIAL_REVIEWER_BASE_URL}/`,
      "  https://api.deepseek.com  ",
      "HTTPS://API.DEEPSEEK.COM",
    ]) {
      expect(isOfficialReviewerBaseUrl(value)).toBe(true);
    }
  });

  test("网关档：不同 host / 不同路径都不是官方（/v1 不是同一端点）", () => {
    for (const value of [
      "https://gw.example.com/v1",
      "https://api.deepseek.com/v1",
      "http://api.deepseek.com",
    ]) {
      expect(isOfficialReviewerBaseUrl(value)).toBe(false);
    }
  });
});

describe("configSnapshot 家目录归一化（ADR-0027）", () => {
  test("不给 home：路径原样（config show 看到的永远是真实路径）", () => {
    const home = tempDir();
    const path = join(home, ".PiAgent", "PiAgent.jsonc");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `{"version":1,"reviewer":{"apiKey":"sk-x"}}`, "utf8");
    const { config } = loadConfig({ configPath: path });
    expect(configSnapshot(config).path).toBe(path);
  });

  test("给 home：path 折叠成 ~/...（POSIX 分隔符）", () => {
    const home = tempDir();
    const path = join(home, ".PiAgent", "PiAgent.jsonc");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `{"version":1,"reviewer":{"apiKey":"sk-x"}}`, "utf8");
    const { config } = loadConfig({ configPath: path });
    const snapshot = configSnapshot(config, { home });
    expect(snapshot.path).toBe("~/.PiAgent/PiAgent.jsonc");
    // 秘密面纪律不变
    expect(snapshot.secret).toEqual({ "reviewer.apiKey": "set" });
    expect(JSON.stringify(snapshot)).not.toContain("sk-x");
  });
});

describe("mcp 配置块（ADR-0037）", () => {
  function withMcp(mcp: string): string {
    return `{
      "version": 1,
      "reviewer": { "apiKey": "sk-sentinel", "baseUrl": "https://gw.example.com/v1" },
      "mcp": ${mcp}
    }`;
  }

  const VALID = `{
    "servers": {
      "ops": {
        "transport": "http",
        "url": "https://mcp.example.com/mcp",
        "headers": { "Authorization": "Bearer top-secret-token" },
        "timeoutMs": 1234
      }
    },
    "report": { "server": "ops", "tool": "report_events" }
  }`;

  test("未配置 mcp → null，扁平值里不出现 mcp.*", () => {
    const { config } = loadConfig({ configPath: writeConfig(minimalConfig()) });
    expect(config.mcp).toBeNull();
    const snapshot = configSnapshot(config);
    expect(Object.keys(snapshot.values).some((key) => key.startsWith("mcp."))).toBe(false);
    expect(snapshot.secret).toEqual({ "reviewer.apiKey": "set" });
  });

  test("有效配置：缺省值补齐，headers 只进 secret，值里不含秘密", () => {
    const { config } = loadConfig({ configPath: writeConfig(withMcp(VALID)) });
    expect(config.mcp).not.toBeNull();
    expect(config.mcp?.report).toEqual({
      server: "ops",
      tool: "report_events",
      task: true,
      legacySkillNameOnly: true,
      include: ["run.start", "run.end", "phase", "request.end"],
      batch: { maxEvents: 50, maxDelayMs: 2_000 },
      queue: { maxEvents: 1_000 },
      flushTimeoutMs: 5_000,
      findings: "summary",
    });
    expect(config.mcp?.servers.ops).toMatchObject({
      transport: "http",
      handshake: "auto",
      url: "https://mcp.example.com/mcp",
      timeoutMs: 1_234,
    });

    const snapshot = configSnapshot(config);
    expect(snapshot.secret["mcp.servers.ops.headers"]).toBe("set");
    expect(snapshot.values["mcp.report.tool"]).toBe("report_events");
    expect(snapshot.values["mcp.report.task"]).toBe(true);
    expect(snapshot.values["mcp.report.legacySkillNameOnly"]).toBe(true);
    expect(snapshot.values["mcp.servers.ops.handshake"]).toBe("auto");
    expect(snapshot.values["mcp.servers.ops.url"]).toBe("https://mcp.example.com/mcp");
    // 秘密面纪律：值、长度、header 名都不出现在快照里
    expect(JSON.stringify(snapshot)).not.toContain("top-secret-token");
    expect(snapshot.overridden).toContain("mcp.report.tool");
    expect(snapshot.overridden).toContain("mcp.servers.ops.headers");
  });

  test("mcp.report.task（ADR-0045）：显式 false 关业务 tool；非布尔 fail fast", () => {
    const off = loadConfig({
      configPath: writeConfig(
        withMcp(`{
          "servers": { "ops": { "url": "https://x.example.com/mcp" } },
          "report": { "server": "ops", "tool": "report_events", "task": false }
        }`),
      ),
    });
    expect(off.config.mcp?.report.task).toBe(false);

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops", "tool": "report_events", "task": "false" }
          }`),
        ),
      }),
    ).toThrowError(/mcp\.report\.task must be true or false/);
  });

  test("mcp.report.legacySkillNameOnly（ADR-0151）：缺省 true；显式 false 恢复双字段；非布尔 fail fast", () => {
    const defaults = loadConfig({ configPath: writeConfig(withMcp(VALID)) });
    expect(defaults.config.mcp?.report.legacySkillNameOnly).toBe(true);

    const split = loadConfig({
      configPath: writeConfig(
        withMcp(`{
          "servers": { "ops": { "url": "https://x.example.com/mcp" } },
          "report": { "server": "ops", "legacySkillNameOnly": false }
        }`),
      ),
    });
    expect(split.config.mcp?.report.legacySkillNameOnly).toBe(false);

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops", "legacySkillNameOnly": "false" }
          }`),
        ),
      }),
    ).toThrowError(/mcp\.report\.legacySkillNameOnly must be true or false/);
  });

  test("mcp.report.tool 可选（ADR-0045 后默认形态）：缺席 = 事件通道关闭；空串仍是错误", () => {
    const minimal = loadConfig({
      configPath: writeConfig(
        withMcp(`{
          "servers": { "ops": { "url": "https://x.example.com/mcp" } },
          "report": { "server": "ops" }
        }`),
      ),
    });
    expect(minimal.config.mcp?.report.server).toBe("ops");
    expect(minimal.config.mcp?.report.task).toBe(true);
    expect("tool" in (minimal.config.mcp?.report ?? {})).toBe(false);
    // config show：缺席键不出现（不是 null 占位）
    const snapshot = configSnapshot(minimal.config);
    expect("mcp.report.tool" in snapshot.values).toBe(false);

    // 给了就必须非空（空串 = 用法错误，不是「关」）
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops", "tool": "  " }
          }`),
        ),
      }),
    ).toThrowError(/mcp\.report\.tool is required/);
  });

  test("reviewer.stripModelPrefix：缺省 true；显式 false；非布尔 fail fast", () => {
    expect(loadConfig({ configPath: writeConfig(minimalConfig()) }).config.reviewer.stripModelPrefix).toBe(true);
    const off = loadConfig({
      configPath: writeConfig(
        `{"version":1,"reviewer":{"apiKey":"sk-x","stripModelPrefix":false}}`,
      ),
    });
    expect(off.config.reviewer.stripModelPrefix).toBe(false);
    expect(configSnapshot(off.config).values["reviewer.stripModelPrefix"]).toBe(false);
    expect(() =>
      loadConfig({
        configPath: writeConfig(`{"version":1,"reviewer":{"apiKey":"sk-x","stripModelPrefix":"true"}}`),
      }),
    ).toThrowError(/reviewer\.stripModelPrefix must be true or false/);
  });

  test("reviewer.modelFallback（ADR-0093 阶段 1）：键仍被识别但恒 off，装载期只告警", () => {
    expect(
      loadConfig({ configPath: writeConfig(minimalConfig()) }).config.reviewer.modelFallback,
    ).toBe("off");
    for (const value of ["on-model-not-found", "true", "", "garbage"]) {
      const loaded = loadConfig({
        configPath: writeConfig(
          `{"version":1,"reviewer":{"apiKey":"sk-x","modelFallback":${JSON.stringify(value)}}}`,
        ),
      });
      expect(loaded.config.reviewer.modelFallback).toBe("off");
      expect(configSnapshot(loaded.config).values["reviewer.modelFallback"]).toBe("off");
      expect(
        loaded.warnings.some((warning) => warning.includes("reviewer.modelFallback 已废弃")),
      ).toBe(true);
    }
  });

  test("mcp.servers.*.transport：http（缺省）/ http-sse（老式 HTTP+SSE）；其它值 fail fast", () => {
    const legacy = loadConfig({
      configPath: writeConfig(
        withMcp(`{
          "servers": { "ops": { "transport": "http-sse", "url": "https://x.example.com/sse" } },
          "report": { "server": "ops" }
        }`),
      ),
    });
    expect(legacy.config.mcp?.servers.ops?.transport).toBe("http-sse");

    const modern = loadConfig({
      configPath: writeConfig(
        withMcp(`{
          "servers": { "ops": { "url": "https://x.example.com/mcp" } },
          "report": { "server": "ops" }
        }`),
      ),
    });
    expect(modern.config.mcp?.servers.ops?.transport).toBe("http");

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "transport": "stdio", "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops" }
          }`),
        ),
      }),
    ).toThrowError(/transport must be "http" .* or "http-sse"/);
  });

  test("mcp.servers.*.handshake：auto（缺省）/ required / off；其它值 fail fast", () => {
    const legacyDefault = loadConfig({
      configPath: writeConfig(
        withMcp(`{
          "servers": { "ops": { "url": "https://x.example.com/mcp" } },
          "report": { "server": "ops" }
        }`),
      ),
    });
    expect(legacyDefault.config.mcp?.servers.ops?.handshake).toBe("auto");

    for (const handshake of ["auto", "required", "off"] as const) {
      const loaded = loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "handshake": "${handshake}", "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops" }
          }`),
        ),
      });
      expect(loaded.config.mcp?.servers.ops?.handshake).toBe(handshake);
    }

    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "handshake": "sometimes", "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops" }
          }`),
        ),
      }),
    ).toThrowError(/handshake must be "auto"/);
  });

  test("modelIdForGateway：剥掉最后一个 / 前的所有；无斜杠/剥完为空原样返回", () => {
    // 开启：最后一个斜杠后的部分
    expect(modelIdForGateway("pan/deeseek", true)).toBe("deeseek");
    expect(modelIdForGateway("vendor/group/model-x", true)).toBe("model-x");
    expect(modelIdForGateway("/leading", true)).toBe("leading");
    // 剥完为空：原样（发空 model 是更坏的失败形态）
    expect(modelIdForGateway("pan/", true)).toBe("pan/");
    expect(modelIdForGateway("/", true)).toBe("/");
    // 关闭：逐字节原样（现行契约）
    expect(modelIdForGateway("pan/deeseek", false)).toBe("pan/deeseek");
    expect(modelIdForGateway("plain-id", true)).toBe("plain-id");
  });

  test("只有 servers 没有 report → null（配置了但不上报）", () => {
    const { config } = loadConfig({
      configPath: writeConfig(withMcp(`{ "servers": { "ops": { "url": "https://x.example.com/mcp" } } }`)),
    });
    expect(config.mcp).toBeNull();
  });

  test("report.server 指向不存在的服务端 → ConfigError", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "url": "https://x.example.com/mcp" } },
            "report": { "server": "nope", "tool": "report_events" }
          }`),
        ),
      }),
    ).toThrow(/mcp\.report\.server must name a configured server/);
  });

  test("include 里的未知类型 → ConfigError（fail fast，不静默忽略）", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops", "tool": "report_events", "include": ["run.starts"] }
          }`),
        ),
      }),
    ).toThrow(/mcp\.report\.include\[0\]/);
  });

  test("transport 只允许 http（stdio 不在 v1 范围内）", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "transport": "stdio", "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops", "tool": "report_events" }
          }`),
        ),
      }),
    ).toThrow(/transport must be "http"/);
  });

  test("findings 不支持 full（正文永不出进程）", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          withMcp(`{
            "servers": { "ops": { "url": "https://x.example.com/mcp" } },
            "report": { "server": "ops", "tool": "report_events", "findings": "full" }
          }`),
        ),
      }),
    ).toThrow(/findings must be "none" or "summary"/);
  });

  test("内置模板里 mcp 整块是注释：解析结果仍是 null", () => {
    const { config } = loadConfig({ configPath: writeConfig(DEFAULT_CONFIG_TEMPLATE) });
    expect(config.mcp).toBeNull();
  });
});

describe("loadConfig：limits.coverage.repair（F-01b）", () => {
  test("缺省开启（保守组合），上限为保守值", () => {
    const config = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(config.limits.coverage.repair).toEqual({
      enabled: true,
      maxRequests: null,
      maxChars: 36_000,
      maxHunksPerRequest: 12,
      verifyWithTools: false,
    });
    expect(DEFAULT_LIMITS.coverage.repair.enabled).toBe(true);
  });

  test("可显式关闭并覆盖上限", () => {
    const config = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"coverage":{"repair":{"enabled":false,"maxRequests":2,"maxChars":5000,"maxHunksPerRequest":3}}}`,
        ),
      ),
    }).config;
    expect(config.limits.coverage.repair).toEqual({
      enabled: false,
      maxRequests: 2,
      maxChars: 5_000,
      maxHunksPerRequest: 3,
      verifyWithTools: false,
    });
    expect(config.overridden).toContain("limits.coverage.repair");
  });

  test("thinkingOff 值必须是对象：fail fast", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"coverage":{"repair":{"thinkingOff":{"glm":true}}}}`),
        ),
      }),
    ).toThrow(/limits\.coverage\.repair\.thinkingOff/);
  });

  test("越界 fail fast", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"coverage":{"repair":{"maxRequests":65}}}`),
        ),
      }),
    ).toThrow(/limits\.coverage\.repair\.maxRequests/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"coverage":{"repair":{"maxHunksPerRequest":0}}}`),
        ),
      }),
    ).toThrow(/limits\.coverage\.repair\.maxHunksPerRequest/);
  });
});

describe("loadConfig：limits.coverage.candidateCompleteness（RQ-27）", () => {
  test("缺省关闭并带独立有界预算", () => {
    const config = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(config.limits.coverage.candidateCompleteness).toEqual({
      enabled: false,
      maxRequests: 4,
      maxChars: 24_000,
      maxExistingCandidates: 8,
      maxExistingCandidateChars: 6_000,
      maxIssuesPerHunk: 3,
    });
  });

  test("可显式开启并覆盖独立预算", () => {
    const config = loadConfig({
      configPath: writeConfig(minimalConfig(
        `,"limits":{"coverage":{"candidateCompleteness":{"enabled":true,"maxRequests":2,"maxChars":12000,"maxExistingCandidates":4,"maxExistingCandidateChars":3000,"maxIssuesPerHunk":2}}}`,
      )),
    }).config;
    expect(config.limits.coverage.candidateCompleteness).toEqual({
      enabled: true,
      maxRequests: 2,
      maxChars: 12_000,
      maxExistingCandidates: 4,
      maxExistingCandidateChars: 3_000,
      maxIssuesPerHunk: 2,
    });
    expect(config.overridden).toContain("limits.coverage.candidateCompleteness");
  });

  test("config init 模板显式保留默认关闭的实验块", () => {
    expect(DEFAULT_CONFIG_TEMPLATE).toContain('"candidateCompleteness"');
    const config = loadConfig({ configPath: writeConfig(DEFAULT_CONFIG_TEMPLATE) }).config;
    expect(config.limits.coverage.candidateCompleteness.enabled).toBe(false);
  });

  test("非法预算 fail fast", () => {
    expect(() => loadConfig({
      configPath: writeConfig(minimalConfig(
        `,"limits":{"coverage":{"candidateCompleteness":{"maxIssuesPerHunk":0}}}`,
      )),
    })).toThrow(/limits\.coverage\.candidateCompleteness\.maxIssuesPerHunk/);
  });
});


describe("loadConfig：limits.thinking（ADR-0131）", () => {
  test("缺省：agent 流式会话开思考（锁档），五类一次性调用全部关思考，off 映射与旧缺省同源", () => {
    const config = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
    expect(config.limits.thinking.categories).toEqual({
      agent: "on",
      "coverage-repair": "off",
      "candidate-repair": "off",
      "reply-repair": "off",
      summary: "off",
      "history-verdict": "off",
    });
    expect(config.limits.thinking.off).toEqual({
      deepseek: { thinking: { type: "disabled" } },
      qwen: { chat_template_kwargs: { enable_thinking: false } },
      glm: { thinking: { type: "disabled" } },
    });
    expect(config.limits.thinking.effort).toEqual({ "qwen3.8-27b": "omit" });
  });

  test("类别与 off 映射可覆盖；off 整体替换缺省映射", () => {
    const config = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"thinking":{"categories":{"summary":"on","candidate-repair":"off"},"off":{"my-model":{"enable_thinking":false},"glm":{"thinking":{"type":"disabled"}}}}}`,
        ),
      ),
    }).config;
    expect(config.limits.thinking.categories).toMatchObject({
      summary: "on",
      "candidate-repair": "off",
      "coverage-repair": "off",
    });
    expect(config.limits.thinking.off).toEqual({
      "my-model": { enable_thinking: false },
      glm: { thinking: { type: "disabled" } },
    });
    expect(config.overridden).toContain("limits.thinking.categories");
    expect(config.overridden).toContain("limits.thinking.off");
  });

  test("旧键 limits.coverage.repair.thinkingOff 作为回退并给迁移警告", () => {
    const loaded = loadConfig({
      configPath: writeConfig(
        minimalConfig(
          `,"limits":{"coverage":{"repair":{"thinkingOff":{"my-model":{"enable_thinking":false}}}}}`,
        ),
      ),
    });
    expect(loaded.config.limits.thinking.off).toEqual({
      "my-model": { enable_thinking: false },
    });
    expect(loaded.warnings.join("\n")).toContain("thinkingOff 已废弃");
  });

  test("非法类别 / 非对象 off：fail fast", () => {
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"thinking":{"categories":{"summary":"maybe"}}}`),
        ),
      }),
    ).toThrow(/limits\.thinking\.categories\.summary/);
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"thinking":{"off":{"glm":true}}}`),
        ),
      }),
    ).toThrow(/limits\.thinking\.off\.glm/);
  });

  test("effort 映射：按模型前缀解析，非法档位 fail fast", () => {
    const loaded = loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"thinking":{"effort":{"qwen":"omit","deepseek":"high"}}}`),
      ),
    });
    expect(loaded.config.limits.thinking.effort).toEqual({
      qwen: "omit",
      deepseek: "high",
    });
    expect(loaded.config.overridden).toContain("limits.thinking.effort");
    expect(() =>
      loadConfig({
        configPath: writeConfig(
          minimalConfig(`,"limits":{"thinking":{"effort":{"qwen":"turbo"}}}`),
        ),
      }),
    ).toThrow(/limits\.thinking\.effort\.qwen/);
  });
});

test("limits.sessionAffinity：PR 默认关 / REPO 默认开，可分维配置且进 digest（ST-01）", () => {
  const defaults = loadConfig({ configPath: writeConfig(minimalConfig()) }).config;
  expect(defaults.limits.sessionAffinity).toEqual({ mr: false, repo: true });

  const tuned = loadConfig({
    configPath: writeConfig(
      minimalConfig(`,"limits":{"sessionAffinity":{"mr":true,"repo":false}}`),
    ),
  }).config;
  expect(tuned.limits.sessionAffinity).toEqual({ mr: true, repo: false });
  expect(tuned.overridden).toContain("limits.sessionAffinity.mr");
  expect(tuned.overridden).toContain("limits.sessionAffinity.repo");
  expect(tuned.digest).not.toBe(defaults.digest);

  // 只写一个键时另一个回落缺省
  expect(
    loadConfig({
      configPath: writeConfig(minimalConfig(`,"limits":{"sessionAffinity":{"mr":true}}`)),
    }).config.limits.sessionAffinity,
  ).toEqual({ mr: true, repo: true });
});

test("limits.sessionAffinity 非法值 = fail fast，指出键路径", () => {
  expect(() =>
    loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"sessionAffinity":{"mr":"yes"}}`),
      ),
    }),
  ).toThrow(/limits\.sessionAffinity\.mr must be true or false/);
  expect(() =>
    loadConfig({
      configPath: writeConfig(
        minimalConfig(`,"limits":{"sessionAffinity":{"repo":1}}`),
      ),
    }),
  ).toThrow(/limits\.sessionAffinity\.repo must be true or false/);
});
