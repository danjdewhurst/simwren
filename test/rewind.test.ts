import assert from "node:assert/strict";
import test from "node:test";
import { fire, game } from "../examples/combat/game.ts";
import { type CombatState, createCombat, type Fire } from "../src/combat.ts";
import { acceptsCommand } from "../src/game.ts";
import { createPredictor } from "../src/predict.ts";
import { createMatch } from "../src/server/match.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";

const options = { fighters: game.initial().fighters, tickMs: 50, maxDelay: 2, rewindMs: 250 };
const duel = createCombat(options);
const shot = { ...fire(1, -1), renderTick: 0.5 };
function move(state: CombatState, y: number) {
  return {
    ...state,
    fighters: state.fighters.map((f, i) => (i === 0 ? { ...f, center: { ...f.center, y } } : f)),
  };
}
const start = move(duel.initial(), -3);
const now = move(duel.step(start, [null, null]), 3);

test("a delayed ray hits the interpolated target once, including after a JSON restore", () => {
  const room = createMatch(duel, undefined, false, {
    tick: 1,
    state: JSON.parse(JSON.stringify(now)) as CombatState,
  });
  room.queue(1, shot);
  room.queue(1, shot);
  room.advance();
  assert.deepEqual(room.state.hits, [{ owner: 1, target: 0, damage: 5, kind: "hitscan" }]);
  assert.equal(room.state.fighters[0]?.health, 5);
  assert.equal(room.state.fighters[0]?.center.y, 3);
  assert.equal(duel.step(now, [null, fire(1, -1)]).hits.length, 0);
  const trace = createTraceRecorder<CombatState, Fire>("range", "2", now, { restored: true });
  trace.record([null, shot], room.state);
  assert.ok(replayTrace(duel, JSON.parse(JSON.stringify(trace.snapshot())), "2").ok);
});

test("current cover, death, missing samples and slot reuse prevent historical hits", () => {
  for (const state of [
    { ...now, cover: [{ center: { x: 4, y: 0, z: 0 }, half: { x: 1, y: 1, z: 1 }, layer: 1 }] },
    { ...now, history: [] },
    ...[{ health: 0 }, { generation: 1 }].map(change => ({
      ...now,
      fighters: now.fighters.map((f, i) => (i ? f : { ...f, ...change })),
    })),
  ])
    assert.deepEqual(duel.step(state, [null, shot]).hits, []);
});

test("rewind is opt-in, bounded and restricted to hitscan", () => {
  for (const rewindMs of [-1, 0.1, 251, NaN])
    assert.throws(() => createCombat({ ...options, rewindMs }), RangeError);
  assert.equal(game.accepts(shot), false);
  for (const renderTick of [NaN, Infinity, -1, 1.1, "1", null])
    assert.ok(!duel.accepts({ ...shot, renderTick }));
  assert.ok(!acceptsCommand(duel, now, 0, shot));
  let state = now;
  while (state.tick < 10) state = duel.step(state, [null, null]);
  assert.equal(state.history?.length, 5);
  assert.ok(!acceptsCommand(duel, state, 1, { ...fire(10, -1), renderTick: 4.99 }));
  state = duel.step(state, [null, { ...fire(10, -1), renderTick: 5 }]);
  state = duel.step(state, [null, null]);
  state = duel.step(state, [null, { ...fire(12, -1), renderTick: 12 }]);
  assert.equal(state.fighters[1]?.rewindDelay, 4.5);
});

test("a gallery shot uses the display clock and reaches the live target beyond a decoy", () => {
  const gallery = createCombat({
    ...options,
    fighters: [...options.fighters, ...options.fighters.slice(0, 1)],
  });
  const display = createPredictor<number, Fire>({ tickMs: 50, blend: (a, b, t) => a + (b - a) * t });
  let state = gallery.initial();
  for (const [tick, y] of [-3, 3].entries()) {
    state = move(state, y);
    const decoy = state.fighters[2];
    assert.ok(decoy);
    state.fighters[2] = { ...decoy, center: { x: 4, y: 6, z: 0 } };
    display.receive({ tick, slot: 1, connected: [true, true, true], state: y }, tick * 50);
    if (!tick) state = gallery.step(state, [null, null, null]);
  }
  assert.equal(display.view(75), 0);
  const { tick, aheadTicks } = display.stats();
  const result = gallery.step(state, [null, { ...fire(tick, -1), renderTick: tick + aheadTicks }, null]);
  assert.equal(result.hits[0]?.target, 0);
});
