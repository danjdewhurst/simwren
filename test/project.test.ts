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

test("the runner preserves methods and the captured project identity", () => {
  class Settings {
    gameId = "class";
    rulesRevision = "1";
    bots = [() => 1];
    maxTicks = 2;
    limit = 1;
    check(state: number) {
      return state === this.limit ? "reached limit" : undefined;
    }
    done(state: number) {
      return state === this.limit;
    }
  }
  const config = new Settings();
  const project = defineProject(game, config);
  const { result } = project.playtest();
  assert(!result.ok);
  assert.equal(result.code, "assertion");
  assert.equal(result.reason, "reached limit");
  assert.equal(Reflect.set(project, "gameId", "other"), false);
  assert.equal(Reflect.set(project, "rulesRevision", "2"), false);
  config.gameId = "other";
  assert.equal(project.gameId, "class");
  assert.equal(project.playtest().trace.gameId, "class");
});

test("retest stops at the first failed check even if later states recover", () => {
  const { trace } = defineProject(game, settings).playtest();
  const seen: number[] = [];
  const project = defineProject(game, {
    ...settings,
    check(state, tick) {
      seen.push(tick);
      return state === 1 ? "intermediate failure" : undefined;
    },
  });
  assert.throws(() => project.retest(null), TraceValidationError);
  assert.throws(() => project.retest({ ...trace, gameId: "other" }), RangeError);
  assert.deepEqual(project.retest(trace), {
    ok: false,
    code: "assertion",
    tick: 1,
    reason: "intermediate failure",
  });
  assert.deepEqual(seen, [0, 1]);
});

test("retest checks command legality against the new state before each step", () => {
  const { trace } = defineProject(game, settings).playtest();
  let steps = 0;
  const project = defineProject(
    {
      ...game,
      legal: state => state < 2,
      step(state, inputs) {
        steps++;
        return game.step(state, inputs) + 1;
      },
    },
    { ...settings, check: () => undefined },
  );
  const result = project.retest(trace);
  assert(!result.ok && result.code === "input");
  assert.equal(result.tick, 2);
  assert.equal(result.slot, 0);
  assert.equal(steps, 1);
});
