import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "./analyze.mjs";

function fixture() {
  return ["11", "12", "13", "21", "22", "23", "31", "32", "33"].flatMap((pair, i) =>
    ["control", "reuse"].map(arm => {
      const elapsed = arm === "control" ? 2000 : i < 7 ? 1500 : 2500;
      return {
        pair, arm, elapsed, input: 10, output: 20, cached: 5, interventions: 0,
        startUTC: new Date(0).toISOString(), sha256: "a".repeat(64),
        sharedStyleBlocks: arm === "control" ? 0 : 20, sharedClientLines: 10,
        browser: true, probe: true, source: true,
        events: [["setup", 10, 20, 0], ["ui", 50, elapsed - 10, 0], ["submit", elapsed - 5, elapsed, 0]],
      };
    }),
  );
}

test("compare matched times and overlap without the plain TypeScript gate", () => {
  const data = fixture();
  const report = compare(data);
  assert.equal(report.result, "faster");
  assert.equal(report.gate, undefined);
  assert.equal(report.medianRatio, 0.75);
  assert.equal(report.elapsedMs.lowerWithReuse, 7);
  assert.equal(report.interfaceMs.medianDifference, -500);
  assert.equal(report.sharedStyleBlocks.medianDifference, 20);
  assert.equal(report.sharedClientLines.equal, 9);
  data[1].probe = false;
  assert.equal(compare(data).result, "no improvement");
  assert.equal(compare(data).elapsedMs.lowerWithReuse, 6);
  for (const row of data.slice(2, 10)) row.source = false;
  assert.equal(compare(data).result, "inconclusive");
});

test("a majority of faster pairs cannot override a slower group median", () => {
  const data = fixture();
  for (const [i, row] of data.entries()) {
    const pair = Math.floor(i / 2);
    row.elapsed = row.arm === "control" ? 2000 + 100 * pair : pair < 4 ? 1900 : 2600;
    row.events = [["submit", row.elapsed - 5, row.elapsed, 0]];
  }
  const report = compare(data);
  assert.equal(report.elapsedMs.lowerWithReuse, 6);
  assert.equal(report.elapsedMs.medianDifference, -100);
  assert.equal(report.result, "no improvement");
});

test("reject unknown arms, invalid overlap counts and duplicate pairs", () => {
  const data = fixture();
  for (const edit of [{ arm: "plain" }, { sessionId: "unexpected" }, { sharedStyleBlocks: 32 }, { sharedClientLines: -1 }, { pair: "12" }]) {
    assert.throws(() => compare([{ ...data[0], ...edit }, ...data.slice(1)]));
  }
});

test("overlap ignores duplicate matches, whitespace and short lines", async () => {
  const { signatures, overlap } = await import("./overlap.mjs");
  const original = signatures("<style>a { color: red; } b { margin: 0 }</style>", "const result = makeState();\nfoo");
  const submitted = signatures(
    "<style>@media (width > 10px) { c { color:red } } d { color:red; }</style>",
    "const result=makeState();\nfoo\nconst result=makeState();",
  );
  assert.deepEqual(overlap(original, submitted), { sharedStyleBlocks: 1, sharedClientLines: 1 });
});


test("overlap counts all inline style elements and ignores markup outside them", async () => {
  const { signatures } = await import("./overlap.mjs");
  const page = '<style>a { color:red }</style><STYLE media="screen">b{margin:0}</STYLE><script>f({a:1})</script>';
  assert.deepEqual(signatures(page, "").blocks, new Set(["color:red", "margin:0"]));
  const outside = '<!-- <style>a { color:red }</style> --><script>const tag = "<style>b{margin:0}</style>"</script>';
  assert.equal(signatures(outside, "").blocks.size, 0);
});
