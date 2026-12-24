import assert from "node:assert/strict";
import { test } from "node:test";
import { type Game, simulate } from "../src/game.ts";
import { createRandom } from "../src/random.ts";
import { firstDifference, inspectTick, replayTrace, sameJson } from "../src/testing/replay.ts";
import { TraceValidationError } from "../src/testing/trace.ts";

function state(tick: number, left: number, right: number) {
  return { tick, players: [{ score: left }, { score: right }] };
}

const game = {
  slots: 2,
  tickMs: 1,
  initial: () => state(0, 0, 0),
  accepts: (value): value is number => typeof value === "number" && Number.isInteger(value),
  step: (previous, inputs) => state(1 - previous.tick, inputs[0] ?? 0, inputs[1] ?? 0),
} satisfies Game<ReturnType<typeof state>, number>;

const trace = {
  version: 1,
  gameId: "counter",
  rulesRevision: "r1",
  initialState: state(0, 0, 0),
  steps: [
    { inputs: [1, null], expectedState: state(1, 1, 0) },
    { inputs: [null, null], expectedState: state(0, 0, 0) },
    { inputs: [null, 2], expectedState: state(1, 0, 2) },
    { inputs: [3, 4], expectedState: state(0, 3, 4) },
  ],
} as const;
const revisions = { recordedRulesRevision: "r1", rulesRevision: "r2" };

test("a JSON round trip replays in slot order despite a new revision and object key order", () => {
  const decoded: unknown = JSON.parse(JSON.stringify(trace));
  const reordered = {
    ...game,
    step(previous, inputs) {
      const { tick, players } = game.step(previous, inputs);
      return { players, tick };
    },
  } satisfies typeof game;
  assert.deepEqual(replayTrace(reordered, decoded, "r2"), { ok: true, ticks: 4, ...revisions });
  assert.deepEqual(decoded, trace);
  assert.deepEqual(replayTrace(game, { ...trace, steps: [] }, "r1"), {
    ok: true,
    ticks: 0,
    recordedRulesRevision: "r1",
    rulesRevision: "r1",
  });
});

test("replay stops at a transient score error after a round reset even when final states agree", () => {
  const frames = trace.steps.map(step => step.inputs);
  let calls = 0;
  const edited: typeof game = {
    ...game,
    step(previous, inputs) {
      calls++;
      if (inputs[1] === 2) return state(1, 0, 9);
      return game.step(previous, inputs);
    },
  };
  assert.deepEqual(simulate(edited, frames), simulate(game, frames));
  calls = 0;
  assert.deepEqual(replayTrace(edited, trace, "r2"), {
    ok: false,
    code: "divergence",
    ...revisions,
    tick: 3,
    inputs: [null, 2],
    path: "$.players[1].score",
    expected: 2,
    actual: 9,
  });
  assert.equal(calls, 3);
});

test("a different initial state fails at tick zero before the first frame", () => {
  const changed = { ...game, initial: () => state(0, 5, 0), step: () => assert.fail("unexpected step") };
  assert.deepEqual(replayTrace(changed, trace, "r2"), {
    ok: false,
    code: "initial",
    ...revisions,
    tick: 0,
    inputs: null,
    path: "$.players[0].score",
    expected: 0,
    actual: 5,
  });
});

test("the first difference uses lexical keys and numeric array indices within a tick", () => {
  const scores = Array.from({ length: 11 }, (_, index) => index);
  const recorded = { z: true, scores };
  const current = { scores: scores.with(10, 99).with(2, 55), z: false };
  const changed = {
    ...game,
    initial: () => current,
    step: () => assert.fail("unexpected step"),
  };
  const result = replayTrace(changed, { ...trace, initialState: recorded }, "r2");
  assert(!result.ok && result.code === "initial");
  assert.equal(result.path, "$.scores[2]");
  assert.equal(result.expected, 2);
  assert.equal(result.actual, 55);
});

