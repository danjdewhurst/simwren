import assert from "node:assert/strict";
import test from "node:test";
import type { Game } from "../src/game.ts";
import { type RecordedMatch, recordedTrace, recordMatch } from "../src/devtools/recording.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { validateTrace } from "../src/testing/trace.ts";

const game: Game<{ count: number }, number> = {
  slots: 1,
  tickMs: 20,
  initial: () => ({ count: 0 }),
  accepts: (value): value is number => value === 1,
  step: ({ count }, [input]) => ({ count: count + (input ?? 0) }),
};
const project = { gameId: "counter", rulesRevision: "1" };

function opened(recorder: ReturnType<typeof recordMatch>): RecordedMatch {
  const match = recorder.open();
  assert("steps" in match, match.stopped);
  return match;
}

test("a recording is a trace that replays, and an opened copy keeps its ticks", () => {
  const recorder = recordMatch({ count: 0 }, 20);
  const state = { count: 1 };
  recorder.record([1], state);
  // The recorder keeps no reference to the state of the room.
  state.count = 50;
  const first = opened(recorder);
  assert.equal(opened(recorder).id, first.id);
  recorder.record([null], { count: 1 });
  assert.equal(first.steps.length, 1);
  const second = opened(recorder);
  assert.notEqual(second.id, first.id);
  assert.equal(second.startTick, 0);
  assert.equal(second.stopped, undefined);
  const trace = recordedTrace(second, project);
  validateTrace(trace);
  assert.deepEqual(trace, {
    version: 1,
    ...project,
    restored: true,
    initialState: { count: 0 },
    steps: [
      { inputs: [1], expectedState: { count: 1 } },
      { inputs: [null], expectedState: { count: 1 } },
    ],
  });
  assert.equal(replayTrace(game, trace, "1").ok, true);
});

test("a match over the tick limit keeps its latest ticks and still replays", () => {
  const recorder = recordMatch({ count: 0 }, 20, { ticks: 3 });
  for (let count = 1; count <= 3; count++) recorder.record([1], { count });
  assert.equal(opened(recorder).startTick, 0);
  for (let count = 4; count <= 10; count++) recorder.record([1], { count });
  const match = opened(recorder);
  assert.equal(match.startTick, 7);
  assert.equal(match.initialState, '{"count":7}');
  assert.deepEqual(
    match.steps.map(step => step.state),
    [8, 9, 10].map(count => `{"count":${count}}`),
  );
  const result = replayTrace(game, recordedTrace(match, project), "1");
  assert(result.ok);
  assert.equal(result.ticks, 3);
});

test("the byte limit holds as states change size and counts two bytes for text outside ASCII", () => {
  const bytes = 5000;
  const used = (match: RecordedMatch) =>
    [match.initialState, ...match.steps.flatMap(step => [step.inputs, step.state])]
      .map(text => (/^[\x20-\x7e]*$/.test(text) ? text.length : text.length * 2))
      .reduce((a, b) => a + b, 0) +
    match.steps.length * 100;
  for (const letter of ["a", "\u{1f426}"]) {
    const recorder = recordMatch("", 20, { bytes });
    for (let tick = 1; tick <= 200; tick++) {
      const state = letter.repeat((tick * 37) % 300);
      recorder.record([null], state);
      const match = opened(recorder);
      assert(used(match) <= bytes, `${used(match)} bytes at tick ${tick}`);
      assert.equal(match.startTick + match.steps.length, tick);
      assert.equal(match.steps.at(-1)?.state, JSON.stringify(state));
    }
    // The limit is in use: one more step would not fit.
    assert(used(opened(recorder)) > bytes - 1500);
    // A state over the whole limit ends the recording and keeps the earlier ticks.
    const before = opened(recorder).steps.length;
    recorder.record([null], "a".repeat(bytes));
    recorder.record([null], "a");
    const match = opened(recorder);
    assert.equal(match.steps.length, before);
    assert.equal(match.stopped, "The state of match tick 201 is too large to record.");
  }
});

test("recording may take a tenth of the tick time and survives one stall", () => {
  let time = 0;
  let cost = 0;
  let reads = 0;
  // The recorder reads the clock once before and once after its work.
  const now = () => {
    if (reads++ % 2) time += cost;
    return time;
  };
  const recorder = recordMatch(0, 20, { now });
  const record = (ticks: number) => {
    for (let i = 0; i < ticks; i++) recorder.record([null], 0);
  };
  cost = 2;
  record(1000);
  cost = 200;
  record(1);
  cost = 1;
  record(300);
  assert.equal(opened(recorder).stopped, undefined);
  assert.equal(opened(recorder).steps.length, 1301);
  // 12 ms of a 20 ms tick is too much. The allowance of 250 ms covers 25 ticks.
  cost = 12;
  record(100);
  const match = opened(recorder);
  assert.equal(match.steps.length, 1326);
  assert.match(match.stopped ?? "", /took too much of the tick time, so it stopped after match tick 1326/);
});

test("the initial state counts towards the byte and time limits", () => {
  // The JSON text has two quotes.
  const fits = recordMatch("a".repeat(98), 20, { bytes: 100 });
  assert.equal(opened(fits).initialState.length, 100);
  const large = recordMatch("a".repeat(99), 20, { bytes: 100 });
  large.record([null], "a");
  assert.deepEqual(large.open(), { stopped: "The initial state is too large to record." });

  const recorder = (cost: number) => {
    let time = 0;
    let reads = 0;
    // The initial state costs `cost` ms and each step 12 ms.
    return recordMatch(0, 20, {
      now: () => {
        if (reads++ % 2) time += reads === 2 ? cost : 12;
        return time;
      },
    });
  };
  const slow = recorder(251);
  slow.record([null], 0);
  assert.equal(opened(slow).steps.length, 0);
  assert.match(opened(slow).stopped ?? "", /stopped after match tick 0 /);
  // The initial state leaves 45 ms. Each step takes 10 ms more than its share, and the fifth is too much.
  const partly = recorder(205);
  for (let i = 0; i < 10; i++) partly.record([null], 0);
  assert.equal(opened(partly).steps.length, 5);
});

test("a value that JSON cannot store ends the recording without an error", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const hostile = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("private detail");
      },
    },
  );
  for (const [inputs, state, reason] of [
    [[1], { x: [1, NaN] }, /^The state of match tick 2 cannot be recorded at \$\.x\[1\]: .* numbers\.$/],
    [[1], { x: -0 }, /^The state of match tick 2 cannot be recorded at \$\.x: use 0/],
    [[1], circular, /circular reference/],
    [[1], hostile, /^The state of match tick 2 cannot be recorded\.$/],
    [[undefined], { x: 1 }, /^The input frame of match tick 2 cannot be recorded at \$\[0\]: /],
  ] as const) {
    const recorder = recordMatch({ x: 0 }, 20);
    recorder.record([1], { x: 1 });
    recorder.record(inputs, state);
    recorder.record([1], { x: 3 });
    const match = opened(recorder);
    assert.equal(match.steps.length, 1);
    assert.match(match.stopped ?? "", reason);
  }
  const recorder = recordMatch({ at: new Date(0) }, 20);
  recorder.record([1], { x: 1 });
  const match = recorder.open();
  assert(!("steps" in match));
  assert.match(match.stopped, /^The initial state cannot be recorded at \$\.at: /);
});
