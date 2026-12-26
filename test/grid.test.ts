import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { initial, type Point } from "../examples/burrowbound/game.ts";
import { columns, game, rows } from "../examples/seed-dash/game.ts";
import { firstHit, slide } from "../src/physics.ts";
import { createRandom } from "../src/random.ts";

const p = (x: number, y: number) => ({ x, y });
const edge = (x: number, y: number) => x < 0 || y < 0 || x >= columns || y >= rows;

test("continuous axis sweeps slide and stop at edges, corners and gaps", () => {
  const wall = (x: number, y: number) => x === 3 || edge(x, y);
  const from = p(1.5, 1.5);
  assert.deepEqual(slide(from, p(80, 1), 0.5, wall), p(2.5, 2.5));
  assert.deepEqual(slide(from, p(-10, -10), 0.5, edge), p(0.5, 0.5));
  assert.deepEqual(slide(p(3, 1), p(-1, 2), 0.5, wall), p(3, 1));
  const gap = (x: number, y: number) => x === 3 && y !== 1;
  assert.deepEqual(slide(from, p(6, 0), 0.5, gap), p(7.5, 1.5));
  assert.deepEqual(slide(from, p(6, 0), 0.625, gap), p(2.625, 1.5));
  assert.throws(() => slide(from, from, 0, wall), RangeError);
});

test("rays include endpoints, floor grid lines and skip corner-only neighbours", () => {
  const from = p(1, 1);
  assert.deepEqual(
    firstHit(from, p(5, 1), (x, y) => x === 3 && y === 1),
    { x: 3, y: 1, t: 0.5 },
  );
  assert.equal(
    firstHit(from, p(3, 3), (x, y) => x !== y),
    null,
  );
  assert.deepEqual(
    firstHit(p(3, 3), from, (x, y) => x === 2 && y === 2),
    { x: 2, y: 2, t: 0 },
  );
  assert.equal(firstHit(from, from, edge), null);
  assert.deepEqual(firstHit(p(-1, 2), from, edge), { x: -1, y: 2, t: 0 });
  assert.deepEqual(
    firstHit(from, from, () => true),
    { ...from, t: 0 },
  );
  assert.deepEqual(
    firstHit(from, p(3, 1), x => x === 3),
    { x: 3, y: 1, t: 1 },
  );
  const low = (x: number, y: number) => x === 2 || edge(x, y);
  assert.equal(slide(from, p(3, 0), 0.25, low).x, 1.75);
  assert.equal(firstHit(from, p(4, 1), edge), null);
});

test("seeded walks and shots keep their recorded results and stay out of solid cells", () => {
  const chamber = initial(290);
  const field = game.initial();
  let seed = 290;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 29 - 4;
  }
  const commands = Array.from({ length: 256 }, () => p(random(), random()));
  function trial(start: Point, solid: (x: number, y: number) => boolean, cover: Point[]) {
    const stops = (x: number, y: number) => solid(x, y) || cover.some(c => c.x === x && c.y === y);
    let pos = p(start.x + 0.5, start.y + 0.5);
    let hits = 0;
    let travelled = 0;
    for (const d of commands) {
      if (firstHit(pos, p(pos.x + d.x, pos.y + d.y), solid)) hits++;
      const next = slide(pos, d, 0.3, stops);
      assert.ok(!stops(Math.floor(next.x), Math.floor(next.y)));
      travelled += Math.abs(next.x - pos.x) + Math.abs(next.y - pos.y);
      pos = next;
    }
    return [pos.x, pos.y, hits, travelled].map(n => Number(n.toFixed(6)));
  }
  const wall = (x: number, y: number) => chamber.walls.some(w => w.x === x && w.y === y);
  // End position, blocked shots and distance. Change these only with an intended change of the physics.
  assert.deepEqual(
    chamber.players.map(player => trial(player, wall, chamber.traps)),
    [
      [15.3, 1.3, 177, 535.545972],
      [15.3, 1.3, 177, 537.545972],
    ],
  );
  assert.deepEqual(
    field.birds.map(bird => trial(bird, edge, [field.seed])),
    [
      [11.860752, 0.3, 106, 780.431504],
      [11.860752, 0.3, 104, 787.779851],
    ],
  );
});

