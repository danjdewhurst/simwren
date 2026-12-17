import assert from "node:assert/strict";
import { test } from "node:test";
import { createGame, type Move } from "../examples/studio/game.ts";
import { sample } from "../examples/studio/sample.ts";
import { simulate } from "../src/game.ts";
import type { Placement } from "../src/level3d.ts";

const right = { x: 1, z: 0 };
const left = { x: -1, z: 0 };
function scene(...objects: Omit<Placement, "asset">[]) {
  const game = createGame({
    ...sample,
    heights: sample.heights.map(row => row.map(() => 0)),
    objects: objects.map(item => ({ asset: "crate", ...item })),
    spawns: [
      { x: 2, z: 4 },
      { x: 2, z: 8 },
    ],
    gems: [{ x: 3, z: 4 }],
  });
  const initial = game.initial();
  let state = initial;
  const frames: (Move | null)[][] = [];
  return {
    step(n: number, a: Move | null = null, b: Move | null = null) {
      for (let i = 0; i < n; i++) {
        frames.push([a, b]);
        state = game.step(state, [a, b]);
      }
      return state;
    },
    replay() {
      assert.deepEqual(initial, game.initial());
      assert.deepEqual(simulate(game, JSON.parse(JSON.stringify(frames))), state);
    },
  };
}

test("a switch toggles once per entry and only opens doors on its channel", () => {
  const game = scene(
    { x: 4, z: 4, role: "switch" },
    { x: 6, z: 4, role: "door" },
    { x: 8, z: 4, role: "door", channel: 2 },
    { x: 10, z: 4, role: "objective" },
  );
  const first = game.step(8, right);
  assert.deepEqual(
    first.objects.map(o => o.active),
    [true, true, false, false],
  );
  assert.deepEqual(first.collected, [true]);
  assert(!first.won);
  assert.equal(game.step(16, right).players[0]?.x, 7.25);
  assert.equal(game.step(12, left).objects[1]?.active, false);
  assert.equal(game.step(8, right).players[0]?.x, 5.25);
  game.replay();
});

test("each objective persists and the final objective ends the game", () => {
  const game = scene({ x: 4, z: 4, role: "objective" }, { x: 6, z: 4, role: "objective" });
  assert(!game.step(10, right).won);
  const win = game.step(6, right);
  assert(win.won);
  assert.deepEqual(game.step(4, left), win);
  game.replay();
});

test("pressure lifts carry a second player and return when the first leaves", () => {
  const game = scene(
    { x: 4, z: 4, role: "trigger" },
    { x: 4, z: 8, role: "lift", elevation: 1 },
    { x: 10, z: 4, role: "objective" },
  );
  game.step(8, null, right);
  game.step(8, right);
  const up = game.step(10);
  assert.equal(up.players[1]?.y, 1);
  assert.equal(up.objects[1]?.y, 1);
  game.step(5, left);
  assert.equal(game.step(12).players[1]?.y, 0);
  game.replay();
});

test("a pushed box holds a trigger, stops at a wall and ignores idle player two", () => {
  const game = scene(
    { x: 4, z: 4, role: "dynamic" },
    { x: 6, z: 4, role: "trigger" },
    { x: 8, z: 4 },
    { x: 10, z: 4, role: "objective" },
  );
  const held = game.step(13, right);
  assert.equal(held.objects[0]?.x, 6);
  assert.equal(held.objects[1]?.active, true);
  assert.equal(game.step(6, left).objects[1]?.active, true);
  assert.equal(game.step(30, right).objects[0]?.x, 7);
  assert.deepEqual(held.joined, [true, false]);
  game.replay();
});

test("balls rebound while zero restitution boxes settle on the ground", () => {
  const game = scene(
    { x: 4, z: 4, role: "dynamic", shape: "ball", gravity: 20, elevation: 1, bounce: 0.8 },
    { x: 4, z: 8, role: "dynamic", elevation: 1 },
  );
  const start = game.step(1);
  assert.equal(start.objects[0]?.vy, -1);
  assert.equal(start.objects[1]?.vy, -0.5);
  const impact = game.step(6);
  assert((impact.objects[0]?.vy ?? 0) > 0);
  assert.equal(impact.objects[0]?.y, 0);
  const after = game.step(4);
  assert((after.objects[0]?.y ?? 0) > 0);
  assert.equal(after.objects[1]?.y, 0);
  assert.equal(after.objects[1]?.vy, 0);
  game.replay();
});

test("the player clears a round corner where a box would move", () => {
  for (const shape of ["box", "ball"] as const) {
    const game = scene({ x: 4, z: 4, role: "dynamic", shape, scale: 1.1 });
    game.step(3, { x: 0, z: -1 });
    assert.equal(game.step(5, right).objects[0]?.x, shape === "box" ? 4.25 : 4);
    game.replay();
  }
});

test("a rider straddling decks keeps the highest support in either order", () => {
  for (const other of [
    { x: 5, z: 4, role: "lift" as const, channel: 2 },
    { x: 5, z: 4 },
  ]) {
    const lift = { x: 4, z: 4, role: "lift" as const, elevation: 1 };
    for (const reverse of [true, false]) {
      const game = scene(
        ...(reverse ? [other, lift] : [lift, other]),
        { x: 4, z: 8, role: "trigger" },
        { x: 10, z: 4, role: "objective" },
      );
      game.step(8, right);
      game.step(8, null, right);
      game.step(10);
      assert.equal(game.step(2, right).players[0]?.y, 1);
      game.step(12, null, left);
      assert.equal(game.step(1).players[0]?.y, other.role ? 0 : 0.85);
      assert.equal(game.step(4, right).players[0]?.x, 5.5);
      game.replay();
    }
  }
});

test("a delayed first command cannot leave a hosted player inside a body", () => {
  const game = createGame({
    ...sample,
    heights: sample.heights.map(row => row.map(() => 0)),
    objects: [{ x: 4, z: 4, role: "dynamic", asset: "crate" }],
    spawns: [
      { x: 2, z: 4 },
      { x: 6, z: 4 },
    ],
    gems: [{ x: 10, z: 4 }],
  });
  const frames = Array.from({ length: 13 }, () => [right, null]);
  const idle = simulate(game, frames);
  assert.equal(idle.objects[0]?.x, 5.25);
  const awake = game.step(idle, [null, { x: 0, z: -1 }]);
  assert.equal(awake.players[1]?.z, 3.75);
  assert.equal(awake.objects[0]?.z, 4);
});
