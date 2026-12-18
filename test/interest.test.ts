import assert from "node:assert/strict";
import test from "node:test";
import { projectInterest } from "../src/game.ts";

test("privacy precedes explicit relevance and intersected region and 3D distance limits", () => {
  const entities = Object.freeze([0, 1, 2, 3, 4].map(id => Object.freeze({ id, secret: "private" })));
  const visited: number[] = [];
  const view = projectInterest(
    entities,
    ({ id }) => (id === 4 ? null : { id, region: id % 2, x: 3, y: 4, z: id }),
    {
      region: 0,
      distance: { from: { x: 0, y: 0 }, radius: 5 },
      relevant: entity => {
        assert(!("secret" in entity));
        visited.push(entity.id);
        return entity.id >= 3;
      },
    },
  );
  assert.deepEqual(visited, [0, 1, 2, 3]);
  assert.deepEqual(
    view.map(e => e.id),
    [0, 3],
  );
  assert.deepEqual(
    projectInterest(view, e => e, { region: 1 }),
    [view[1]],
  );
  assert.deepEqual(
    projectInterest(view, e => e, {}),
    view,
  );
  assert.deepEqual(
    projectInterest(view, e => e, { distance: { from: { x: 3, y: 4 }, radius: 0 } }),
    [view[0]],
  );
  for (const radius of [-1, Infinity, NaN]) {
    assert.throws(
      () => projectInterest(view, e => e, { distance: { from: { x: 3, y: 4 }, radius } }),
      RangeError,
    );
  }
});

test("interest includes exact boundaries and handles extreme distances", () => {
  const edge = { x: 9, y: 40, region: 1 };
  const select = (radius: number) =>
    projectInterest(
      [edge, { x: 0, y: 0, region: 2 }, { x: 1e-200, y: 0, region: 1 }, { x: 1e200, y: 0, region: 1 }],
      e => e,
      { region: 1, distance: { from: { x: 0, y: 0 }, radius } },
    );
  assert.deepEqual(select(0), []);
  assert.deepEqual(select(41), [edge, { x: 1e-200, y: 0, region: 1 }]);
  assert.deepEqual(select(1e199), select(41));
  assert.equal(select(1e200).length, 3);
});

test("near ties compare the original coordinates before subtraction rounds them", () => {
  for (const k of [2 ** 28 + 5, 1 + 5 / 2 ** 28, 2 ** -600, 2 ** 600]) {
    const edge = { x: 3 * k, y: 4 * k };
    const outside = { ...edge, z: Number.MIN_VALUE };
    assert.deepEqual(
      projectInterest([edge, outside], e => e, {
        distance: { from: { x: 0, y: 0 }, radius: 5 * k },
      }),
      [edge],
    );
  }
  assert.deepEqual(
    projectInterest([{ x: 1, y: 0 }], e => e, {
      distance: { from: { x: -Number.MIN_VALUE, y: 0 }, radius: 1 },
    }),
    [],
  );
});
