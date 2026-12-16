import assert from "node:assert/strict";
import test from "node:test";
import { acceptsCommand } from "simwren";
import { game, type Move } from "./game.ts";

function point(direction: Move["direction"], stage = 0): Move {
  return { match: "offline", stage, direction };
}

test("wrong choices persist until corrected and one keeper cannot score", () => {
  const initial = game.initial();
  const solo = game.step(initial, [point("north"), null]);
  assert.equal(solo.score, 0);
  assert.deepEqual(initial.choices, [null, null]);
  const wrong = game.step(solo, [null, point("west")]);
  assert.equal(wrong.score, 0);
  assert.deepEqual(game.step(wrong, [null, null]).choices, ["north", "west"]);
  const next = game.step(wrong, [null, point("east")]);
  assert.equal(next.score, 1);
  assert.deepEqual(next.choices, [null, null]);
  assert.deepEqual(next.targets, ["south", "west"]);
});

test("stale stages and old rosters cannot supply even the right direction", () => {
  const one = game.step(game.initial(), [point("north"), point("east")]);
  const stale = point("south");
  assert.equal(acceptsCommand(game, one, 0, stale), false);
  const waiting = game.step(one, [stale, point("west", 1)]);
  assert.deepEqual(waiting.choices, [null, "west"]);
  const reset = { ...game.initial(), match: "new" };
  assert.deepEqual(game.step(reset, [point("north"), point("east")]), reset);
  assert.equal(acceptsCommand(game, one, 2, point("south", 1)), false);
  assert.equal(game.accepts({ ...point("north"), score: 3 }), false);
  assert.equal(game.accepts({ ...point("north"), direction: "up" }), false);
});

test("every pair lights exactly one beacon and victory ends play", () => {
  const start = game.initial();
  assert.deepEqual(start.targets, ["north", "east"]);
  const one = game.step(start, [point("north"), point("east")]);
  const two = game.step(one, [point("south", 1), point("west", 1)]);
  assert.equal(two.score, 2);
  assert.deepEqual(two.targets, ["east", "south"]);
  const won = game.step(two, [point("east", 2), point("south", 2)]);
  assert.equal(won.score, 3);
  assert.equal(won.targets, null);
  assert.deepEqual(won.choices, [null, null]);
  assert.equal(acceptsCommand(game, won, 0, point("north", 3)), false);
  assert.deepEqual(game.step(won, [point("north", 3), point("east", 3)]), won);
});
