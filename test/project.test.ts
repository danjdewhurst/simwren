import assert from "node:assert/strict";
import test from "node:test";
import type { Game, PrivateGame } from "../src/game.ts";
import { defineProject } from "../src/project.ts";
import { TraceValidationError } from "../src/testing/trace.ts";

const game: Game<number, number> = {
  slots: 1,
  tickMs: 100,
  initial: () => 0,
  accepts: (input): input is number => input === 1,
  step: (state, inputs) => state + (inputs[0] ?? 0),
};
const settings = {
  gameId: "counter",
  rulesRevision: "1",
  bots: [() => 1],
  maxTicks: 2,
  done: (state: number) => state === 2,
};

test("a project checks every tick and keeps the initial state that the bots received", () => {
  let initializations = 0;
  const project = defineProject({ ...game, initial: () => initializations++ }, settings);
  const { trace, result, summary } = project.playtest();
  assert.equal(trace.initialState, 0);
  assert.equal(result.state, 2);
  assert(result.ok);
  assert.equal(summary.repeatable, false);
  assert.equal(summary.ok, false);
  assert.equal(initializations, 2);
  assert.throws(() => project.replay({ ...trace, gameId: "other" }), RangeError);
  assert.throws(() => project.replay(null), TraceValidationError);
});

test("project bots see their own typed view, reports stay separate from private traces", () => {
  const privateGame: PrivateGame<number, number, string> = {
    ...game,
    view: state => (state ? "one" : "zero"),
  };
  const seen: string[] = [];
  const project = defineProject(privateGame, {
    ...settings,
    bots: [
      view => {
        seen.push(view);
        return 1;
      },
    ],
    report: state => ({ score: state }),
  });
  const { summary, trace } = project.playtest();
  assert.deepEqual(seen, ["zero", "one"]);
  assert.deepEqual(summary, {
    ok: true,
    gameId: "counter",
    ticks: 2,
    repeatable: true,
    report: { score: 2 },
  });
  assert(project.replay(trace).ok);
  assert.throws(
    () => defineProject(game, { ...settings, report: () => ({ bad: Infinity }) }).playtest(),
    TraceValidationError,
  );
});

test("project failures preserve the runner tick and do not call the success report", () => {
  assert.throws(() => defineProject(game, { ...settings, gameId: " " }), TypeError);
  assert.throws(() => defineProject(game, { ...settings, rulesRevision: "" }), TypeError);
  const project = defineProject(game, {
    ...settings,
    check: state => (state === 1 ? "unexpected score" : undefined),
    report: () => assert.fail(),
  });
  const { result, summary, trace } = project.playtest();
  assert(!result.ok);
  assert.equal(result.tick, 1);
  assert.equal(result.code, "assertion");
  assert.equal(trace.steps.length, 1);
  assert.equal(summary.ok, false);
  assert.equal(summary.repeatable, true);
});
