import assert from "node:assert/strict";
import { test } from "node:test";
import { glide, tileGlide } from "../examples/glide.ts";

test("a step takes one tick on each axis and ends on the tile", () => {
  const from = { x: 2, y: 4 };
  assert.deepEqual(glide(from, { x: 3, y: 4 }, 75, 150), { x: 2.5, y: 4 });
  assert.deepEqual(glide(from, { x: 2, y: 3 }, 37.5, 150), { x: 2, y: 3.75 });
  assert.deepEqual(glide(from, { x: 1, y: 5 }, 75, 150), { x: 1.5, y: 4.5 });
  assert.deepEqual(glide(from, from, 75, 150), from);
  let at: { x: number; y: number } = from;
  const seen = Array.from({ length: 10 }, () => {
    at = glide(at, { x: 3, y: 4 }, 16, 150);
    return at.x;
  });
  assert(seen.every((x, i) => x > (seen[i - 1] ?? 2)));
  assert.equal(at.x, 3);
  assert.deepEqual(from, { x: 2, y: 4 });
});

test("a far position jumps and a long pause counts as 100 ms", () => {
  assert.deepEqual(glide({ x: 2, y: 4 }, { x: 4, y: 4 }, 15, 150), { x: 4, y: 4 });
  assert.deepEqual(glide({ x: 2, y: 4 }, { x: 3, y: 5.6 }, 15, 150), { x: 3, y: 5.6 });
  // A step that starts before the last one ends still glides.
  assert.deepEqual(glide({ x: 2.5, y: 4 }, { x: 4, y: 4 }, 15, 150), { x: 2.6, y: 4 });
  assert.deepEqual(glide({ x: 2, y: 4 }, { x: 3, y: 4 }, 5000, 200), { x: 2.5, y: 4 });
  assert.deepEqual(glide({ x: 2, y: 4 }, { x: 3, y: 4 }, -5, 150), { x: 2, y: 4 });
});

test("players start on their tiles after a new scene, an earlier tick or a clear", () => {
  const walkers = tileGlide(150);
  const old = { x: 2, y: 4 };
  const next = { x: 3, y: 4 };
  const half = { x: 2.5, y: 4 };
  const walk = () => {
    walkers.clear();
    walkers.move("a", old, 75);
    walkers.move("b", old, 75);
  };
  walkers.receive("1 meadow", 5);
  walk();
  walkers.receive("1 meadow", 6);
  assert.deepEqual(walkers.move("a", next, 75), half);
  // Each player has its own position.
  assert.deepEqual(walkers.move("b", old, 75), old);

  // A door, a private room that comes back, and a new round.
  for (const [scene, tick] of [
    ["1 hollow", 7],
    ["2 hollow", 7],
    ["2 hollow", 0],
  ] as const) {
    walk();
    walkers.receive(scene, tick);
    assert.deepEqual(walkers.move("a", next, 75), next, scene);
  }
  walk();
  walkers.clear();
  assert.deepEqual(walkers.move("a", next, 75), next);
});
