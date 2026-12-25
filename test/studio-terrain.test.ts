import assert from "node:assert/strict";
import test from "node:test";
import { brush, line, paint } from "../examples/studio/terrain.ts";

const flat = (height = 0) => Array.from({ length: 17 }, () => Array.from({ length: 21 }, () => height));
/** Each changed cell as [x, z, height]. */
const changes = (before: number[][], after: number[][]) =>
  after.flatMap((row, z) => row.flatMap((height, x) => (height === before[z]?.[x] ? [] : [[x, z, height]])));

test("raise and lower change a cell once and stay in the allowed range", () => {
  const start = flat(1);
  const cell = { x: 4, z: 5 };
  assert.deepEqual(changes(start, paint(start, [cell, cell, { ...cell }], "raise")), [[4, 5, 1.25]]);
  assert.deepEqual(changes(start, paint(start, [cell, cell], "lower")), [[4, 5, 0.75]]);
  assert.deepEqual(start, flat(1), "the old heights stay");
  assert.deepEqual(paint(flat(3), [cell], "raise"), flat(3));
  assert.deepEqual(paint(flat(0), [cell], "lower"), flat(0));
  assert.deepEqual(
    paint(
      start,
      [
        { x: 21, z: 5 },
        { x: 0, z: 17 },
        { x: -1, z: 0 },
      ],
      "raise",
    ),
    start,
  );
});

test("level paints the given height", () => {
  const start = flat();
  assert.deepEqual(changes(start, paint(start, brush({ x: 0, z: 0 }, 3), "level", 1.5)), [
    [0, 0, 1.5],
    [1, 0, 1.5],
    [0, 1, 1.5],
    [1, 1, 1.5],
  ]);
});

test("smooth uses the old heights of the direct neighbours, in any order", () => {
  const start = flat();
  const row = start[8];
  assert(row);
  row[10] = 2;
  const cells = brush({ x: 10, z: 8 }, 3);
  const smooth = paint(start, cells, "smooth");
  // Each direct neighbour of the peak has one high neighbour of four. The corners have none.
  assert.deepEqual(changes(start, smooth), [
    [10, 7, 0.5],
    [9, 8, 0.5],
    [10, 8, 0],
    [11, 8, 0.5],
    [10, 9, 0.5],
  ]);
  assert.deepEqual(paint(start, cells.toReversed(), "smooth"), smooth);
  // A corner of the map has two neighbours.
  const corner = flat();
  corner[0]?.splice(1, 1, 1);
  assert.equal(paint(corner, [{ x: 0, z: 0 }], "smooth")[0]?.[0], 0.5);
});

test("a brush stays inside the map", () => {
  assert.deepEqual(brush({ x: 7, z: 3 }, 1), [{ x: 7, z: 3 }]);
  assert.equal(brush({ x: 7, z: 3 }, 5).length, 25);
  assert.equal(brush({ x: 0, z: 0 }, 5).length, 9);
  assert.deepEqual(brush({ x: 20, z: 16 }, 3), [
    { x: 19, z: 15 },
    { x: 20, z: 15 },
    { x: 19, z: 16 },
    { x: 20, z: 16 },
  ]);
});

test("a fast pointer leaves no gap", () => {
  assert.deepEqual(line({ x: 3, z: 3 }, { x: 3, z: 3 }), [{ x: 3, z: 3 }]);
  const corners: [number, number][] = [
    [20, 16],
    [20, 0],
    [0, 16],
    [13, 5],
    [4, 15],
  ];
  for (const [x, z] of corners) {
    const from = { x: 7, z: 8 };
    const cells = line(from, { x, z });
    assert.deepEqual(cells[0], from);
    assert.deepEqual(cells.at(-1), { x, z });
    for (const [i, cell] of cells.slice(1).entries()) {
      const last = cells[i];
      assert(last);
      assert.equal(Math.max(Math.abs(cell.x - last.x), Math.abs(cell.z - last.z)), 1);
    }
  }
});
