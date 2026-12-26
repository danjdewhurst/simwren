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
  // A target on the ray now, but without a pose for the rendered tick, is not a fallback.
  const present = { ...move(now, 0), history: [] };
  assert.equal(duel.step(present, [null, fire(1, -1)]).hits.length, 1);
  assert.deepEqual(duel.step(present, [null, shot]).hits, []);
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
  state = duel.step(state, [null, null]);
  state = duel.step(state, [null, fire(14, -1)]);
  assert.equal(state.fighters[1]?.rewindDelay, 4);
});

test("a gallery round uses published poses, delayed commands and the display clock", () => {
  const gallery = createCombat({
    ...options,
    fighters: [...options.fighters, ...options.fighters.slice(0, 1)],
  });
  const display = createPredictor<number, Fire>({ tickMs: 50, blend: (a, b, t) => a + (b - a) * t });
  // Targets cross the lane once. The player scores for a hit on the first and loses for a hit on the second.
  const round = {
    ...gallery,
    initial() {
      const initial = move(gallery.initial(), -3);
      const decoy = initial.fighters[2];
      assert.ok(decoy);
      decoy.center = { x: 4, y: 6, z: 0 };
      return { ...initial, score: 0 };
    },
    step(state: CombatState & { score: number }, inputs: readonly (Fire | null)[]) {
      const result = gallery.step(state, inputs);
      const score = state.score + result.hits.reduce((sum, hit) => sum + (hit.target === 0 ? 1 : -1), 0);
      return { ...move(result, 6 * result.tick - 3), score };
    },
  };
  let state = round.initial();
  const recorder = createTraceRecorder<typeof state, Fire>("gallery", "1", state);
  for (let tick = 0; tick < 2; tick++) {
    const target = state.fighters[0];
    assert.ok(target);
    display.receive({ tick, slot: 1, connected: [true, true, true], state: target.center.y }, tick * 50);
    state = round.step(state, [null, null, null]);
    recorder.record([null, null, null], state);
  }
  assert.equal(display.view(75), 0);
  const { tick, aheadTicks } = display.stats();
  const frame = [null, { ...fire(tick, -1), renderTick: tick + aheadTicks }, null];
  assert.equal(state.tick, tick + 1);
  state = round.step(state, frame);
  recorder.record(frame, state);
  assert.equal(state.score, 1);
  assert.ok(replayTrace(round, recorder.snapshot(), "1").ok);
});

test("interpolation preserves stationary cover ties", () => {
  const center = { x: 5.7, y: 0, z: 0 };
  const fighters = game.initial().fighters;
  const target = fighters[0];
  assert.ok(target);
  target.center = center;
  const covered = createCombat({ ...options, fighters, cover: [{ center, half: target.half, layer: 1 }] });
  const state = covered.step(covered.initial(), [null, null]);
  assert.deepEqual(covered.step(state, [null, { ...shot, renderTick: 0.13 }]).hits, []);
});

test("the exact fractional cutoff survives subtraction and stale delay cannot exceed it", () => {
  const small = createCombat({ ...options, tickMs: 100, rewindMs: 10 });
  const state = { ...small.initial(), tick: 2 };
  const command = { ...fire(2, -1), renderTick: 1.9 };
  assert.ok(acceptsCommand(small, state, 1, command));
  assert.ok(!acceptsCommand(small, state, 1, { ...command, renderTick: 1.899 }));
  const shooter = state.fighters[1];
  assert.ok(shooter);
  shooter.rewindDelay = 5;
  assert.equal(small.step(state, [null, command]).fighters[1]?.rewindDelay, 0.1);
  assert.equal(
    createCombat({ ...options, fighters: state.fighters }).initial().fighters[1]?.rewindDelay,
    undefined,
  );
  shooter.generation = Infinity;
  assert.throws(() => createCombat({ ...options, fighters: state.fighters }), RangeError);
  shooter.generation = -0;
  assert.equal(createCombat({ ...options, fighters: state.fighters }).initial().fighters[1]?.generation, 0);
});

test("fractional claims match display interpolation at cover and at the cutoff", () => {
  const fighters = game.initial().fighters;
  const target = fighters[0];
  assert.ok(target);
  target.center.x = 11;
  target.generation = undefined;
  const covered = createCombat({
    ...options,
    fighters,
    tickMs: 100,
    rewindMs: 70,
    cover: [{ center: { x: 4, y: 0, z: 0 }, half: target.half, layer: 1 }],
  });
  const initial = covered.initial();
  createTraceRecorder("cover", "1", initial);
  const state = covered.step(initial, [null, null]);
  const moving = state.fighters[0];
  assert.ok(moving);
  moving.center = { ...moving.center, x: 1 };
  assert.ok(acceptsCommand(covered, state, 1, { ...shot, renderTick: 0.3 }));
  assert.deepEqual(covered.step(state, [null, { ...shot, renderTick: 0.7 }]).hits, []);
});
