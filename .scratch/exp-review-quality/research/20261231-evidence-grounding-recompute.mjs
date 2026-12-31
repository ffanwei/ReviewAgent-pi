#!/usr/bin/env node
// Batch runner for the offline evidence-grounding recompute. Uses the actual
// compiled product implementation so old/new comparisons do not drift from TS.
import { readFileSync } from "node:fs";
import { groundFindingEvidence } from "../../../packages/review-pi/dist/gate/evidence-grounding.js";

const inputPath = process.argv[2];
if (!inputPath) {
  process.stderr.write("usage: node 20261231-evidence-grounding-recompute.mjs <input.json>\n");
  process.exit(2);
}
const input = JSON.parse(readFileSync(inputPath, "utf8"));
const { blobs, records } = input;
const textOf = (index) => (typeof index === "number" && index >= 0 ? blobs[index] : null);

const out = [];
for (const rec of records) {
  const fileText = textOf(rec.fileBlob);
  const options = (map) => ({
    file: rec.file,
    readFile: (path) => textOf(map?.[path]),
  });
  const full = groundFindingEvidence({ evidence: rec.evidence }, fileText, input.minMatchChars, options(rec.citedFull));
  const diff = groundFindingEvidence({ evidence: rec.evidence }, fileText, input.minMatchChars, options(rec.citedDiff));
  out.push({ id: rec.id, full, diff });
}
process.stdout.write(JSON.stringify(out));
