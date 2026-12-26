import assert from "node:assert/strict";
import test from "node:test";
import { defineWorld, enterWorld, heightAt, overlaps, travel } from "../src/world3d.ts";

const scene = {
  id: "path",
  origin: { x: -2, z: -2 },
  heights: Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]),
  maxSlope: 0.5,
  placements: [],
  spawns: [{ x: -1, z: 0 }],
};
const tree = { kind: "tree", x: 0, z: 0, width: 0.01, depth: 1, top: 2 };
const start = { x: -1, y: 0, z: 0 };

test("scene entry copies slot positions and uses the destination terrain", () => {
  const input = structuredClone(scene);
  const path = defineWorld(input);
  input.heights[2]?.fill(2);
  const hill = defineWorld({ ...input, id: "hill", maxSlope: 2 });
  const players = enterWorld(path);
  assert.deepEqual(players, [start]);
  assert.deepEqual(enterWorld(hill), [{ ...start, y: 2 }]);
  assert.deepEqual(enterWorld(path), players);
  assert.notEqual(enterWorld(path)[0], players[0]);
  assert.ok(Object.isFrozen(path.heights[0]));
  assert.deepEqual(JSON.parse(JSON.stringify(path)), path);
});

test("world import rejects malformed terrain, colliders and unsafe spawns", () => {
  for (const [change, message] of [
    [
      {
        heights: [
          [0, 1],
          [2, 3, 4],
        ],
      },
      /rectangular heightmap/,
    ],
    [
      {
        heights: [
          [0, Infinity],
          [0, 0],
        ],
      },
      /number at heights\[0\]\[1\]/,
    ],
    [{ maxSlope: -1 }, /maxSlope must be nonnegative/],
    [{ placements: [{ ...tree, width: 0 }] }, /positive dimensions at placements\[0\]/],
    [{ placements: [{ ...tree, top: 0 }] }, /placements\[0\] must rise above ground/],
    [{ placements: [{ ...tree, x: -1 }] }, /walkable terrain at spawns\[0\]/],
    [{ spawns: [] }, /at least one spawn/],
    [{ spawns: [{ x: -2, z: 0 }] }, /walkable terrain at spawns\[0\]/],
    [{ heights: scene.heights.map(() => [0, 0, 1, 1, 1]) }, /walkable terrain at spawns\[0\]/],
  ] as const)
    assert.throws(() => defineWorld({ ...scene, ...change }), message);
});

test("both triangles agree at their seam and include the outer corners", () => {
  const world = defineWorld({
    ...scene,
    origin: { x: 0, z: 0 },
    heights: [
      [0, 1],
      [2, 5],
    ],
    spawns: [{ x: 0.5, z: 0.5 }],
    maxSlope: 5,
  });
  assert.equal(heightAt(world, 0.25, 0.25), 0.75);
  assert.equal(heightAt(world, 0.5, 0.5), 1.5);
  assert.equal(heightAt(world, 0.75, 0.75), 3.25);
  assert.equal(heightAt(world, 1, 1), 5);
  assert.throws(() => heightAt(world, 1.01, 1), RangeError);
});

test("walk up to the slope limit, slide along steeper terrain and stay inside the grid", () => {
  const world = defineWorld({ ...scene, heights: scene.heights.map(() => [0, 0, 0.5, 2, 2]) });
  const ramp = travel(world, start, 0.75, 0);
  assert.deepEqual(ramp, { x: -0.25, y: 0.375, z: 0 });
  assert.deepEqual(travel(world, ramp, 0.3, 0.2), { ...ramp, z: 0.2 });
  const edge = travel(world, start, -5, 1);
  assert.ok(edge.x >= -1.68 && edge.x < -1);
  assert.equal(edge.z, 1);
});

test("a thin wall stops a long move but allows travel parallel to the face", () => {
  const world = defineWorld({ ...scene, placements: [tree] });
  const stop = travel(world, start, 2, 0);
  assert.ok(stop.x <= -0.325);
  assert.deepEqual(travel(world, stop, 0.32, 0.2), { ...stop, z: 0.2 });
  assert.equal(overlaps(-0.325, 0, tree), false);
  assert.equal(overlaps(-0.324, 0, tree), true);
});

test("a temporary box supports a step, blocks a taller climb and releases on removal", () => {
  const world = defineWorld(scene);
  const platform = { ...tree, top: 0.32, width: 1 };
  const on = travel(world, start, 0.25, 0, [platform]);
  assert.deepEqual(on, { x: -0.75, y: 0.32, z: 0 });
  assert.deepEqual(travel(world, start, 0.25, 0, [{ ...platform, top: 0.33 }]), start);
  assert.deepEqual(travel(world, on, 0, 0), { ...on, y: 0 });
});

