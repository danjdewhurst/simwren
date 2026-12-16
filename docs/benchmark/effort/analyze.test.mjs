import assert from "node:assert/strict";
import test from "node:test";
import { attribute, summarize } from "./analyze.mjs";

test("retain initial, mixed, overlapping and unassigned intervals and a retry", () => {
  const events = [
    ["setup", 10, 20, 0],
    ["rules", 30, 50, 0],
    ["ui", 40, 60, 0],
    ["check", 70, 80, 1],
    ["fix", 85, 90, 0],
    ["check", 95, 100, 0],
    ["mixed", 110, 120, 0],
    ["submit", 135, 150, 0],
  ];
  const { total, execution } = attribute(events, 150);
  assert.deepEqual(total, {
    setup: 10,
    rules: 20,
    ui: 10,
    check: 30,
    fix: 10,
    mixed: 30,
    other: 25,
    submit: 15,
  });
  assert.deepEqual(execution, {
    setup: 10,
    rules: 10,
    ui: 10,
    check: 15,
    fix: 5,
    mixed: 20,
    other: 0,
    submit: 15,
  });
  assert.throws(() => attribute([["ui", 10, 5, 0]], 20));
  assert.throws(() => attribute([["unknown", 10, 15, 0]], 20));
});

function fixture() {
  const rows = [];
  for (const pair of ["11", "12", "13", "21", "22", "23", "31", "32", "33"]) {
    for (const arm of ["sdk", "plain"]) {
      const elapsed = arm === "sdk" ? 10000 : 20000;
      rows.push({
        pair,
        arm,
        elapsed,
        startUTC: "2026-12-16T00:00:00.000Z",
        sha256: "a".repeat(64),
        input: 80,
        cached: 70,
        output: 10,
        interventions: 0,
        browser: true,
        probe: true,
        source: true,
        events: [
          ["setup", 100, 500, 0],
          ["ui", elapsed - 400, elapsed - 200, 0],
          ["submit", elapsed - 100, elapsed, 0],
        ],
      });
    }
  }
  return rows;
}
test("match successful pairs, including the speed boundary, and reject incomplete data", () => {
  const data = fixture();
  assert.equal(summarize(data).gate, "pass");
  assert.throws(() => summarize(data.slice(1)));
  assert.throws(() => summarize([...data, data[0]]));
  data[0].probe = false;
  assert.equal(summarize(data).matched, 8);
  assert.equal(summarize(data).gate, "miss");
  data[0].cached = 81;
  assert.throws(() => summarize(data));
});

test("separate retries, timeouts, source failures and insufficient evidence", () => {
  const data = fixture();
  data[0].events.splice(1, 0, ["submit", 600, 700, 1]);
  data[1].elapsed = 541000;
  data[1].events.at(-1)[2] = 541000;
  for (const row of data.slice(2, 10)) row.source = false;
  const result = summarize(data);
  assert.equal(result.sdk.retries, 1);
  assert.equal(result.plain.timeouts, 1);
  assert.equal(result.sdk.failures, 4);
  assert.equal(result.matched, 4);
  assert.equal(result.gate, "inconclusive");
});