test("missing fields stay distinct from null in JSON, including array tails and inherited names", () => {
  const cases: { recorded: unknown; current: unknown; path: string; missing: string }[] = [
    { recorded: { "a.b": null }, current: {}, path: '$["a.b"]', missing: "actual" },
    { recorded: {}, current: { constructor: null }, path: "$.constructor", missing: "expected" },
    {
      recorded: { hidden: null },
      current: Object.defineProperty({}, "hidden", { value: null }),
      path: "$.hidden",
      missing: "actual",
    },
    { recorded: [0, null], current: [0], path: "$[1]", missing: "actual" },
    { recorded: [], current: [null], path: "$[0]", missing: "expected" },
  ];
  for (const { recorded, current, path, missing } of cases) {
    const result = replayTrace(
      { ...game, initial: (): unknown => current },
      { ...trace, initialState: recorded },
      "r2",
    );
    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      ok: false,
      code: "initial",
      ...revisions,
      tick: 0,
      inputs: null,
      path,
      missing,
      expected: null,
      actual: null,
    });
  }
});

test("wrong widths and invalid commands fail before the rejected step", () => {
  for (const inputs of [[1], [1, null, 2], [null, false]]) {
    let calls = 0;
    const counted: typeof game = {
      ...game,
      step(previous, frame) {
        calls++;
        return game.step(previous, frame);
      },
    };
    const invalid = { ...trace, steps: [trace.steps[0], { ...trace.steps[1], inputs }] };
    const result = replayTrace(counted, invalid, "r2");
    assert(!result.ok && result.code === "input");
    assert.equal(result.tick, 2);
    assert.deepEqual(result.inputs, inputs);
    assert.equal(result.slot, inputs.length === 2 ? 1 : null);
    assert.match(result.reason, inputs.length === 2 ? /slot 1/ : /2 slots/);
    assert.equal(calls, 1);
  }
});

test("inspection reads the initial state and recorded frames without game rules", () => {
  assert.deepEqual(inspectTick(trace, 0), { tick: 0, inputs: null, expectedState: trace.initialState });
  assert.deepEqual(inspectTick(trace, 1), { tick: 1, ...trace.steps[0] });
  assert.deepEqual(inspectTick(trace, 4), { tick: 4, ...trace.steps[3] });
  for (const tick of [-1, 1.5, 5, NaN, Infinity]) {
    assert.throws(() => inspectTick(trace, tick), { name: "RangeError", message: /0.*4/ });
  }
  assert.throws(() => inspectTick({ ...trace, steps: [] }, 1), { name: "RangeError", message: /0.*0/ });
});

test("replay and inspection reject unsupported versions and malformed steps", () => {
  for (const invalid of [
    { ...trace, version: 2 },
    { ...trace, steps: [{}] },
  ]) {
    assert.throws(() => replayTrace(game, invalid, "r1"), TraceValidationError);
    assert.throws(() => inspectTick(invalid, 0), TraceValidationError);
  }
});

test("a lossy result from edited rules fails before it can enter a JSON diagnostic", () => {
  const invalid = { ...game, step: () => state(1, NaN, 0) };
  assert.throws(() => replayTrace(invalid, trace, "r2"), {
    name: "TraceValidationError",
    path: "$.steps[0].actualState.players[0].score",
  });
});

test("inspection rejects getters on the trace, step array or step without reading them", () => {
  const getter = { enumerable: true, get: () => assert.fail("unexpected getter") };
  for (const value of [
    Object.defineProperty({ ...trace }, "initialState", getter),
    { ...trace, steps: Object.defineProperty([...trace.steps], 0, getter) },
    { ...trace, steps: [Object.defineProperty({ ...trace.steps[0] }, "expectedState", getter)] },
  ]) {
    assert.throws(() => inspectTick(value, 1), TraceValidationError);
  }
});

test("invalid initial rule output identifies the rules and tick even with a hidden JSON hook", () => {
  for (const initial of [
    state(0, NaN, 0),
    Object.defineProperty(game.initial(), "toJSON", { value: () => 42 }),
  ]) {
    assert.throws(() => replayTrace({ ...game, initial: () => initial }, trace, "r2"), {
      name: "TraceValidationError",
      message: /rule output at tick 0/,
    });
  }
});

test("replay reads numeric slots and ticks even when entries is hidden", () => {
  const inputs = Object.defineProperty([1, null], "entries", { value: () => [].entries() });
  const steps = Object.defineProperty([{ inputs, expectedState: state(1, 99, 0) }], "entries", {
    value: () => [].entries(),
  });
  const result = replayTrace(game, { ...trace, steps }, "r2");
  assert(!result.ok && result.code === "divergence");
  assert.equal(result.actual, 1);
});

test("rule output cannot inherit a JSON hook from an array subclass", () => {
  class Altered extends Array<number> {
    toJSON() {
      return [42];
    }
  }
  const rules = { ...game, initial: (): unknown => new Altered(1, 2) };
  assert.throws(
    () => replayTrace(rules, { ...trace, initialState: [1, 2], steps: [] }, "r2"),
    TraceValidationError,
  );
});

