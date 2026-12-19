import assert from "node:assert/strict";
import test from "node:test";
import { initial, type Point } from "../examples/burrowbound/game.ts";
import { game } from "../examples/seed-dash/game.ts";
import { spatial } from "../src/physics.ts";
import { projectInterest } from "../src/game.ts";

function restore(points: Point[]) {
  const index = spatial(2);
  points.forEach((p, i) => {
    index.put(i, p);
  });
  return index;
}

test("negative edges, overlapping points, moves, removals and fresh restore", () => {
  const points = Array.from({ length: 150 }, (_, i) => ({ x: (i % 11) - 5, y: (i % 7) - 3 }));
  const index = restore(points);
  assert.throws(() => index.radius({ x: 0, y: 0 }, -1), RangeError);
  for (let x = -6; x <= 6; x++)
    for (const r of [0, 0.5, 2, 5, 100]) {
      const y = -2;
      assert.deepEqual(
        index.radius({ x, y }, r),
        points.flatMap((p, i) => ((x - p.x) ** 2 + (y - p.y) ** 2 <= r * r ? [i] : [])),
      );
      assert.deepEqual(
        index.bounds({ x: x - r, y: y - r }, { x: x + r, y: y + r }),
        points.flatMap((p, i) => (Math.max(Math.abs(x - p.x), Math.abs(y - p.y)) <= r ? [i] : [])),
      );
    }
  const p = { x: 20, y: 20 };
  index.put(1, p);
  index.put(0, p);
  index.put(1, p);
  assert.deepEqual(index.radius(p, 0), [0, 1]);
  index.remove(0);
  assert.deepEqual(index.radius(p, 0), [1]);
  assert.deepEqual(index.radius(points[1] as Point, 0), [78]);
  const recovered = restore(JSON.parse(JSON.stringify(points)));
  assert.deepEqual(recovered.radius(p, 0), []);
  assert.deepEqual(recovered.radius(points[1] as Point, 0), [1, 78]);
});

test("Interest projects before indexing, including after ownership changes", () => {
  const actors = [
    { x: 0, y: 0, owner: 0 },
    { x: 8, y: 0, owner: 1 },
  ];
  const slot = 0;
  for (const x of [0, 8]) {
    const view = projectInterest(actors, p => (p.owner === slot ? { x: p.x, y: p.y } : null), {});
    const index = restore(view);
    assert.deepEqual(index.radius({ x, y: 0 }, 1), [0]);
    assert.deepEqual(index.radius({ x: 8 - x, y: 0 }, 1), []);
    for (const actor of actors) actor.owner = 1 - actor.owner;
  }
});

test("Burrowbound nearby enemies and Seed Dash nearby birds", () => {
  const chamber = initial(284);
  const field = game.initial();
  function check(points: Point[], from: Point) {
    assert.deepEqual(
      restore(points).radius(from, 6),
      points.flatMap(({ x, y }, i) => (Math.hypot(x - from.x, y - from.y) <= 6 ? [i] : [])),
    );
  }
  for (const p of chamber.players) check(chamber.enemies, p);
  check(field.birds, field.seed);
});

function cpuMs() {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
test("sparse and crowded point scenes", () => {
  for (const n of [256, 1024, 4096])
    for (const spacing of [4, 0.125]) {
      const points = Array.from({ length: n }, (_, i) => ({
        x: (i % 64) * spacing,
        y: Math.floor(i / 64) * spacing,
      }));
      const start = cpuMs();
      const index = restore(points);
      const built = cpuMs();
      points.forEach((p, i) => {
        index.put(i, { ...p, x: p.x + 1 });
      });
      const moved = cpuMs();
      let hits = 0;
      for (let i = 0; i < 256; i++) hits += index.radius(points[i] as Point, 3).length;
      console.log({
        n,
        spacing,
        buildMs: built - start,
        moveMs: moved - built,
        queryUs: ((cpuMs() - moved) * 1000) / 256,
        hits,
      });
      assert.ok(hits >= 256);
      for (const center of points.slice(0, 256)) {
        const expected: number[] = [];
        points.forEach((p, i) => {
          if ((p.x + 1 - center.x) ** 2 + (p.y - center.y) ** 2 <= 9) expected.push(i);
        });
        assert.deepEqual(index.radius(center, 3), expected);
      }
    }
});

test("a rejected move preserves the copied position", () => {
  const index = spatial(1);
  const pos = { x: 1, y: 0 };
  index.put(3, pos);
  pos.x = Infinity;
  assert.throws(() => index.put(3, pos), RangeError);
  assert.deepEqual(index.radius({ x: 1, y: 0 }, 0), [3]);
});

test("radius is inclusive without overflow or a rounded hypotenuse", () => {
  const index = spatial(1);
  index.put(1, { x: 35, y: 120 });
  index.put(2, { x: 131072, y: 1 / 1024 });
  const origin = { x: 0, y: 0 };
  for (const radius of [125, 131072]) assert.deepEqual(index.radius(origin, radius), [1]);
  assert.deepEqual(index.bounds(origin, { x: 1e308, y: 1e308 }), [1, 2]);
  const large = spatial(1e308);
  large.put(1, origin);
  assert.deepEqual(large.radius({ x: 1e308, y: 0 }, 1e308), [1]);
});
