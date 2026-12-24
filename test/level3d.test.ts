import assert from "node:assert/strict";
import test from "node:test";
import { compileLevel, importOBJ, parseLevel, type Level } from "../src/level3d.ts";
import { projectLibrary } from "../src/level3d-core.ts";
import { enterWorld, travel } from "../src/world3d.ts";

const crate = { id: "crate", color: "#ff00AB", width: 1, depth: 1, height: 0.5, vertices: [] };
const box = { x: 3, z: 1, asset: "crate" };
const level: Level = {
  version: 1,
  name: "Hill",
  heights: Array.from({ length: 17 }, () => Array(21).fill(0.25)),
  assets: [crate],
  objects: [box],
  spawns: [
    { x: 1, z: 1 },
    { x: 19, z: 15 },
  ],
  gems: [{ x: 5, z: 1 }],
};
const points = "v 1 2 3\nv 3 2 3\nv 3 6 4\nv 1 6 4\n";

test("OBJ convex faces produce portable, reusable geometry and grounded colliders", () => {
  const model = importOBJ(
    `mtllib https://example.invalid/material\n${points}f 1/1/1 2//1 -2 -1 # quad`,
    "wall",
    crate.color,
  );
  assert.deepEqual(model, {
    id: "wall",
    color: crate.color,
    width: 1,
    height: 2,
    depth: 0.5,
    vertices: [-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 1, 0.5, -0.5, 0, -0.5, 0.5, 1, 0.5, -0.5, 1, 0.5],
  });
  const input = {
    ...level,
    assets: [model],
    objects: [
      { ...box, asset: "wall" },
      { x: 4, z: 1, asset: "wall" },
    ],
  };
  const copy = parseLevel(input);
  const world = compileLevel(copy);
  assert.deepEqual(copy, JSON.parse(JSON.stringify(input)));
  assert.deepEqual(world.placements[0], { kind: "wall", x: 3, z: 1, width: 1, depth: 0.5, top: 2.25 });
  model.vertices.fill(0);
  assert.notDeepEqual(copy.assets[0], model);
  copy.heights[1]?.fill(0);
  const [player] = enterWorld(world);
  assert.ok(player);
  assert.equal(player.y, 0.25);
  assert.ok(travel(world, player, 5, 0).x < 3);
  assert.equal(world.maxSlope, 0.75);
  assert.ok(Object.isFrozen(world.placements[0]));
});

test("invalid formats, dimensions, markers and collider conflicts fail on import", () => {
  for (const change of [
    { version: 2 },
    { name: " " },
    { heights: [[0]] },
    { heights: level.heights.map(row => row.map(() => 0.3)) },
    { spawns: [] },
    { spawns: level.spawns.slice(1) },
    { gems: [] },
    { gems: Array(33).fill(box) },
    { gems: [level.spawns[0]] },
    { gems: [box] },
    { gems: [{ x: 1.5, z: 8 }] },
    { gems: [{ x: 1, z: 16 }] },
    { objects: [box, box] },
    { objects: [{ ...box, x: 1 }] },
    { objects: [{ ...box, asset: "missing" }] },
    { assets: [crate, crate] },
    { assets: [{ ...crate, width: 8 }] },
    { assets: [{ ...crate, depth: 0 }] },
    { assets: [{ ...crate, height: 0.25 }] },
    { assets: [{ ...crate, color: "red" }] },
    { assets: [{ ...crate, vertices: Array(9).fill(0) }] },
  ])
    assert.throws(
      () => parseLevel({ ...level, ...change }),
      /version|name|heights|spawns|gems|objects|assets/,
    );
  const edit = parseLevel(level);
  edit.heights[1]?.fill(2, 6, 7);
  assert.throws(() => compileLevel(edit), /gems/);
  edit.heights[1]?.fill(2, 2, 3);
  assert.throws(() => compileLevel(edit), /spawns/);
});

test("rounded scales keep colliders that touch each other or the terrain edge", () => {
  const parse = (width: number, scale: number, others: object[], z = 6) =>
    parseLevel({
      ...level,
      gems: [{ x: 1, z: 3 }],
      assets: [
        { ...crate, width, depth: width },
        { ...crate, id: "rock", width: 3.2, depth: 3.2 },
      ],
      objects: [{ x: 10, z, asset: "crate", scale }, ...others],
    });
  // 3.2 * 1.5 rounds up to 4.800000000000001.
  const rock = { asset: "rock", scale: 1.5 };
  assert.equal(parse(1.2, 1, [{ ...rock, x: 13, z: 6 }]).objects.length, 2);
  assert.equal(parse(1.2, 1, [{ ...rock, x: 10, z: 9 }]).objects.length, 2);
  assert.throws(() => parse(1.3, 1, [{ ...rock, x: 13, z: 6 }]), /Overlapping colliders at objects\[1\]/);
  assert.throws(() => parse(1.2001, 1, [{ ...rock, x: 10, z: 9 }]), /Overlapping/);
  // 6.25 * 2.24 rounds up to 14.000000000000002, so this crate reaches z = 0 exactly.
  assert.equal(parse(6.25, 2.24, [], 7).objects.length, 1);
  assert.throws(() => parse(6.26, 2.24, [], 7), /Collider outside terrain at objects\[0\]/);
  // A prefab as deep as the terrain follows the same rule.
  const { template } = projectLibrary([{ ...crate, width: 1, depth: 8 }]);
  assert.equal(template([{ x: 1, z: 8, asset: "crate", scale: 2 + 2 ** -51 }]).length, 1);
  assert.throws(() => template([{ x: 1, z: 8, asset: "crate", scale: 2.001 }]), /Prefab cannot fit/);
});

test("custom asset data and OBJ imports reject malformed or excessive geometry", () => {
  for (const bad of ["v Infinity 2 0", "v 0x1 2 3"])
    assert.throws(() => importOBJ(points + bad + "\nf 1 2 3", "wall", crate.color), /coordinates/);
  for (const face of [
    "",
    "f 1 2",
    "f 0 2 3",
    "f 1 2 5",
    "f 1 2 2",
    "f 1 2 3a",

    "f 1 2 3\n".repeat(2049),
    " ".repeat(524289),
  ])
    assert.throws(() => importOBJ(points + face, "wall", crate.color), /OBJ|triangle/);
  assert.throws(() => importOBJ(`${points}f 1 2 3`, "pine", crate.color), /built-in/);
  for (const vertices of [[], [1], Array(9).fill(NaN), Array(9).fill(1)])
    assert.throws(
      () => parseLevel({ ...level, objects: [], assets: [{ ...crate, id: "wall", vertices }] }),
      /vertices/,
    );
  const model = importOBJ(points + "f 1 2 3\n".repeat(2048), "wall", crate.color);
  assert.throws(
    () =>
      parseLevel({ ...level, assets: Array.from({ length: 5 }, (_, i) => ({ ...model, id: `wall${i}` })) }),
    /8192/,
  );
  assert.throws(
    () =>
      parseLevel({
        ...level,
        assets: [model],
        objects: Array.from({ length: 17 }, (_, i) => ({ x: i + 1, z: 4, asset: "wall" })),
      }),
    /32768/,
  );
});
