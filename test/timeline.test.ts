import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectTick, traceTimeline, TraceValidationError } from "../src/testing/index.ts";
import { changedFields } from "../src/testing/timeline.ts";
import { fieldPath } from "../src/testing/trace.ts";

function record(states: unknown[]) {
  const [initialState, ...rest] = states;
  return {
    version: 1,
    gameId: "timeline",
    rulesRevision: "r1",
    initialState,
    steps: rest.map((expectedState, index) => ({ inputs: [index + 1, null], expectedState })),
  };
}

test("a timeline lists the first value and each later change with its frame", () => {
  const trace = record([3, 3, 2, 2, 3].map(lives => ({ lives })));
  const before = structuredClone(trace);
  assert.deepEqual(traceTimeline(trace, "$.lives"), {
    path: "$.lives",
    from: 0,
    to: 4,
    points: [
      { tick: 0, inputs: null, value: 3 },
      { tick: 2, inputs: [2, null], value: 2 },
      { tick: 4, inputs: [4, null], value: 3 },
    ],
  });
  // A range reports its own first value, even if an earlier tick set it.
  assert.deepEqual(traceTimeline(trace, "$.lives", { from: 3, to: 3 }).points, [
    { tick: 3, inputs: [3, null], value: 2 },
  ]);
  assert.deepEqual(trace, before);
});

test("containers compare by JSON value, not by identity or key order", () => {
  const trace = record([
    { at: { x: 1, y: 2 } },
    { at: { y: 2, x: 1 } },
    { at: { x: 1, y: 3 } },
    { at: [] },
    { at: {} },
  ]);
  assert.deepEqual(
    traceTimeline(trace, "$.at").points.map(point => point.tick),
    [0, 2, 3, 4],
  );
  assert.equal(traceTimeline(trace, "$").points.length, 4);
});

test("an absent field differs from null", () => {
  const trace = record([{}, { carried: null }, { carried: null }, {}, {}]);
  assert.deepEqual(traceTimeline(trace, "$.carried").points, [
    { tick: 0, inputs: null, value: null, missing: true },
    { tick: 1, inputs: [1, null], value: null },
    { tick: 3, inputs: [3, null], value: null, missing: true },
  ]);
});

test("paths read back every field that replay can name", () => {
  const odd = ["odd key", "0", "a]b", 'quo"te', "back\\slash", "line\nbreak", "\u2028", "", "é", "$"];
  const state = JSON.parse('{"__proto__":{"deep":1}}');
  for (const key of odd) state[key] = [{ value: key }];
  const trace = record([state]);
  for (const key of odd) {
    const path = fieldPath(fieldPath(fieldPath("$", key, false), "0", true), "value", false);
    assert.equal(traceTimeline(trace, path).points[0]?.value, key, path);
  }
  assert.equal(traceTimeline(trace, "$.__proto__.deep").points[0]?.value, 1);
  // Array and object keys stay distinct, and inherited fields do not count.
  for (const path of ['$["odd key"]["0"]', "$[0]", "$.constructor", '$["odd key"].length', "$.absent"]) {
    assert.throws(() => traceTimeline(trace, path), /No state from tick 0 to 0 has the path/, path);
  }
});

test("invalid paths, ranges, limits and traces fail", () => {
  const trace = record([{ a: 1 }, { a: 2 }]);
  for (const path of [
    "",
    "a",
    ".a",
    "$.",
    "$a",
    "$..a",
    "$[*]",
    "$[01]",
    "$[-1]",
    "$['a']",
    '$["a]',
    '$["\\x"]',
  ]) {
    assert.throws(() => traceTimeline(trace, path), /Invalid path/, path);
  }
  for (const range of [{ from: -1 }, { to: 2 }, { from: 1, to: 0 }, { from: 0.5 }, { to: Number.NaN }]) {
    assert.throws(() => traceTimeline(trace, "$.a", range), /within 0 to 1/, JSON.stringify(range));
  }
  for (const limit of [0, 1, 1001, 1.5]) {
    assert.throws(() => traceTimeline(trace, "$.a", { limit }), RangeError);
  }
  assert.throws(() => traceTimeline({ ...trace, version: 2 }, "$.a"), TraceValidationError);
});

