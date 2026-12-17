import assert from "node:assert/strict";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { transform } from "../examples/studio/transform.ts";
import { compileLevel, parseLevel } from "../src/level3d.ts";

const start = { x: 10, z: 8 };
const box = { ...start, asset: "crate", group: "pair", scale: 1.5 };
const pair = {
  ...sample,
  assets: [{ id: "crate", width: 1, depth: 0.5, height: 1, color: "#f1b449", vertices: [] }],
  objects: [box, { ...box, x: 12 }],
};
test("group turns rotate offsets and colliders, duplicates remain independent", () => {
  const level = parseLevel(pair);
  transform(level, start, start, "rotate");
  assert.deepEqual(level.objects[1], { ...box, z: 6, rotation: 90 });
  assert.deepEqual(compileLevel(level).placements[0], {
    kind: "crate",
    x: 10,
    z: 8,
    width: 0.75,
    depth: 1.5,
    top: 1.5,
  });
  const dest = { x: 14, z: 8 };
  transform(level, start, dest, "duplicate");
  transform(level, dest, { x: 15, z: 8 }, "move");
  assert.deepEqual(
    parseLevel(level).objects.map(p => [p.group, p.x, p.z]),
    [
      ["pair", 10, 8],
      ["pair", 10, 6],
      ["copy_1", 15, 8],
      ["copy_1", 15, 6],
    ],
  );
  transform(level, start, { x: 10, z: 1 }, "move");
  assert.throws(() => parseLevel(level), /objects/);
});
test("invalid settings and scaled collisions cannot reach a hosted match", () => {
  for (const patch of [
    { scale: 0 },
    { scale: 3 },
    { rotation: 45 },
    { group: " " },
    { role: "script" },
    { gravity: 0 },
    { bounce: 2 },
    { channel: 9 },
    { channel: 1.5 },
    { shape: "mesh" },
    { elevation: Infinity },
  ])
    assert.throws(() => parseLevel({ ...pair, objects: [{ ...box, ...patch }, pair.objects[1]] }));
});

test("ball bounds use the short diameter in both orientations", () => {
  for (const rotation of [0, 90]) {
    const world = compileLevel({
      ...pair,
      assets: pair.assets.map(p => ({ ...p, width: 4, depth: 1 })),
      objects: [{ ...box, x: 1, scale: 1, role: "dynamic", shape: "ball", rotation }],
    });
    assert.deepEqual(world.placements[0], { kind: "crate", x: 1, z: 8, width: 1, depth: 1, top: 1 });
  }
});
