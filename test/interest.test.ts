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