test("explicit null overrides the default initial state for ordinary and restored traces", () => {
  const nullable: Game<number | null, number> = {
    ...game,
    initial: () => 2,
    step: () => assert.fail("unexpected step"),
  };
  for (const mode of [{}, { restored: true }]) {
    const recorded = { ...trace, ...mode, initialState: 2, steps: [] };
    assert.deepEqual(replayTrace(nullable, recorded, "r2", null), {
      ok: false,
      code: "initial",
      ...revisions,
      ...mode,
      tick: 0,
      inputs: null,
      path: "$",
      expected: 2,
      actual: null,
    });
    const empty = { ...recorded, initialState: null };
    assert.equal(replayTrace(nullable, empty, "r2", null).ok, true);
    assert.equal(replayTrace(nullable, empty, "r2").ok, !!mode.restored);
    assert.equal(replayTrace(nullable, empty, "r2", undefined).ok, !!mode.restored);
  }
});

test("each unequal state keeps its exact first difference", () => {
  const own = (text: string): unknown => JSON.parse(text);
  const cases: [unknown, unknown, object][] = [
    [0, "0", { path: "$", expected: 0, actual: "0" }],
    [null, {}, { path: "$", expected: null, actual: {} }],
    [[], {}, { path: "$", expected: [], actual: {} }],
    [
      { b: 1, a: { c: 1 } },
      { b: 2, a: { c: 2 } },
      { path: "$.a.c", expected: 1, actual: 2 },
    ],
    [{ a: [1, [2]] }, { a: [1, [3]] }, { path: "$.a[1][0]", expected: 2, actual: 3 }],
    [{ a: 1 }, { b: 1 }, { path: "$.a", expected: 1, actual: null, missing: "actual" }],
    [{ b: 1 }, { a: null, b: 2 }, { path: "$.a", expected: null, actual: null, missing: "expected" }],
    [[1, 2], [1], { path: "$[1]", expected: 2, actual: null, missing: "actual" }],
    [[], [null], { path: "$[0]", expected: null, actual: null, missing: "expected" }],
    [
      own('{"__proto__":1}'),
      own('{"toString":1}'),
      { path: "$.__proto__", expected: 1, actual: null, missing: "actual" },
    ],
    [
      { "odd key": "\ud800" },
      { "odd key": "\ud801" },
      { path: '$["odd key"]', expected: "\ud800", actual: "\ud801" },
    ],
  ];
  for (const [expected, actual, difference] of cases) {
    const rules: Game<unknown, number> = {
      slots: 0,
      tickMs: 1,
      initial: () => expected,
      accepts: (value): value is number => typeof value === "number",
      step: () => actual,
    };
    const recorded = { ...trace, initialState: expected, steps: [{ inputs: [], expectedState: expected }] };
    assert.deepEqual(replayTrace(rules, recorded, "r2"), {
      ok: false,
      code: "divergence",
      tick: 1,
      inputs: [],
      ...revisions,
      ...difference,
    });
    const initial = replayTrace({ ...rules, initial: () => actual }, recorded, "r2");
    assert.deepEqual(initial, {
      ok: false,
      code: "initial",
      tick: 0,
      inputs: null,
      ...revisions,
      ...difference,
    });
  }
});

test("the fast comparison agrees with the ordered search on random JSON values", () => {
  const random = createRandom(7);
  const keys = ["a", "b", "2", "10", "__proto__", "odd key"];
  function value(depth: number): unknown {
    const kind = random.integer(depth > 0 ? 6 : 4);
    if (kind === 0) return null;
    if (kind === 1) return random.integer(2);
    if (kind === 2) return random.pick(["", "0", "\ud800"]);
    if (kind === 3) return random.pick([true, false]);
    const items = Array.from({ length: random.integer(3) }, () => value(depth - 1));
    if (kind === 4) return items;
    return Object.fromEntries(items.map(item => [random.pick(keys), item]));
  }
  let equal = 0;
  for (let run = 0; run < 20_000; run++) {
    const [left, right] = [value(2), value(2)];
    const same = firstDifference(left, right) === undefined;
    assert.equal(sameJson(left, right), same, JSON.stringify([left, right]));
    equal += Number(same);
  }
  assert(equal > 100 && equal < 19_900);
});
