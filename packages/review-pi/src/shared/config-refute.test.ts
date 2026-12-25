import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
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

test("ADR-0157 配置缺省为 P 档 eval 最优默认且新键可解析", () => {
  const defaults = load("{}");
  expect(defaults.limits.priorityExperiment).toBe("phase6-refute-ranked");
  expect(defaults.limits.findingSelection.enabled).toBe(true);
  expect(defaults.limits.findingSelection.mode).toBe("enforce");
  expect(defaults.limits.findingSelection.maxPerPr).toBeNull();
  expect(defaults.limits.findingSelection.minSalienceByReasonCode).toEqual({
    duplicate_root_cause: 0.3,
    low_salience: 0.22,
    style_nit: 0.28,
    generic_advice: 0.35,
  });
  expect(defaults.limits.findingSelection.dropReasonCodes).toEqual([]);
  expect(defaults.limits.verification.contextMode).toBe("clean-pack");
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
    duplicate_root_cause: 0.3,
    low_salience: 0.22,
    style_nit: 0.25,
    generic_advice: 0.35,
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
});
