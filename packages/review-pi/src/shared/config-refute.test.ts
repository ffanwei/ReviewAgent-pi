import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  DEFAULT_LIMITS,
  findingSelectionAppliesTo,
  phase6RefuteAppliesTo,
} from "./config-limits.js";
import { ConfigError, loadConfig } from "./config.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function load(limits: string) {
  const dir = mkdtempSync(join(tmpdir(), "piagent-refute-config-"));
  temps.push(dir);
  const path = join(dir, "PiAgent.jsonc");
  writeFileSync(
    path,
    `{"version":1,"reviewer":{"apiKey":"sk-test","baseUrl":"https://gw.example.com/v1/"},"limits":${limits}}`,
    "utf8",
  );
  return loadConfig({ configPath: path }).config;
}

test("ADR-0157 配置缺省为 Phase 6 + 选择层 enforce（仅 precision 档），且不按原因码设 salience 阈值；新键可解析", () => {
  const defaults = load("{}");
  expect(defaults.limits.priorityExperiment).toBe("precision-neutral-scope");
  // 三档都启用的取值仍可显式配置（balanced / recall 需要阶段六时使用）。
  expect(load(`{"priorityExperiment":"phase6-refute-ranked"}`).limits.priorityExperiment).toBe(
    "phase6-refute-ranked",
  );
  expect(defaults.limits.findingSelection.enabled).toBe(true);
  expect(defaults.limits.findingSelection.mode).toBe("enforce");
  expect(defaults.limits.findingSelection.maxPerPr).toBeNull();
  // 缺省空（修订 2026-12-26）：按原因码的阈值只在显式配置时生效。
  expect(defaults.limits.findingSelection.minSalienceByReasonCode).toEqual({});
  expect(defaults.limits.findingSelection.dropReasonCodes).toEqual([]);
  expect(defaults.limits.verification.contextMode).toBe("clean-pack");
  expect(defaults.limits.verification.contextPackMaxChars).toBe(64_000);
  expect(defaults.limits.verification.deepConfidenceBelow).toBe(0.75);

  const configured = load(`{
    "priorityExperiment": "phase6-refute-ranked",
    "findingSelection": {
      "enabled": true,
      "mode": "enforce",
      "maxPerPr": 5,
      "minSalience": 0.4,
      "minSalienceByReasonCode": { "style_nit": 0.25, "duplicate_root_cause": 0.3 },
      "scoring": { "weights": { "salience": 0.5 }, "duplicatePenalty": 0.3 }
    },
    "verification": {
      "contextMode": "history",
      "contextPackMaxChars": 16000,
      "highRiskCategories": ["安全"],
      "toolBudgetSizeBonus": { "large": 10 }
    }
  }`);
  expect(configured.limits.priorityExperiment).toBe("phase6-refute-ranked");
  expect(configured.limits.findingSelection.enabled).toBe(true);
  expect(configured.limits.findingSelection.mode).toBe("enforce");
  expect(configured.limits.findingSelection.maxPerPr).toBe(5);
  expect(configured.limits.findingSelection.minSalienceByReasonCode).toEqual({
    style_nit: 0.25,
    duplicate_root_cause: 0.3,
  });
  expect(configured.limits.findingSelection.scoring.weights.salience).toBe(0.5);
  expect(configured.limits.findingSelection.scoring.weights.confidence).toBe(0.2);
  expect(configured.limits.findingSelection.scoring.duplicatePenalty).toBe(0.3);
  expect(configured.limits.verification.contextMode).toBe("history");
  expect(configured.limits.verification.contextPackMaxChars).toBe(16000);
  expect(configured.limits.verification.highRiskCategories).toEqual(["安全"]);
  expect(configured.limits.verification.toolBudgetSizeBonus.large).toBe(10);
});

