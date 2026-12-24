import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createTraceRecorder,
  TraceValidationError,
  validateJson,
  validateTrace,
} from "../src/testing/trace.ts";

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

test("each invalid value keeps its exact path and reason", () => {
  const number = "expected a JSON value with finite numbers";
  const zero = "use 0 because JSON loses the sign of -0";
  const dense = "use a dense array without extra fields";
  const accessor = "use a data property instead of an accessor";
  const hook = "remove the custom JSON hook";
  const cycle: Record<string, unknown> = { ok: 1 };
  cycle.next = [{ back: cycle }];
  let deep: unknown = 0;
  for (let i = 0; i < 129; i++) deep = { in: deep };
  const list = (value: unknown[], extra: object) => Object.assign(value, extra);
  const getter = (value: object, key: string) =>
    Object.defineProperty(value, key, { enumerable: true, get: () => assert.fail("read an accessor") });
  class Items extends Array {}
  const cases: [unknown, string, string][] = [
    [undefined, "$.root", number],
    [NaN, "$.root", number],
    [-0, "$.root", zero],
    [{ a: [1, { b: -0 }] }, "$.root.a[1].b", zero],
    [{ a: 1n }, "$.root.a", number],
    [{ a: Symbol("x") }, "$.root.a", number],
    [[() => 1], "$.root[0]", number],
    [{ when: [new Date(0)] }, "$.root.when[0]", number],
    [{ "odd key": { "": [[Infinity]] } }, '$.root["odd key"][""][0][0]', number],
    [{ 'q"\n': { $ok_1: undefined } }, '$.root["q\\"\\n"].$ok_1', number],
    [{ 7: { "\ud800": NaN } }, '$.root["7"]["\\ud800"]', number],
    [JSON.parse('{"__proto__":{"a":1}}', (key, v) => (key === "a" ? -0 : v)), "$.root.__proto__.a", zero],
    [{ z: NaN, a: undefined }, "$.root.z", number],
    [{ list: new Items() }, "$.root.list", "use a plain array"],
    [{ list: list(Array(3), { 0: 1, 2: 3 }) }, "$.root.list", dense],
    [list([1], { extra: 2 }), "$.root", dense],
    [list(Array(3), { 0: 1, 2: 3, extra: 2 }), "$.root", dense],
    [list(Array(3), { 0: NaN, 2: 3, extra: 2 }), "$.root[0]", number],
    [{ a: getter({}, "b") }, "$.root.a.b", accessor],
    [[getter([], "0")], "$.root[0][0]", accessor],
    [[{ toJSON: () => 1 }], "$.root[0].toJSON", hook],
    [[Object.defineProperty([], "toJSON", { value: () => 1 })], "$.root[0].toJSON", hook],
    [{ a: getter({}, "toJSON") }, "$.root.a.toJSON", hook],
    [{ toJSON: -0 }, "$.root.toJSON", zero],
    [cycle, "$.root.next[0].back", "remove the circular reference"],
    [deep, `$.root${".in".repeat(128)}`, "limit nesting to 128 containers"],
  ];
  for (const [value, path, reason] of cases) {
    assert.throws(() => validateJson(value, "$.root"), {
      name: "TraceValidationError",
      message: `Invalid trace at ${path}: ${reason}`,
      path,
      reason,
    });
  }
  const shared = { a: 1 };
  validateJson({ first: shared, again: [shared, shared], toJSON: "text", none: Object.create(null) }, "$");
});

test("a snapshot keeps the exact JSON text and shares nothing with the source or another snapshot", () => {
  const initial = { z: 1, a: [0.1, 1e21, 5e-324], 10: "ten", 2: "two" };
  const state = JSON.parse(
    '{"z":[1,{"y":"\\ud800 \\u2028 é 🎮"}],"a":null,"__proto__":{"hp":3},"10":0,"2":0}',
  );
  const inputs = [{ move: [1, 2] }, null];
  const recorder = createTraceRecorder<unknown, unknown>("counter", "r1", initial, { restored: true });
  const text = JSON.stringify({
    version: 1,
    gameId: "counter",
    rulesRevision: "r1",
    restored: true,
    initialState: initial,
    steps: [{ inputs, expectedState: state }],
  });
  recorder.record(inputs, state);
  state.z[1].y = "edited";
  inputs.fill(null);
  initial.a.push(4);

  const first = recorder.snapshot();
  const second = recorder.snapshot();
  assert.equal(JSON.stringify(first), text);
  assert.deepEqual(first, JSON.parse(text));
  const step = first.steps[0] as { expectedState: typeof state };
  assert.equal(Object.getPrototypeOf(step.expectedState), Object.prototype);
  step.expectedState.z.push("edited");
  (first.initialState as typeof initial).a.push(5);
  (first.steps as unknown[]).pop();
  assert.equal(JSON.stringify(second), text);
  assert.equal(JSON.stringify(recorder.snapshot()), text);
});
