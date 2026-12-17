import { createMatch } from "../src/server/match.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { game, type Move, type State } from "../examples/wildwood/game.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

const run = { x: 0, z: -100, sprint: true, jump: 0 };

test("Wildwood accepts bounded directions and rejects client claims", () => {
  assert.ok(game.accepts({ ...run, x: 100 }));
  for (const command of [
    null,
    [],
    {},
    { ...run, z: -101 },
    { ...run, x: 0.5 },
    { ...run, jump: true },
    { ...run, jump: -1 },
    { ...run, sprint: null },
    { ...run, won: true },
    { ...run, slot: 1 },
  ]) {
    assert.equal(game.accepts(command), false);
  }
  assert.deepEqual(game.normalizeInput?.({ ...run, x: -0 }), run);
});

test("solo course trace climbs the stairs, clears the gap, wins and resets after five seconds", () => {
  let state = game.initial();
  const recorder = createTraceRecorder<State, Move>("wildwood", "1", state);
  for (let i = 0; i < 110 && !state.won; i++) {
    const inputs = [{ ...run, jump: i === 77 ? 1 : 0 }, null];
    state = game.step(state, inputs);
    recorder.record(inputs, state);
    if (i === 76) {
      assert.equal(state.players[0]?.motion, "run");
      assert.equal(state.players[0]?.y, 2);
      assert.deepEqual(state.collected, [true, true, true, true, false]);
    }
    if (i === 81) assert.equal(state.players[0]?.motion, "jump");
  }
  assert.ok(state.won);
  assert.equal(state.players[0]?.grounded, true);
  assert.deepEqual(state.collected, [true, true, true, true, true]);
  for (let i = 0; i < 125; i++) {
    assert.ok(state.won);
    const inputs = [run, null];
    state = game.step(state, inputs);
    recorder.record(inputs, state);
  }
  assert.deepEqual(state, game.initial());
  const trace = JSON.parse(JSON.stringify(recorder.snapshot()));
  assert.equal(replayTrace(game, trace, "1").ok, true);
});

test("both players share gems and only the player who misses the jump respawns", () => {
  const initial = game.initial();
  let state = initial;
  for (let i = 0; i < 14; i++) {
    state = game.step(state, [null, i < 5 ? { ...run, x: -100, z: 0 } : run]);
  }
  assert.equal(state.collected[0], false);
  for (let i = 0; i < 5; i++) state = game.step(state, [null, run]);
  assert.equal(state.collected[0], true);
  const second = state.players[1];
  assert.ok(second);
  for (let i = 0; i < 110; i++) {
    state = game.step(state, [run, null]);
    if (i > 80 && state.players[0]?.z === 4) break;
  }
  assert.deepEqual(state.players[0], initial.players[0]);
  assert.deepEqual(state.players[1], { ...second, motion: "idle" });
  assert.deepEqual(state.collected, [true, true, true, true, false]);
  assert.deepEqual(initial, game.initial());
});

test("a walk faces the direction of travel and stops at a tree", () => {
  let state = game.initial();
  const walk = { ...run, z: 100, sprint: false };
  for (let i = 0; i < 6; i++) state = game.step(state, [walk, null]);
  assert.equal(state.players[0]?.motion, "walk");
  for (let i = 0; i < 40; i++) state = game.step(state, [{ ...walk, x: 100, z: 0 }, null]);
  const player = state.players[0];
  assert.ok(player);
  assert.equal(player.motion, "idle");
  assert.equal(player.yaw, Math.PI / 2);
  assert.ok(Math.abs(player.x - 4.33) < 1e-6);
});

test("a held jump survives a missing frame and respawn until release", () => {
  const held = { ...run, z: 0, jump: 1 };
  let state = game.initial();
  for (let i = 0; i < 22; i++) state = game.step(state, [held, null]);
  state = game.step(state, [null, null]);
  state = game.step(state, [held, null]);
  assert(state.players[0]?.grounded);
  const player = state.players[0];
  assert(player);
  state.players[0] = { ...player, x: 20, y: -5, grounded: false };
  state = game.step(state, [held, null]);
  state = game.step(state, [held, null]);
  assert(state.players[0]?.grounded);
  state = game.step(state, [{ ...held, jump: 0 }, null]);
  assert.equal(game.step(state, [{ ...held, jump: 2 }, null]).players[0]?.motion, "jump");
});

test("a new jump survives a release replaced in the same tick", () => {
  const room = createMatch<State, Move, State>(game);
  const idle = { ...run, z: 0 };
  for (let i = 0; i < 22; i++) {
    room.queue(0, { ...idle, jump: 1 });
    room.advance();
  }
  room.advance();
  room.queue(0, idle);
  room.queue(0, { ...idle, jump: 2 });
  room.advance();
  assert.equal(room.snapshot(0, [true, false]).state.players[0]?.motion, "jump");
});
