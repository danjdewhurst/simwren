import { createTraceRecorder } from "../src/testing/trace.ts";
import { replayTrace } from "../src/testing/replay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { type Game, simulate } from "../src/game.ts";
import { createMatch } from "../src/server/match.ts";
import { game, type Field } from "../examples/seed-dash/game.ts";
import { taps, type PointerCommand } from "../examples/seed-dash/motion.ts";
import { trigger, fire, game as combat } from "../examples/combat/game.ts";

const dash: Game<Field, PointerCommand> = {
  slots: game.slots,
  tickMs: game.tickMs,
  initial: game.initial,
  accepts: (x): x is PointerCommand =>
    !!x &&
    typeof x === "object" &&
    Object.keys(x).length === 3 &&
    "x" in x &&
    "y" in x &&
    game.accepts({ x: x.x, y: x.y }) &&
    "button" in x &&
    typeof x.button === "string" &&
    ["press", "release", "move"].includes(x.button),
  legal: (_, __, x) => x.x > 0,
  normalizeInput: c => ({ ...c, x: c.x + 0, y: c.y + 0 }),
  batch: taps,
  step: (state, inputs) =>
    game.step(
      state,
      inputs.map(c => c && { x: c.x, y: c.y }),
    ),
};
test("a tap survives release and motion, consumes one step and replays each frame", () => {
  const frames: (readonly (PointerCommand | null)[])[] = [];
  const match = createMatch(dash, () => ({
    record(inputs) {
      frames.push(inputs);
    },
    finish() {},
  }));
  const press = { x: 6, y: 4, button: "press" };
  match.queue(0, null);
  match.queue(0, { ...press, x: 0 });
  match.queue(0, press);
  match.queue(0, { ...press, button: "release" });
  match.queue(0, { ...press, x: 4 });
  for (let i = 0; i < 100; i++) match.queue(0, { ...press, x: 1, button: "move" });
  match.advance();
  assert.deepEqual(frames[0], [press, null]);
  assert.equal(match.state.birds[0]?.x, 2);
  assert.deepEqual(simulate(dash, frames), match.state);
  for (let i = 0; i < taps.limit; i++) match.queue(0, "invalid");
  match.queue(0, press);
  match.queue(1, press);
  match.clear(1);
  match.advance();
  assert.deepEqual(frames[1], [null, null]);
  assert.deepEqual(simulate(dash, frames), match.state);
  assert.throws(() => createMatch({ ...dash, batch: { ...taps, limit: 65 } }), RangeError);
  const bad = createMatch({
    ...dash,
    batch: { ...taps, select: () => ({ ...press, button: "press" as const, x: 0 }) },
  });
  bad.queue(0, press);
  bad.advance();
  assert.deepEqual(bad.state, game.step(game.initial(), [null, null]));
});
test("combat takes one shot at press aim and drops release-only batches", () => {
  type Command = Parameters<typeof trigger.select>[0][number];
  const rules: Game<ReturnType<typeof combat.initial>, Command> = {
    slots: 2,
    tickMs: 50,
    initial: combat.initial,
    batch: trigger,
    normalizeInput: c => ({
      ...c,
      tick: c.tick + 0,
      aim: { x: c.aim.x + 0, y: c.aim.y + 0, z: c.aim.z + 0 },
    }),
    accepts: (x): x is Command =>
      !!x &&
      typeof x === "object" &&
      Object.keys(x).length === 3 &&
      "pressed" in x &&
      typeof x.pressed === "boolean" &&
      "tick" in x &&
      "aim" in x &&
      combat.accepts({ tick: x.tick, aim: x.aim }),
    legal: (s, i, c) => !c.pressed || !!combat.legal?.(s, i, c),
    step: (s, inputs) =>
      combat.step(
        s,
        inputs.map(c => (c?.pressed ? { tick: c.tick, aim: c.aim } : null)),
      ),
  };
  const match = createMatch(rules);
  match.queue(0, { ...fire(0, 1), pressed: true });
  match.queue(0, { ...fire(0, -1), pressed: false });
  match.advance();
  assert.deepEqual(match.state, combat.step(combat.initial(), [fire(0, 1), null]));
  match.queue(0, { ...fire(1, -1), pressed: false });
  const before = match.state;
  match.advance();
  assert.deepEqual(match.state, combat.step(before, [null, null]));
});

test("fresh selections normalize before simulation and JSON replay", () => {
  class Policy {
    limit = 1;
    #value = -0;
    select() {
      return this.#value;
    }
  }
  const batch = new Policy();
  const rules: Game<number, number> = {
    slots: 1,
    tickMs: 20,
    initial: () => 0,
    batch,
    accepts: (x): x is number => typeof x === "number" && Number.isSafeInteger(x),
    normalizeInput: x => x + 0,
    step: (_, inputs) => (Object.is(inputs[0], -0) ? 1 : 2),
  };
  const trace = createTraceRecorder<number, number>("signed", "r1", 0);
  const match = createMatch(rules, () => ({ record: trace.record, finish() {} }));
  batch.limit = 0;
  match.queue(0, 1);
  match.advance();
  assert.equal(match.state, 2);
  const decoded = JSON.parse(JSON.stringify(trace.snapshot()));
  assert.deepEqual(decoded.steps[0].inputs, [0]);
  assert(replayTrace(rules, decoded, "r1").ok);
});
