import { describe, expect, test } from "vitest";
import { parseVerificationReply } from "./parse.js";
import { salvageVerificationReply } from "../loop/json-salvage.js";

describe("ADR-0157 裁决解析与 salvage 保留新字段", () => {
  test("parseVerificationReply 保留 reasonCode/counterEvidence/salience/duplicateOf", () => {
    const parsed = parseVerificationReply(
      JSON.stringify({
        verdicts: [
          {
            id: "F001",
            pass: false,
            reason: "证据与代码不符",
            reasonCode: "wrong_claim",
            counterEvidence: ["src/Foo.java:12 return x != null"],
            salience: 0.9,
            duplicateOf: "F002",
          },
        ],
        complete: true,
      }),
    );
    expect(parsed.failure).toBeUndefined();
    expect(parsed.complete).toBe(true);
    const verdict = parsed.verdicts.get("F001");
    expect(verdict?.reasonCode).toBe("wrong_claim");
    expect(verdict?.counterEvidence).toEqual(["src/Foo.java:12 return x != null"]);
    expect(verdict?.salience).toBe(0.9);
    expect(verdict?.duplicateOf).toBe("F002");
  });

  test("非法 salience 被忽略并留 note；未知 reasonCode 视为缺失", () => {
    const parsed = parseVerificationReply(
      JSON.stringify({
        verdicts: [
          { id: "F001", pass: true, reason: "ok", reasonCode: "bogus", salience: "high" },
        ],
        complete: true,
      }),
    );
    const verdict = parsed.verdicts.get("F001");
    expect(verdict?.reasonCode).toBeUndefined();
    expect(verdict?.salience).toBeUndefined();
    expect(parsed.note).toContain("salience");
  });

  test("salvageVerificationReply 接受新字段（不因未知字段拒绝）", () => {
    const broken = `{"verdicts":[{"id":"F001","pass":true,"reason":"ok","reasonCode":"none","counterEvidence":["a"],"salience":0.8,"duplicateOf":null}],"complete":true`;
    const salvaged = salvageVerificationReply(broken);
    expect(salvaged).toBeDefined();
    expect(salvaged?.entries).toHaveLength(1);
  });
});
