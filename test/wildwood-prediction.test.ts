import assert from "node:assert/strict";
import test from "node:test";
import { game } from "../examples/wildwood/game.ts";
import { createDisplay } from "../examples/wildwood/prediction.ts";

const walk = { x: 0, z: -100, jump: 0, sprint: false };
const initial = game.initial();
const frame = { state: initial, slot: 1, connected: [true, true], tick: 10, ack: 0 };

test("only the local fox predicts and an acknowledged rejection corrects its pose", () => {
  const display = createDisplay();
  display.receive(frame, 0);
  display.input(false, walk, 0);
  assert.deepEqual(display.view(10), initial);
  display.input(1, walk, 10);
  const predicted = display.view(20);
  assert.deepEqual(predicted?.players[0], initial.players[0]);
  assert.equal(predicted?.players[1]?.z, 3.84);
  assert.deepEqual(initial, game.initial());
  display.receive({ ...frame, tick: 11, ack: 1 }, 40);
  assert.deepEqual(display.view(80), initial);
  display.reset();
  assert.equal(display.view(90), undefined);
});

test("remote motion blends between confirmed poses and skips the respawn path", () => {
  const display = createDisplay();
  display.receive(frame, 0);
  const first = game.step(initial, [walk, null]);
  display.receive({ ...frame, state: first, tick: 11 }, 40);
  assert.equal(display.view(60)?.players[0]?.z, 3.92);
  const far = game.initial();
  const player = far.players[0];
  assert(player);
  player.z = -20;
  display.receive({ ...frame, state: far, tick: 12 }, 80);
  assert.equal(display.view(100)?.players[0]?.z, 3.84);
  assert.equal(display.view(120)?.players[0]?.z, -20);
});

test("speculative movement never awards gems and history ends at a win or roster change", () => {
  const display = createDisplay();
  const state = game.initial();
  const player = state.players[0];
  assert(player);
  player.z = 0.85;
  const start = { ...frame, slot: 0, state };
  display.receive(start, 0);
  display.input(1, walk, 0);
  assert(game.step(state, [walk, null]).collected[0]);
  assert.deepEqual(display.view(20)?.collected, initial.collected);
  const won = { ...state, won: true, collected: state.collected.map(() => true), resetIn: 1 };
  display.receive({ ...start, tick: 11, state: won }, 40);
  display.input(2, walk, 40);
  assert.deepEqual(display.view(70), won);
  display.receive({ ...start, tick: 12, state: initial }, 80);
  assert.deepEqual(display.view(100), initial);
  display.input(3, walk, 100);
  display.receive({ ...start, tick: 0, connected: [true, false], state: initial }, 110);
  assert.deepEqual(display.view(150), initial);
});

test("a delayed jump stops at six predicted ticks and needs counters", () => {
  const display = createDisplay();
  const jump = { ...walk, jump: 1 };
  display.receive(frame, 0);
  display.input(1, jump, 0);
  assert.equal(display.view(2000)?.players[1]?.y, display.view(240)?.players[1]?.y);
  assert.equal(display.view(2000)?.players[1]?.motion, "jump");
  display.receive({ ...frame, ack: undefined, tick: 11 }, 2010);
  display.input(2, jump, 2010);
  assert.deepEqual(display.view(2090), initial);
});