test("map queries reject excessive work before traversal", () => {
  const start = p(0, 0),
    far = p(1e12, 0);
  const never = () => assert.fail("unexpected traversal");
  assert.throws(() => slide(start, far, 1, never), RangeError);
  assert.throws(() => slide(start, start, 1e9, never), RangeError);
  assert.throws(() => firstHit(start, far, never), RangeError);
});

test("decimal contact permits wall slides, retreat and rounded corner motion", () => {
  const wall = (x: number) => x === 3;
  const pos = slide(p(1.5, 1.5), p(2, 1), 0.3, wall);
  assert.deepEqual(pos, p(2.7, 2.5));
  assert.deepEqual(slide(pos, p(-1, 1), 0.3, wall), p(pos.x - 1, 3.5));
  const floor = (_: number, y: number) => y === 3;
  assert.deepEqual(slide(p(2, 4.3), p(1, 1), 0.3, floor), p(3, 5.3));
  assert.equal(slide(p(0, 1.994), p(4, -1), 0.3, (x, y) => x === 2 && y === 2).y, 1.994 - 1);
  assert.deepEqual(
    slide(p(0, 0.5), p(-1, 0), 1e-200, x => x === 0),
    p(0, 0.5),
  );
  assert.deepEqual(
    slide(p(1, 0.5), p(1, 0), 1e-200, x => x === 0),
    p(1, 0.5),
  );
  const n = 2 ** 51;
  assert.equal(slide(p(n + 0.5, 0.5), p(1, 0), 0.2, x => x === n + 1).x, n + 0.5);
});
test("exact and near corner crossings preserve their order after rounding", () => {
  const d = 2 ** -53;
  const side = (x: number, y: number) => x === -1 && y === 0;
  assert.equal(firstHit(p(-1, -3), p(d, 3 * d), side), null);
  assert.equal(firstHit(p(-0.7, -0.5), p(1.4, 1), side), null);
  assert.equal(firstHit(p(1.4, 1), p(-0.7, -0.5), side), null);
  assert.deepEqual(
    firstHit(p(-1, -1), p(1, 1 - d), (x, y) => x === 0 && y === -1),
    { x: 0, y: -1, t: 0.5 },
  );
});

test("a coarse coordinate cannot round the circle into a corner", () => {
  const n = 2 ** 50;
  const end = slide(p(n, 0.75), p(3, -1), 0.4, (x, y) => x === n + 2 && y === 1);
  assert.deepEqual(end, p(n + 1.5, -0.25));
});

const difference = (a: Point, b: Point) => [a.x - b.x, a.y - b.y] as const;
const flip = ({ x, y }: Point) => p(y, x);
function repeat(pos: Point, d: Point, r: number, solid: (x: number, y: number) => boolean, times: number) {
  for (let i = 0; i < times; i++) pos = slide(pos, d, r, solid);
  return pos;
}

