import assert from "node:assert/strict";
import { test } from "node:test";
import { game, type Move, type State } from "../examples/echo-valley/game.ts";
import { carry, pushOnTrack, shuttle, triggered } from "../src/dynamics3d.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

const forward = { x: 0, z: -100, sprint: true };
const right = { x: 100, z: 0, sprint: true };
const left = { x: -100, z: 0, sprint: true };

test("Echo Valley rejects extra fields and unbounded or incomplete moves", () => {
  assert.ok(game.accepts(forward));
  assert.deepEqual(game.normalizeInput?.({ ...forward, x: -0 }), forward);
  for (const value of [
    null,
    [],
    {},
    { ...forward, open: true },
    { ...forward, x: -101 },
    { ...forward, z: 0.1 },
    { ...forward, sprint: 1 },
  ])
    assert.equal(game.accepts(value), false);
});

test("a tracked block respects people in its path and simultaneous pushes", () => {
  const block = { x: 0, z: 0, top: 1.36, width: 1.36, depth: 1.36 };
  const pusher = { point: { x: -1, y: 0, z: 0 }, dx: 0.25, dz: 0 };
  const helper = { ...pusher, dx: 0.125 };
  const blocker = { ...pusher, point: { x: 1.125, y: 0, z: 0 } };
  assert.equal(pushOnTrack(block, "x", 5, [helper, pusher]), 0.25);
  assert.equal(pushOnTrack(block, "x", 5, [pusher, blocker]), 0.125);
  assert.equal(pushOnTrack(block, "x", 5, [blocker, pusher]), 0.125);
  assert.equal(pushOnTrack(block, "x", 0.125, [pusher]), 0.125);
  assert.equal(pushOnTrack(block, "x", 5, [{ ...pusher, point: { ...pusher.point, z: 1 } }]), 0);
});

test("lift reverses and carries only riders, triggers account for height", () => {
  assert.deepEqual(
    Array.from({ length: 7 }, (_, tick) => shuttle(1, 3, tick, 2, 1)),
    [1, 1, 2, 3, 3, 2, 1],
  );
  assert.throws(() => shuttle(0, 3, 0, 0, 1), RangeError);
  const deck = { x: 0, z: 0, width: 2, depth: 2, top: 2 };
  const rider = { x: 0, y: 2, z: 0 };
  const below = { ...rider, y: 0 };
  assert.deepEqual(carry(rider, deck, 1), { ...rider, y: 1 });
  assert.deepEqual(carry(below, deck, 1), below);
  assert.equal(triggered(below, rider, 1), false);
  assert.equal(triggered(below, rider, 2), true);
});

test("player one opens the door for player two at the barrier", () => {
  const initial = game.initial();
  let state = initial;
  for (let tick = 0; tick < 55; tick++) state = game.step(state, [null, forward]);
  assert.equal(state.open, false);
  assert.equal(state.players[1]?.z, 0.75);
  for (let tick = 0; tick < 35; tick++) state = game.step(state, [forward, forward]);
  assert.equal(state.open, true);
  assert.deepEqual(state.crate, state.plate);
  const second = state.players[1];
  assert.ok(second && second.z < 0);
  for (let tick = 90; tick < 186; tick++) state = game.step(state, [null, forward]);
  assert.equal(state.players[1]?.y, 3);
  for (let tick = 0; tick < 16; tick++) state = game.step(state, [null, left]);
  for (let tick = 0; tick < 25 && state.level === 0; tick++) state = game.step(state, [null, forward]);
  assert.equal(state.level, 1);
  assert.deepEqual(state.players, initial.players);
  assert.deepEqual(initial, game.initial());
});

test("solo rescue trace replays both levels, lift rides and the six second reset", () => {
  let state = game.initial();
  const trace = createTraceRecorder<State, Move>("echo-valley", "1", state);
  function step(move: Move | null, count: number) {
    for (let i = 0; i < count; i++) {
      const inputs = [move, null];
      state = game.step(state, inputs);
      trace.record(inputs, state);
    }
  }
  for (const level of [0, 1]) {
    assert.equal(state.level, level);
    assert.equal(state.open, false);
    assert.equal(state.tick, 0);
    if (level === 1) step(right, 16);
    step(forward, 30);
    assert.equal(state.open, true);
    step(level === 0 ? right : left, level === 0 ? 12 : 24);
    step(forward, 165 - state.tick);
    assert.equal(state.players[0]?.y, 1.5);
    assert.equal(state.lift.y, 1.5);
    step(forward, 21);
    assert.equal(state.players[0]?.y, 3);
    step(level === 0 ? left : right, level === 0 ? 20 : 24);
    step(forward, 20);
  }
  assert.equal(state.won, true);
  assert(state.players.every(player => player.motion === "idle"));
  step(null, 119);
  assert.equal(state.resetIn, 1);
  step(null, 1);
  assert.deepEqual(state, game.initial());
  const replay = replayTrace(game, JSON.parse(JSON.stringify(trace.snapshot())), "1");
  assert.equal(replay.ok, true);
});

test("a diagonal departure and contact at the side cannot push the crate", () => {
  const state = game.initial();
  const first = state.players[0];
  assert(first);
  state.players[0] = { ...first, x: 0, z: 8.25 };
  assert.equal(game.step(state, [{ x: 71, z: -71, sprint: true }, null]).crate.z, 7);
  state.players[0] = { ...first, x: 0.11999999999999991, z: 7 };
  assert.equal(game.step(state, [null, null]).crate.z, 7);
  assert.equal(game.step(state, [forward, null]).crate.z, 7);
  state.players[0] = { ...first, x: 0.18, z: 8.25 };
  assert(game.step(state, [{ x: -71, z: -71, sprint: true }, null]).crate.z < 7);
});
