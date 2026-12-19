import assert from "node:assert/strict";
import test from "node:test";
import { game, levels, player } from "../examples/burrow/game.ts";
import { initial, type Point } from "../examples/burrowbound/game.ts";
import { distanceFields, solid } from "../src/level.ts";

test("each path agrees with forward BFS, including ties and isolated cells", () => {
  const fields = distanceFields(5, 4);
  assert.throws(() => fields([20], () => false), RangeError);
  for (const door of [true, false, true]) {
    const walls = new Set([10, 11, 13, 14, ...(door ? [12] : [])]);
    const read = fields([4, 0], i => walls.has(i));
    assert.equal(
      read,
      fields([0, 4, 4], i => walls.has(i)),
    );
    for (let start = 0; start < 20; start++) {
      const seen = new Set([start]);
      const queue = walls.has(start) ? [] : [{ i: start, d: 0 }];
      const goals = [];
      for (const { i, d } of queue) {
        if (i === 0 || i === 4) goals.push({ i, d });
        for (const n of [i - 5, i + 5, i - 1, i + 1]) {
          if (n < 0 || n >= 20 || Math.abs((n % 5) - (i % 5)) > 1 || walls.has(n) || seen.has(n)) continue;
          seen.add(n);
          queue.push({ i: n, d: d + 1 });
        }
      }
      const best = goals.sort((a, b) => a.d - b.d || a.i - b.i)[0];
      assert.equal(read(start).distance, best?.d ?? -1);
      let cell = start;
      for (let d = best?.d ?? 0; d > 0; d--) {
        const next = read(cell).next;
        assert.ok(
          !walls.has(next) &&
            Math.abs((cell % 5) - (next % 5)) + Math.abs(Math.floor(cell / 5) - Math.floor(next / 5)) === 1,
        );
        cell = next;
      }
      assert.equal(cell, best?.i ?? start);
      assert.equal(read(cell).next, -1);
    }
  }
});

test("Burrow Run players route to uncollected seeds", () => {
  const state = game.initial();
  const map = levels.get("meadow");
  assert.ok(map);
  const width = map.tiles[0]?.length ?? 0;
  const id = ({ x, y }: Point) => y * width + x;
  const read = distanceFields(width, map.tiles.length)(
    state.world.entities.filter(e => e.kind === "seed").map(id),
    i => solid(map, i % width, Math.floor(i / width)),
  );
  for (const slot of [0, 1]) assert.ok(read(id(player(state, slot))).distance > 0);
});

function chase() {
  const state = initial(283);
  const id = ({ x, y }: Point) => y * 17 + x;
  const walls = new Set(state.walls.map(id));
  const fields = distanceFields(17, 11);
  const spawns = Array.from({ length: 512 }, (_, i) => id(state.enemies[i % 2] as Point));
  let agents = spawns;
  const frames = [];
  let previous: ReturnType<typeof fields> | undefined,
    rebuilds = 0;
  const start = performance.now();
  for (let tick = 0; tick < 300; tick++) {
    const goals = state.players.map(id);
    if (tick >= 60) goals[0] = id(state.exit);
    const read = fields(goals, i => walls.has(i) || (tick >= 120 && tick < 180 && i === 72));
    if (previous !== read) rebuilds++;
    previous = read;
    agents = agents.map((i, k) => {
      const { next } = read(i);
      return next < 0 ? (spawns[k] ?? i) : next;
    });
    frames.push(agents);
  }
  console.log({ rebuilds, msPerTick: (performance.now() - start) / 300 });
  assert.equal(rebuilds, 4);
  return frames;
}
test("Burrowbound chase replays goal and door edits", () => assert.deepEqual(chase(), chase()));

test("blocked goals disappear without changing earlier fields", () => {
  assert.throws(() => distanceFields(0, 2), RangeError);
  const fields = distanceFields(2, 1);
  const open = fields([1], () => false);
  const closed = fields([1], i => i === 1);
  assert.deepEqual(closed(0), { distance: -1, next: -1 });
  assert.deepEqual(open(0), { distance: 1, next: 1 });
});

test("grid and goal limits apply before the obstacle scan", () => {
  assert.throws(() => distanceFields(1025, 1024), RangeError);
  assert.throws(() => distanceFields(1024, 1024)([-1], () => assert.fail()), RangeError);
});

test("the obstacle callback cannot change validated goals", () => {
  const goals = [0];
  const field = distanceFields(1, 1)(goals, () => {
    goals[0] = 1;
    return false;
  });
  assert.equal(field(0).distance, 0);
});
