// Recompute the two fixed tables. The data uses unquoted fields without embedded commas.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2;
}

for (const file of ["results.csv", "repeat.csv"]) {
  const [header, ...lines] = readFileSync(new URL(file, import.meta.url), "utf8").trimEnd().split(/\r?\n/);
  const columns = header.split(",");
  assert.equal(lines.length, 18);
  const pairs = new Map();
  for (const line of lines) {
    const fields = line.split(",");
    assert.equal(fields.length, columns.length);
    const row = Object.fromEntries(columns.map((key, i) => [key, fields[i]]));
    assert.match(row.pair, /^[123][123]$/);
    assert(["sdk", "plain"].includes(row.arm));
    assert(["pass", "fail", "timeout"].includes(row.result));
    const pair = pairs.get(row.pair) ?? {};
    assert(!pair[row.arm], "duplicate arm");
    if (row.passUTC) {
      assert.equal(Number(row.seconds), (Date.parse(row.passUTC) - Date.parse(row.startUTC)) / 1000);
      assert(Number(row.seconds) > 0);
    }
    if (row.result === "pass") {
      assert(row.passUTC && Number(row.seconds) <= 540);
      assert.equal(row.independentBrowser, "pass");
    }
    pair[row.arm] = row;
    pairs.set(row.pair, pair);
  }
  const all = [...pairs.values()];
  const matched = all.filter(({ sdk, plain }) => sdk.result === "pass" && plain.result === "pass");
  console.log(file, { matched: matched.length });
  for (const arm of ["sdk", "plain"]) {
    const rows = all.map(pair => pair[arm]);
    const count = result => rows.filter(r => r.result === result).length;
    const total = key => rows.reduce((sum, r) => sum + Number(r[key]), 0);
    console.log(arm, {
      pass: count("pass"), fail: count("fail"), timeout: count("timeout"),
      failedSubmissions: total("failedSubmissions"),
      input: total("inputTokens"), cached: total("cachedInputTokens"), output: total("outputTokens"),
      medianSeconds: median(matched.map(pair => Number(pair[arm].seconds))),
    });
  }
  const ratios = matched.map(({ sdk, plain }) => Number(sdk.seconds) / Number(plain.seconds));
  console.log({ medianRatio: median(ratios), sdkFaster: ratios.filter(x => x < 1).length });
}
