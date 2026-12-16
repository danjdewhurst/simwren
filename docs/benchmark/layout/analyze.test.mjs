import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "./analyze.mjs";

function trials() {
  const rows = [];
  for (const pair of ["11", "12", "13", "21", "22", "23", "31", "32", "33"]) {
    for (const [arm, elapsed] of [["responsive", 100], ["minimal", 110], ["plain", 200]]) {
      rows.push({
        ...(arm === "responsive" ? { sharedStyleBlocks: 5, sharedClientLines: 7 } : {}),
        arm, pair, elapsed, input: 100, output: 50, cached: 10, interventions: 0,
        startUTC: new Date(0).toISOString(), sha256: "0".repeat(64),
        events: [["ui", 10, elapsed - 10, 0], ["submit", elapsed - 5, elapsed, 0]],
        browser: true, probe: true, source: true,
      });
    }
  }
  return rows;
}

test("each layout has its own matched baseline and only plain comparisons have a gate", () => {
  const rows = trials();
  const report = compare(rows);
  assert.equal(report.responsiveVsPlain.gate, "pass");
  assert.equal(report.minimalVsPlain.gate, "miss");
  assert.equal(report.responsiveVsMinimal.gate, undefined);
  assert.equal(report.responsiveVsMinimal.responsive.totalMs.ui, 80);
  assert.equal(report.responsiveVsMinimal.minimal.totalMs.ui, 90);
  rows[1].probe = false;
  rows[5].source = false;
  const revised = compare(rows);
  assert.equal(revised.minimalVsPlain.matched, 7);
  assert.equal(revised.responsiveVsPlain.matched, 8);
  assert.equal(revised.responsiveVsMinimal.matched, 8);
  assert.throws(() => compare(rows.slice(1)));
  assert.throws(() => compare([...rows.slice(1), rows[1]]));
});

test("only responsive rows carry bounded overlap counts and records exclude extra fields", () => {
  const rows = trials();
  for (const edit of [{sharedClientLines: undefined}, {sharedStyleBlocks: 32}, {sharedClientLines: -1}, {transcript: "unexpected"}]) {
    assert.throws(() => compare([{...rows[0], ...edit}, ...rows.slice(1)]));
  }
  rows[1].sharedStyleBlocks = 1;
  assert.throws(() => compare(rows));
});
