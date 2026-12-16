import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tasks = ["setup", "rules", "ui", "check", "fix", "submit"];
const tags = [...tasks, "mixed", "other"];
export const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};

export function attribute(events, elapsed) {
  assert(Number.isSafeInteger(elapsed) && elapsed > 0);
  const total = Object.fromEntries(tags.map(tag => [tag, 0]));
  const execution = { ...total };
  const cuts = new Set([0, elapsed]);
  for (const entry of events) {
    assert(Array.isArray(entry) && entry.length === 4);
    const [tag, start, end, status] = entry;
    assert(tags.includes(tag) && [start, end, status].every(Number.isSafeInteger));
    assert(start >= 0 && end > start && end <= elapsed && status >= 0 && status <= 255);
    cuts.add(start).add(end);
  }
  const times = [...cuts].sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) {
    const left = times[i - 1],
      right = times[i];
    const active = events.filter(([, start, end]) => start <= left && end >= right);
    const next = events.filter(([, start]) => start === right);
    // A gap approximates work on the next command. Never assign the initial wait or submission gap.
    let tag = "other";
    if (active.length) tag = active.length === 1 ? active[0][0] : "mixed";
    else if (left && next.length && !next.some(([key]) => key === "submit")) {
      tag = next.length === 1 ? next[0][0] : "mixed";
    }
    total[tag] += right - left;
    if (active.length) execution[tag] += right - left;
  }
  assert.equal(
    Object.values(total).reduce((a, b) => a + b),
    elapsed,
  );
  return { total, execution };
}

const fields = new Set([
  "pair", "arm", "startUTC", "elapsed", "input", "cached", "output", "events",
  "interventions", "sha256", "source", "probe", "browser",
]);

// These limits describe the frozen trial starter, independent of later template changes.
export function validateFields(row, overlap = false) {
  for (const key of Object.keys(row)) {
    assert(fields.has(key) || (overlap && ["sharedStyleBlocks", "sharedClientLines"].includes(key)),
      "Unexpected benchmark field");
  }
  if (overlap) {
    for (const [value, max] of [[row.sharedStyleBlocks, 31], [row.sharedClientLines, 60]]) {
      assert(Number.isInteger(value) && value >= 0 && value <= max);
    }
  }
}

export function pairRows(rows) {
  const pairs = new Map();
  for (const row of rows) {
    const { pair, arm, events, elapsed, input, cached, output, browser, probe, source, interventions } = row;
    assert(typeof row.startUTC === "string" && new Date(row.startUTC).toISOString() === row.startUTC);
    assert(typeof row.sha256 === "string" && /^[a-f0-9]{64}$/.test(row.sha256));
    assert(typeof pair === "string" && /^[123][123]$/.test(pair) && ["sdk", "plain"].includes(arm));
    assert([input, cached, output, interventions].every(v => Number.isSafeInteger(v) && v >= 0));
    assert(input >= cached && input > 0 && output > 0);
    assert([browser, probe, source].every(v => typeof v === "boolean"));
    const durations = attribute(events, elapsed);
    const submissions = events.filter(([tag]) => tag === "submit");
    const passed = submissions.filter(([, , , status]) => status === 0);
    assert(passed.length <= 1 && (!passed.length || passed[0][2] === elapsed));
    const result =
      elapsed > 540000
        ? "timeout"
        : passed.length && browser && probe && source && !interventions
          ? "pass"
          : "fail";
    const entry = pairs.get(pair) ?? {};
    assert(!entry[arm]);
    entry[arm] = { ...row, ...durations, result, retries: submissions.length - passed.length };
    pairs.set(pair, entry);
  }
  const all = [...pairs.values()];
  assert(all.length === 9 && all.every(p => p.sdk && p.plain));
  const matched = all.filter(p => p.sdk.result === "pass" && p.plain.result === "pass");
  return { all, matched };
}

export function summarize(rows) {
  const { all, matched } = pairRows(rows);
  const report = { matched: matched.length };
  for (const arm of ["sdk", "plain"]) {
    const attempts = all.map(p => p[arm]);
    const successes = attempts.filter(r => r.result === "pass");
    const winners = [];
    const robust = [];
    for (const { total, pair } of successes) {
      const [first, second] = tasks.toSorted((a, b) => total[b] - total[a]);
      if (total[first] > total[second]) winners.push([pair, first]);
      if (total[first] > total[second] + total.mixed + total.other) robust.push([pair, first]);
    }
    const sums = key => attempts.reduce((sum, r) => sum + r[key], 0);
    const times = key =>
      Object.fromEntries(tags.map(tag => [tag, median(matched.map(p => p[arm][key][tag]))]));
    report[arm] = {
      passes: successes.length,
      failures: attempts.filter(r => r.result === "fail").length,
      timeouts: attempts.filter(r => r.result === "timeout").length,
      retries: sums("retries"),
      input: sums("input"),
      cached: sums("cached"),
      output: sums("output"),
      interventions: sums("interventions"),
      winners,
      robust,
      medianMs: matched.length ? median(matched.map(p => p[arm].elapsed)) : null,
      totalMs: matched.length ? times("total") : null,
      executionMs: matched.length ? times("execution") : null,
    };
  }
  report.medianRatio = matched.length ? median(matched.map(p => p.sdk.elapsed / p.plain.elapsed)) : null;
  report.gate =
    matched.length < 5
      ? "inconclusive"
      : report.sdk.passes >= Math.max(8, report.plain.passes) &&
          report.sdk.medianMs * 2 <= report.plain.medianMs
        ? "pass"
        : "miss";
  return report;
}

if (import.meta.main) {
  const rows = JSON.parse(readFileSync(new URL("results.json", import.meta.url), "utf8"));
  for (const row of rows) validateFields(row);
  console.log(JSON.stringify(summarize(rows), null, 2));
}
