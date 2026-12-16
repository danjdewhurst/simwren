import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { median, pairRows, summarize } from "../effort/analyze.mjs";

// Map the two prompts to the shared timing code. Neither arm is plain TypeScript.
export function compare(rows) {
  const sample = rows.map(row => {
    assert(["reuse", "control"].includes(row.arm));
    for (const [value, max] of [[row.sharedStyleBlocks, 31], [row.sharedClientLines, 60]]) {
      assert(Number.isInteger(value) && value >= 0 && value <= max);
    }
    return { ...row, arm: row.arm === "reuse" ? "sdk" : "plain" };
  });
  const { sdk: reuse, plain: control, medianRatio } = summarize(sample);
  const { matched } = pairRows(sample);
  const measure = read => {
    if (!matched.length) return null;
    const differences = matched.map(({ sdk, plain }) => read(sdk) - read(plain));
    return {
      reuseMedian: median(matched.map(({ sdk }) => read(sdk))),
      controlMedian: median(matched.map(({ plain }) => read(plain))),
      medianDifference: median(differences),
      lowerWithReuse: differences.filter(d => d < 0).length,
      equal: differences.filter(d => d === 0).length,
    };
  };
  return {
    matched: matched.length,
    reuse,
    control,
    medianRatio,
    elapsedMs: measure(row => row.elapsed),
    interfaceMs: measure(row => row.total.ui),
    sharedStyleBlocks: measure(row => row.sharedStyleBlocks),
    sharedClientLines: measure(row => row.sharedClientLines),
    result: matched.length < 5 ? "inconclusive"
      : reuse.passes >= control.passes && reuse.medianMs < control.medianMs ? "faster" : "no improvement",
  };
}

if (import.meta.main) {
  const rows = JSON.parse(readFileSync(new URL("results.json", import.meta.url), "utf8"));
  console.log(JSON.stringify(compare(rows), null, 2));
}