test("a circle that decimal steps leave level with a wall passes its corner", () => {
  const row = (x: number, y: number) => y === 2 && x >= 5;
  const column = (x: number, y: number) => row(y, x);
  const level = repeat(p(3.5, 4.1), p(0, -0.1), 0.3, row, 8);
  assert.ok(level.y < 3.3 && level.y > 3.3 - 1e-14);
  const along = repeat(level, p(0.1, 0), 0.3, row, 100);
  assert.ok(along.x > 13);
  // The overlap ends at the wall. The circle can then retreat, leave or press against the wall.
  assert.equal(along.y, 3.3);
  assert.equal(slide(along, p(-1, 0), 0.3, row).x, along.x - 1);
  assert.equal(slide(along, p(0, 1), 0.3, row).y, 4.3);
  assert.deepEqual(slide(along, p(0, -1), 0.3, row), along);
  assert.deepEqual(repeat(flip(level), p(0, 0.1), 0.3, column, 100), flip(along));
  // A circle already over the wall within the tolerance is also tangent.
  const over = p(7, level.y);
  assert.deepEqual(slide(over, p(-1, 1), 0.3, row), p(6, 4.3));
  assert.deepEqual(slide(over, p(0, 1), 0.3, row), p(7, level.y + 1));
  assert.deepEqual(slide(flip(over), p(1, 1), 0.3, column), p(level.y + 1, 8));
  // A deeper overlap still cancels the motion.
  const inside = p(7, 3.3 - 1e-12);
  assert.deepEqual(slide(inside, p(1, 1), 0.3, row), inside);
});

test("seeded decimal walks stay within the corner tolerance and never freeze", () => {
  let seed = 485;
  function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  }
  const directions = [p(1, 0), p(-1, 0), p(0, 1), p(0, -1), p(1, 1), p(1, -1), p(-1, 1), p(-1, -1)];
  const probe = 2 ** -10;
  let tangent = 0;
  for (let trial = 0; trial < 400; trial++) {
    const r = [0.2, 0.3, 0.35, 0.45, 0.5, 0.7, 1.3][trial % 7] as number;
    // A far origin gives large coordinates. Its walks also cross long distances in one call.
    const origin = [0, -20, 500][trial % 3] as number;
    const tiles = Array.from({ length: 24 * 24 }, () => random(8) === 0);
    const solid = (x: number, y: number) =>
      Math.min(x, y) < origin ||
      Math.max(x, y) >= origin + 24 ||
      tiles[(y - origin) * 24 + x - origin] === true;
    function overlap(at: Point) {
      let deepest = Number.NEGATIVE_INFINITY;
      for (let x = Math.floor(at.x - r) - 1; x <= at.x + r + 1; x++)
        for (let y = Math.floor(at.y - r) - 1; y <= at.y + r + 1; y++) {
          if (!solid(x, y)) continue;
          const gap = p(Math.max(0, x - at.x, at.x - x - 1), Math.max(0, y - at.y, at.y - y - 1));
          deepest = Math.max(deepest, r - Math.hypot(gap.x, gap.y));
        }
      return deepest;
    }
    let pos = p(origin + 2 + random(400) / 20, origin + 2 + random(400) / 20);
    if (overlap(pos) > 0) continue;
    for (let leg = 0; leg < 60; leg++) {
      const size = [0.1, 0.05, 0.15, 0.2, 0.3, 1.7, 12.3][random(7)] as number;
      const d = directions[random(8)] as Point;
      for (let i = 0; i < 6; i++) {
        pos = slide(pos, p(d.x * size, d.y * size), r, solid);
        const depth = overlap(pos);
        const scale = Math.max(Math.abs(pos.x), Math.abs(pos.y), r, 1);
        assert.ok(depth <= Math.min(r * 1e-8, 4 * Number.EPSILON * scale), `trial ${trial}, leg ${leg}`);
        if (depth > 0) tangent++;
      }
      // Any axis step into clear space must move the circle.
      for (const axis of directions.slice(0, 4)) {
        const free = p(pos.x + axis.x * probe, pos.y + axis.y * probe);
        if (overlap(free) > -1e-7) continue;
        const next = slide(pos, p(axis.x * probe, axis.y * probe), r, solid);
        assert.ok(
          Math.hypot(next.x - free.x, next.y - free.y) < 1e-12,
          `frozen in trial ${trial}, leg ${leg}`,
        );
      }
    }
  }
  assert.ok(tangent > 1000);
});

