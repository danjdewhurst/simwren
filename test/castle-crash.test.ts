import assert from "node:assert/strict";
import test from "node:test";
import { game, type Move, type State } from "../examples/castle-crash/game.ts";
import { trajectory } from "../examples/castle-crash/shared.ts";
import { acceptsCommand } from "../src/game.ts";

const move: Move = { match: 0, round: 0, aim: 0, power: 65, weapon: 0, turn: 0 };

function advance(state: State, ticks: number) {
  for (let i = 0; i < ticks; i++) state = game.step(state, [null, null]);
  return state;
}

test("Castle Crash checks controls, shot ownership and delayed commands", () => {
  for (const input of [
    null,
    [],
    {},
    { ...move, winner: 0 },
    { ...move, aim: 41 },
    { ...move, aim: -41 },
    { ...move, power: 0.2 },
    { ...move, power: 101 },
    { ...move, power: -1 },
    { ...move, weapon: 4 },
    { ...move, turn: -1 },
    { ...move, match: -1 },
    { ...move, round: 0.1 },
  ]) {
    assert.equal(game.accepts(input), false);
  }
  const state = game.initial();
  assert.deepEqual(game.normalizeInput?.({ ...move, aim: -0 }), move);
  assert.equal(acceptsCommand(game, state, 0, move), true);
  assert.equal(acceptsCommand(game, state, 0, { ...move, match: 1 }), false);
  assert.equal(game.requireFullRoom, true);
  assert.equal(game.cadence?.every, 1);
  assert.equal(acceptsCommand(game, state, 1, move), false);
  const launched = game.step(state, [move, null]);
  const reply = { ...move, turn: 1 };
  assert.equal(acceptsCommand(game, launched, 1, reply), false);
  const next = advance(launched, 99);
  assert.equal(next.view.winner, null);
  assert.equal(next.view.elapsed, 0);
  assert.equal(next.view.bodies.length, state.view.bodies.length);
  assert.equal(acceptsCommand(game, next, 1, reply), true);
  assert.equal(acceptsCommand(game, next, 0, move), false);
  assert.notDeepEqual(next.view.bodies, state.view.bodies);
});

test("Castle Crash previews predict a cluster's centre from both sides", () => {
  for (const turn of [0, 1]) {
    const shot = { ...move, aim: 20, weapon: 2, turn };
    const initial = game.initial();
    const state = { ...initial, view: { ...initial.view, turn } };
    const next = advance(game.step(state, turn ? [null, shot] : [shot, null]), 19);
    const balls = next.view.bodies.filter(body => body.kind === "ball");
    assert.equal(balls.length, 3);
    const [left, middle, right] = balls;
    assert.ok(left && middle && right && right.z - left.z > 2);
    const predicted = trajectory(shot, 0.8);
    for (const key of ["x", "y", "z"] as const) assert.ok(Math.abs(middle[key] - predicted[key]) < 0.1);
  }
});

test("A Castle Crash bomb disappears at detonation and either player can reset after a win", () => {
  const start = game.initial();
  const before = advance(game.step(start, [{ ...move, weapon: 1 }, null]), 33);
  assert.equal(before.view.bodies.at(-1)?.kind, "ball");
  const after = advance(before, 1);
  assert.equal(after.view.bodies.length, start.view.bodies.length);
  const end = advance(after, 65);
  assert.equal(end.view.winner, 0);
  assert.ok(end.view.bodies.some(body => body.kind === "crown" && body.side === 1 && body.y <= -1));
  const reset = { ...move, turn: end.view.turn };
  for (const inputs of [
    [reset, null],
    [null, reset],
  ]) {
    const fresh = game.step(end, inputs);
    assert.deepEqual(fresh.view, { ...start.view, round: 1 });
    assert.equal(acceptsCommand(game, fresh, 0, reset), false);
    assert.equal(acceptsCommand(game, fresh, 0, move), false);
    assert.equal(acceptsCommand(game, fresh, 0, { ...move, round: 1 }), true);
  }
});

test("Castle Crash keeps the joint private and replays its impact after a JSON round trip", () => {
  const state = advance(game.step(game.initial(), [{ ...move, weapon: 3 }, null]), 29);
  assert.deepEqual(Object.keys(game.view(state, 0)).sort(), [
    "bodies",
    "elapsed",
    "match",
    "round",
    "turn",
    "winner",
  ]);
  assert.deepEqual(game.view(state, 0), game.view(state, 1));
  const before = JSON.stringify(state);
  const end = advance(state, 70);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(advance(JSON.parse(before), 70), end);
  assert.equal(end.view.winner, 0);
  const ball = end.view.bodies.at(-2);
  const anchor = end.view.bodies.at(-1);
  assert.ok(ball?.kind === "ball" && anchor?.kind === "anchor");
  assert.ok(Math.hypot(ball.x - anchor.x, ball.y - anchor.y, ball.z - anchor.z) < 1.45);
});