test("a long timeline stops at the limit and continues from its last tick", () => {
  const trace = record(Array.from({ length: 1201 }, (_, tick) => ({ tick })));
  const first = traceTimeline(trace, "$.tick");
  assert.equal(first.points.length, 200);
  assert.equal(first.truncated, true);
  const last = first.points.at(-1)?.tick;
  assert.equal(last, 199);
  assert.equal(traceTimeline(trace, "$.tick", { from: last, limit: 2 }).points[1]?.tick, 200);
  // Exactly the limit is complete.
  assert.equal(traceTimeline(trace, "$.tick", { to: 199 }).truncated, undefined);
  assert.equal(traceTimeline(trace, "$.tick", { limit: 1000 }).points.length, 1000);

  // The smallest limit still moves forward on every page.
  const ticks = [0];
  for (let from = 0, more = true; more; ) {
    const page = traceTimeline(trace, "$.tick", { from, to: 20, limit: 2 });
    from = page.points.at(-1)?.tick ?? 0;
    ticks.push(from);
    more = page.truncated === true;
  }
  assert.deepEqual(
    ticks,
    Array.from({ length: 21 }, (_, tick) => tick),
  );
});

test("a timeline never runs a hidden getter", () => {
  const state = Object.defineProperty({ score: 1 }, "secret", {
    get: () => assert.fail("The getter ran."),
  });
  assert.throws(() => traceTimeline(record([state]), "$.secret"), /has the path/);
});

test("each point agrees with inspectTick", () => {
  const trace = record([0, 1, 1, 5].map(score => ({ players: [{ score }] })));
  for (const { tick, inputs, value } of traceTimeline(trace, "$.players[0].score").points) {
    const { inputs: frame, expectedState } = inspectTick(trace, tick);
    assert.deepEqual(inputs, frame);
    assert.deepEqual(expectedState, { players: [{ score: value }] });
  }
});

test("changed fields use the replay path format, name both values and stop at the limit", () => {
  assert.deepEqual(changedFields({ a: 1 }, { a: 1 }), []);
  assert.deepEqual(
    changedFields(
      { tick: 1, birds: [{ x: 1 }, { x: 2 }], "odd key": 0, gone: true },
      { tick: 2, birds: [{ x: 1 }, { x: 3 }, { x: 4 }], "odd key": 1, added: null },
    ),
    // Object keys in lexical order, as replay compares them.
    [
      { path: "$.added", before: null, after: null, missing: "before" },
      { path: "$.birds[1].x", before: 2, after: 3 },
      { path: "$.birds[2]", before: null, after: { x: 4 }, missing: "before" },
      { path: "$.gone", before: true, after: null, missing: "after" },
      { path: '$["odd key"]', before: 0, after: 1 },
      { path: "$.tick", before: 1, after: 2 },
    ],
  );
  assert.deepEqual(changedFields([1, 2], [1]), [{ path: "$[1]", before: 2, after: null, missing: "after" }]);
  assert.deepEqual(changedFields({ a: [] }, { a: {} }), [{ path: "$.a", before: [], after: {} }]);
  assert.deepEqual(changedFields(null, 0), [{ path: "$", before: null, after: 0 }]);
  // An inherited name is not a recorded field.
  assert.deepEqual(changedFields({}, { constructor: 1 }), [
    { path: "$.constructor", before: null, after: 1, missing: "before" },
  ]);
  const before = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i]));
  const after = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i + 1]));
  assert.equal(changedFields(before, after).length, 200);
  assert.equal(changedFields(before, after, 3).length, 3);
  assert.equal(changedFields({}, after, 3).length, 3);
});