test("a short axis move cannot skip a steep triangle near a cell corner", () => {
  const world = defineWorld({
    ...scene,
    heights: [
      [0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0],
      [0, 0, 0.5, 0.5, 0.5],
      [0, 0, 0.5, 0.5, 0.5],
      [0, 0, 0.5, 0.5, 0.5],
    ],
  });
  const before = { x: -0.15, y: 0, z: -0.9 };
  // Vertical and horizontal gradients are each 0.5, but together exceed the limit.
  assert.deepEqual(travel(world, before, 0.25, 0), before);
  const bridge = { x: 0, z: -0.9, width: 1, depth: 1, top: 0.2 };
  assert.equal(travel(world, before, 0.25, 0, [bridge]).y, 0.2);
  const seam = { x: -0.125, y: 0, z: -0.875 };
  assert.deepEqual(travel(world, seam, 0.125, 0), seam);
  assert.deepEqual(travel(world, before, 0.25, 0, [{ ...bridge, x: 0.5, width: 0.5 }]), before);
});

test("a blocked walk settles after a platform disappears", () => {
  const world = defineWorld(scene);
  const wall = { x: 1, z: 0, width: 1, depth: 1, top: 2 };
  assert.deepEqual(travel(world, { x: 0, y: 1, z: 0 }, 0.25, 0, [wall]), { x: 0, y: 0, z: 0 });
  assert.throws(() => travel(world, start, 1e9, 0.01), RangeError);
});

test("a player that a lowered deck leaves on a steep slope can walk along and down it", () => {
  const world = defineWorld({
    ...scene,
    heights: scene.heights.map(() => [0, 0, 1, 2, 2]),
    spawns: [{ x: -1.5, z: 0 }],
  });
  const deck = { x: 0, z: 0, width: 2, depth: 2, top: 1.5 };
  const on = travel(world, { x: 0.25, y: 1.5, z: 0 }, 0, 0, [deck]);
  assert.equal(on.y, 1.5);
  const lowered = [{ ...deck, top: 1 }];
  const settled = travel(world, on, 0, 0, lowered);
  assert.deepEqual(settled, { x: 0.25, y: 1.25, z: 0 });
  assert.deepEqual(travel(world, settled, 0.25, 0, lowered), settled);
  assert.deepEqual(travel(world, settled, 0, 0.25, lowered), { ...settled, z: 0.25 });
  assert.deepEqual(travel(world, settled, -0.5, 0, lowered), { x: -0.25, y: 1, z: 0 });
  // Without the deck, the way down ends on walkable ground. The slope then blocks a return.
  const down = travel(world, settled, -1.5, 0);
  assert.deepEqual(down, { x: -1.25, y: 0, z: 0 });
  assert.ok(travel(world, down, 1.5, 0).x <= -1);
});

test("a gate that closes over a player on a ledge leaves the player on the ledge", () => {
  const ledge = { kind: "ledge", x: 0.5, z: 0, width: 2, depth: 2, top: 1 };
  const world = defineWorld({ ...scene, placements: [ledge] });
  const gate = { x: 0.5, z: 0, width: 0.4, depth: 2, top: 3 };
  const player = { x: 0.2, y: 1, z: 0 };
  assert.deepEqual(travel(world, player, 0, 0, [gate]), player);
  assert.deepEqual(travel(world, player, -0.25, 0, [gate]), player);
  assert.deepEqual(travel(world, player, -0.25, 0), { ...player, x: 0.2 - 0.25 });
  // The gate still blocks a player who stands clear of it.
  assert.ok(travel(world, { ...player, x: -0.1 }, 1, 0, [gate]).x < 0);
});

test("a decimal gradient equal to the slope limit is walkable along the whole hill", () => {
  for (const [maxSlope, row] of [
    [0.3, [0, 0.3, 0.6, 0.9, 1.2, 1.5]],
    [0.1, [0, 0.1, 0.2, 0.3, 0.4, 0.5]],
  ] as const) {
    const hill = { ...scene, origin: { x: 0, z: 0 }, heights: [row, row, row], maxSlope };
    const world = defineWorld({ ...hill, spawns: row.slice(1).map((_, x) => ({ x: x + 0.5, z: 1 })) });
    assert.ok(travel(world, { x: 0.5, y: 0, z: 1 }, 4, 0).x > 4.49);
    assert.throws(() => defineWorld({ ...world, maxSlope: maxSlope - 1e-6 }), /walkable terrain/);
  }
});

test("distant boxes do not multiply support scans", () => {
  let reads = 0;
  const distant = Array.from({ length: 100 }, (_, i) => ({
    get x() {
      reads++;
      return -0.5 + i * 0.001;
    },
    z: 1.5,
    width: 0.1,
    depth: 0.1,
    top: 1,
  }));
  assert.equal(travel(defineWorld(scene), start, 0.3, 0, distant).x, -0.7);
  assert(reads < 1000);
});
