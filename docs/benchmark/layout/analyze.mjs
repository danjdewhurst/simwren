import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarize, validateFields } from "../effort/analyze.mjs";

export function compare(rows) {
  const arms = ["responsive", "minimal", "plain"];
  assert.equal(rows.length, 27);
  assert(rows.every(row => arms.includes(row.arm)));
  for (const row of rows) validateFields(row, row.arm === "responsive");
  function paired(candidate, baseline) {
    // Reuse the original eligibility checks and clock for each pair of arms.
    const sample = rows
      .filter(row => row.arm === candidate || row.arm === baseline)
      .map(row => ({ ...row, arm: row.arm === candidate ? "sdk" : "plain" }));
    const { sdk, plain, matched, medianRatio, gate } = summarize(sample);
    const report = { matched, medianRatio, [candidate]: sdk, [baseline]: plain };
    if (baseline === "plain") report.gate = gate;
    return report;
  }
  return {
    responsiveVsPlain: paired("responsive", "plain"),
    minimalVsPlain: paired("minimal", "plain"),
    responsiveVsMinimal: paired("responsive", "minimal"),
  };
}

if (import.meta.main) {
  const rows = JSON.parse(readFileSync(new URL("results.json", import.meta.url), "utf8"));
  console.log(JSON.stringify(compare(rows), null, 2));
}
