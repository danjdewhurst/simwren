import { test } from "node:test";
import assert from "node:assert/strict";
import { simulate } from "../src/game.ts";
import { game, goal } from "../examples/seed-dash/game.ts";

test("replay reaches the same score without changing the initial field", () => {
  const field = game.initial();
  const frames = [[field.seed, null], ...Array.from({ length: 4 }, () => [null, null])];
  const final = simulate(game, frames);
  assert.deepEqual(
    final.birds.map(b => b.score),
    [1, 0],
  );
  assert.deepEqual(simulate(game, frames), final);
  assert(frames[0]);
  game.step(field, frames[0]);
  assert.deepEqual(field, game.initial());
});

test("only valid commands with the correct number of slots can replay", () => {
  for (const input of [null, false, [], { x: 1.5, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0, slot: 1 }]) {
    assert.equal(game.accepts(input), false);
  }
  assert.throws(() => simulate(game, [[null]]), /Invalid input/);
  assert.throws(() => simulate(game, [[null, { x: 13, y: 0 }]]), /Invalid input/);
});

test("a tie at the goal extends play, then the winner gets three seconds", () => {
  let state = game.initial();
  for (const b of state.birds) b.score = goal - 1;
  for (let i = 0; i < 5; i++) state = game.step(state, [state.seed, state.seed]);
  assert.equal(state.winner, null);
  assert.deepEqual(
    state.birds.map(b => b.score),
    [goal, goal],
  );
  for (let i = 0; i < 20 && state.winner === null; i++) state = game.step(state, [null, state.seed]);
  assert.equal(state.winner, 1);
  assert.equal(state.resetIn * game.tickMs, 3000);
  for (let i = 0; i < 24; i++) state = game.step(state, [null, null]);
  assert.deepEqual(state, game.initial());
});
