import assert from "node:assert/strict";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { transform } from "../examples/studio/transform.ts";
import { type Cell, compileLevel, parseLevel } from "../src/level3d.ts";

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

test("a move or turn cannot hand a rule to another object that lands on its source", () => {
  const source = { x: 9, z: 10 };
  const toggle = { asset: "crate", role: "switch" as const, group: "gate" };
  const level = parseLevel({
    ...pair,
    heights: sample.heights.map(row => row.map(() => 0)),
    spawns: [
      { x: 2, z: 2 },
      { x: 2, z: 4 },
    ],
    gems: [{ x: 2, z: 14 }],
    // Four switches at the corners of a square, so moves and turns swap their cells.
    objects: [
      { ...toggle, ...source, channel: 1 },
      { ...toggle, x: 7, z: 10, channel: 2 },
      { ...toggle, x: 7, z: 8, channel: 3 },
      { ...toggle, x: 9, z: 8, channel: 4 },
      { asset: "crate", x: 14, z: 4 },
    ],
    rules: {
      variables: [],
      handlers: [
        { on: { ...source, role: "switch", active: true }, conditions: [], actions: [{ outcome: "win" }] },
      ],
    },
  });
  const edit = (from: Cell, to: Cell, action: "move" | "duplicate" | "rotate") => {
    const draft = structuredClone(level);
    transform(draft, from, to, action);
    return parseLevel(draft);
  };
  const reference = /Rule 1 needs the switch at 9, 10\. Change its source in Rules first\./;
  // Two cells along X puts the second switch on the first cell. Other offsets leave the cell empty.
  for (const to of [
    { x: 11, z: 10 },
    { x: 9, z: 12 },
    { x: 10, z: 10 },
  ])
    assert.throws(() => edit(source, to, "move"), reference);
  assert.throws(() => edit({ x: 7, z: 8 }, { x: 7, z: 10 }, "move"), reference);
  // A turn about the fourth switch puts the third switch on the source cell.
  assert.throws(() => edit({ x: 9, z: 8 }, { x: 9, z: 8 }, "rotate"), reference);

  // A duplicate, an unrelated object and a turn about the source itself keep the rule in place.
  for (const next of [
    edit(source, { x: 14, z: 13 }, "duplicate"),
    edit({ x: 14, z: 4 }, { x: 15, z: 4 }, "move"),
    edit(source, source, "rotate"),
  ]) {
    assert.deepEqual(next.rules, level.rules);
    assert.equal(next.objects.find(p => p.x === source.x && p.z === source.z)?.channel, 1);
  }
  // Without the rule, the same moves are free.
  delete level.rules;
  assert.deepEqual(edit(source, { x: 11, z: 10 }, "move").objects[1], { ...toggle, ...source, channel: 2 });
});
