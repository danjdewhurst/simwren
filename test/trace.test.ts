import assert from "node:assert/strict";
import { test } from "node:test";
import { createTraceRecorder, TraceValidationError, validateTrace } from "../src/testing/trace.ts";

const empty = {
  version: 1,
  gameId: "counter",
  rulesRevision: "r1",
  initialState: { tick: 0, scores: [0, 0] },
  steps: [],
};

test("tick zero survives a JSON round trip without any steps", () => {
  const recorder = createTraceRecorder("counter", "r1", empty.initialState);
  const decoded: unknown = JSON.parse(JSON.stringify(recorder.snapshot()));
  validateTrace(decoded);
  assert.deepEqual(decoded, empty);
});

test("slot order and trace ticks survive reused objects and a round reset", () => {
  const state = structuredClone(empty.initialState);
  const recorder = createTraceRecorder<typeof state, { add: number }>("counter", "r1", state);
  const command = { add: 1 };
  const frame = [command, null];
  state.tick = 1;
  state.scores[0] = 1;
  recorder.record(frame, state);
  const first = recorder.snapshot();

  command.add = 2;
  frame.reverse();
  state.tick = 0;
  state.scores[0] = 0;
  recorder.record(frame, state);
  frame.fill(null);
  state.scores[1] = 10;

  const tickOne = { inputs: [{ add: 1 }, null], expectedState: { tick: 1, scores: [1, 0] } };
  assert.deepEqual(first, { ...empty, steps: [tickOne] });
  first.initialState.scores[0] = 9;
  const decoded: unknown = JSON.parse(JSON.stringify(recorder.snapshot()));
  validateTrace(decoded);
  assert.deepEqual(decoded, {
    ...empty,
    steps: [tickOne, { inputs: [null, { add: 2 }], expectedState: empty.initialState }],
  });
});

test("validation leaves the slot count and command schema to the game", () => {
  validateTrace({
    ...empty,
    initialState: null,
    steps: [
      { inputs: [null, false, 0], expectedState: "ready" },
      { inputs: [{ action: [1, 2] }], expectedState: null },
    ],
  });
});

test("invalid traces identify the field and explain the required shape", () => {
  const cases: [unknown, string, RegExp][] = [
    [null, "$", /object/],
    [[], "$", /object/],
    [{}, "$.version", /integer/],
    [{ ...empty, version: 2 }, "$.version", /unsupported version 2.*1/],
    [{ ...empty, version: "1" }, "$.version", /version/],
    [{ ...empty, gameId: " " }, "$.gameId", /nonblank/],
    [{ ...empty, rulesRevision: 1 }, "$.rulesRevision", /string/],
    [{ ...empty, initialState: undefined }, "$.initialState", /JSON/],
    [{ ...empty, initialState: new Map() }, "$.initialState", /JSON/],
    [{ ...empty, steps: {} }, "$.steps", /array/],
    [{ ...empty, steps: [null] }, "$.steps[0]", /object/],
    [{ ...empty, steps: [{ inputs: 1 }] }, "$.steps[0].inputs", /array/],
    [{ ...empty, steps: [{ inputs: [] }] }, "$.steps[0].expectedState", /JSON/],
  ];
  for (const [value, path, reason] of cases) {
    assert.throws(() => validateTrace(value), { name: "TraceValidationError", path, reason });
  }
});

test("a rejected capture leaves the previous trace intact", () => {
  assert.throws(() => createTraceRecorder("counter", "", 0), TraceValidationError);
  const recorder = createTraceRecorder("counter", "r1", 0);
  recorder.record([null], 0);
  const before = recorder.snapshot();
  const cycle: unknown[] = [];
  cycle.push(cycle);
  assert.throws(() => recorder.record([cycle], 1), {
    path: "$.steps[1].inputs[0][0]",
    reason: /circular/,
  });
  assert.throws(() => recorder.record([{ add: undefined }], 1), { path: "$.steps[1].inputs[0].add" });
  assert.throws(() => recorder.record([1], Infinity), { path: "$.steps[1].expectedState" });
  assert.deepEqual(recorder.snapshot(), before);
});

test("the recorder rejects values that change across JSON or property reads", () => {
  const recorder = createTraceRecorder("counter", "r1", 0);
  let reads = 0;
  const command = {
    get score() {
      return ++reads === 1 ? 1 : Infinity;
    },
  };
  for (const input of [command, Object.assign([1], { score: 2 }), -0]) {
    assert.throws(() => recorder.record([input], 0), TraceValidationError);
  }
  assert.equal(reads, 0);
  assert.deepEqual(recorder.snapshot().steps, []);
  assert.throws(() => validateTrace({ ...empty, initialState: { ["line\nbreak"]: NaN } }), {
    path: '$.initialState["line\\nbreak"]',
  });
});

test("state and frame nesting stops at 128 containers", () => {
  let nested: unknown = true;
  for (let i = 0; i < 128; i++) nested = [nested];
  const recorder = createTraceRecorder("counter", "r1", nested);
  validateTrace(recorder.snapshot());
  assert.throws(() => recorder.record([nested], 0), { name: "TraceValidationError", reason: /128/ });
  assert.throws(() => validateTrace({ ...empty, initialState: [nested] }), TraceValidationError);
});