test("a small circle never freezes at a corner on the map origin", () => {
  const { pick } = createRandom(40);
  const tile = (x: number, y: number) => x === -1 && y === -1;
  for (const r of [0.02, 0.05, 0.1, 0.12, 0.3])
    for (let walk = 0; walk < 500; walk++) {
      let pos = p(0.5, pick([-0.6, 0.5]));
      for (let leg = 0; leg < 30; leg++) {
        const size = pick([0.01, 0.03, 0.1]);
        pos = repeat(pos, p(pick([-size, 0, size]), pick([-size, 0, size])), r, tile, 5);
      }
      // One tile can stop a circle on one side only.
      const free = [1, -1].some(x => [1, -1].every(y => slide(pos, p(x, y), r, tile).x !== pos.x));
      const loose = [1, -1].some(y => [1, -1].every(x => slide(pos, p(x, y), r, tile).y !== pos.y));
      assert.ok(free && loose, `radius ${r}, walk ${walk}: ${JSON.stringify(pos)}`);
    }
});

test("a circle wider than a diagonal gap can go back the way it came", () => {
  const gap = (x: number, y: number) => (x === 1 && y === 1) || (x === -1 && y === -1);
  for (const r of [0.71, 0.72, 0.8, 0.85, 0.9])
    for (const size of [0.05, 0.1, 0.25]) {
      const held = repeat(p(-1.5, 2.5), p(size, -size), r, gap, 200);
      const label = `radius ${r}, step ${size}`;
      assert.ok(held.x < 0.5, label);
      // The way ahead and a step along one axis stay blocked, at any length.
      for (const d of [p(size, -size), p(5, -5), p(-size, 0), p(0, size)])
        assert.ok(Math.hypot(...difference(slide(held, d, r, gap), held)) < 1e-6, label);
      assert.deepEqual(slide(held, p(-size, size), r, gap), p(held.x - size, held.y + size), label);
      // The way back is also open before the circle comes to rest between the corners.
      for (const ticks of [5, 10, 15, 20, 30, 40, 60, 80, 100, 150]) {
        const early = repeat(p(-1.5, 2.5), p(size, -size), r, gap, ticks);
        const [x, y] = difference(slide(early, p(-size, size), r, gap), early);
        assert.ok(Math.max(Math.abs(x + size), Math.abs(y - size)) < 1e-12, `${label}, ${ticks} ticks`);
      }
      // A tile behind the circle blocks the way back.
      const closed = (x: number, y: number) => gap(x, y) || (x === -2 && y === 2);
      assert.ok(Math.hypot(...difference(slide(held, p(-1.5, 1.5), r, closed), held)) < 1e-6, label);
    }
  // A smaller circle fits through.
  assert.ok(repeat(p(-1.5, 2.5), p(0.1, -0.1), 0.7, gap, 200).x > 5);
});

test("seeded walks and rays keep their recorded results", () => {
  const { integer, pick } = createRandom(36);
  const hash = createHash("sha256");
  for (let trial = 0; trial < 60; trial++) {
    const r = pick([0.1, 0.3, 0.45, 0.72, 1.3]);
    const origin = pick([-12, 0, 500]);
    const tiles = new Set(
      Array.from({ length: 70 }, () => `${origin + integer(24)},${origin + integer(24)}`),
    );
    const solid = (x: number, y: number) => tiles.has(`${x},${y}`);
    let pos = p(origin + integer(240) / 10, origin + integer(240) / 10);
    for (let leg = 0; leg < 40; leg++) {
      const d = p(pick([-0.1, 0, 0.1, 0.25]), pick([-0.25, -0.1, 0, 0.1]));
      const hit = firstHit(pos, p(pos.x + d.x * 40, pos.y + d.y * 40), solid);
      for (let i = 0; i < 8; i++) pos = slide(pos, d, r, solid);
      hash.update(JSON.stringify([pos, hit]));
    }
  }
  // Games store these results in traces. A new hash is a breaking change, so use "!" and write upgrade steps.
  assert.equal(hash.digest("hex").slice(0, 16), "2908b672be4760af");
});