test("非法 findingSelection.mode / verification.contextMode 显式报错", () => {
  expect(() => load(`{"findingSelection":{"mode":"bogus"}}`)).toThrow(ConfigError);
  expect(() => load(`{"findingSelection":{"minSalienceByReasonCode":{"bogus":0.2}}}`)).toThrow(ConfigError);
  expect(() => load(`{"verification":{"contextMode":"bogus"}}`)).toThrow(ConfigError);
  expect(() => load(`{"priorityExperiment":"phase6-refute-ranked-balanced"}`)).toThrow(ConfigError);
});

test("阶段六与选择层按档位生效：缺省只对 precision 档，phase6-refute(-ranked) 对三档都生效", () => {
  const tiers = ["precision", "balanced", "recall"] as const;
  for (const tier of tiers) {
    // 产品缺省：只有 precision 档走阶段六独立核验与选择层。
    expect(phase6RefuteAppliesTo(DEFAULT_LIMITS.priorityExperiment, tier)).toBe(tier === "precision");
    expect(findingSelectionAppliesTo(DEFAULT_LIMITS.priorityExperiment, tier)).toBe(tier === "precision");
    // 显式配置三档都启用。
    expect(phase6RefuteAppliesTo("phase6-refute", tier)).toBe(true);
    expect(phase6RefuteAppliesTo("phase6-refute-ranked", tier)).toBe(true);
    expect(findingSelectionAppliesTo("phase6-refute-ranked", tier)).toBe(true);
    // 关闭时三档都不生效。
    expect(phase6RefuteAppliesTo("none", tier)).toBe(false);
    expect(findingSelectionAppliesTo("none", tier)).toBe(false);
    // 2026-12-28 实验 precision-broad-scope：等同 phase6-refute-ranked-precision，仅 precision 档生效。
    expect(phase6RefuteAppliesTo("precision-broad-scope", tier)).toBe(tier === "precision");
    expect(findingSelectionAppliesTo("precision-broad-scope", tier)).toBe(tier === "precision");
    expect(phase6RefuteAppliesTo("precision-neutral-scope", tier)).toBe(tier === "precision");
    expect(findingSelectionAppliesTo("precision-neutral-scope", tier)).toBe(tier === "precision");
  }
  // phase6-refute 只做核验，不产生选择层。
  expect(findingSelectionAppliesTo("phase6-refute", "precision")).toBe(false);
});

test("RQ-25 TODO-3 trustTier 缺省 off、可显式配置且非法值报错", () => {
  const defaults = load("{}").limits.findingSelection.trustTier;
  expect(defaults).toEqual({
    mode: "off",
    minConfidence: 0.6,
    severities: ["P0", "P1", "P2"],
    excludeCategories: ["可读性", "可维护"],
    requireVerified: true,
    allowedReasonCodes: ["none"],
    minSalience: 0,
  });
  const configured = load(`{
    "findingSelection": {
      "trustTier": {
        "mode": "enforce",
        "minConfidence": 0.65,
        "severities": ["P0", "P1"],
        "excludeCategories": ["可读性"],
        "requireVerified": false,
        "allowedReasonCodes": ["none", "low_salience"],
        "minSalience": 0.3
      }
    }
  }`).limits.findingSelection.trustTier;
  expect(configured).toEqual({
    mode: "enforce",
    minConfidence: 0.65,
    severities: ["P0", "P1"],
    excludeCategories: ["可读性"],
    requireVerified: false,
    allowedReasonCodes: ["none", "low_salience"],
    minSalience: 0.3,
  });
  expect(() => load(`{"findingSelection":{"trustTier":{"mode":"bogus"}}}`)).toThrow(ConfigError);
  expect(() => load(`{"findingSelection":{"trustTier":{"severities":["PX"]}}}`)).toThrow(ConfigError);
  expect(() => load(`{"findingSelection":{"trustTier":{"excludeCategories":["未知"]}}}`)).toThrow(ConfigError);
  expect(() => load(`{"findingSelection":{"trustTier":{"allowedReasonCodes":["bogus"]}}}`)).toThrow(ConfigError);
  expect(() => load(`{"findingSelection":{"trustTier":{"unknownKey":1}}}`)).not.toThrow();
});
