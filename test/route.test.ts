import assert from "node:assert/strict";
import test from "node:test";
import { createRandom } from "../src/random.ts";
import { findRoute } from "../src/level.ts";

type Cell = { x: number; y: number };
const key = ({ x, y }: Cell) => `${x},${y}`;
const around = ({ x, y }: Cell) => [
  { x: x + 1, y },
  { x: x - 1, y },
  { x, y: y + 1 },
  { x, y: y - 1 },
];
const line = (goal: number, limit?: number) =>
  findRoute(0, { goal: n => n === goal, steps: n => (n < 9 ? [n + 1] : []), key: n => n, limit });

test("the route leaves out the start, ends at the goal and separates arrival from no route", () => {
  assert.deepEqual(line(3), [1, 2, 3]);
  assert.deepEqual(line(0), []);
  assert.equal(line(10), null);
});

test("equal routes follow the order of steps", () => {
  const goal = (p: Cell) => p.x === 2 && p.y === 2;
  const start = { x: 0, y: 0 };
  assert.deepEqual(findRoute(start, { goal, key, steps: around })?.map(key), ["1,0", "2,0", "2,1", "2,2"]);
  const reversed = (p: Cell) => around(p).reverse();
  assert.deepEqual(findRoute(start, { goal, key, steps: reversed })?.map(key), ["0,1", "0,2", "1,2", "2,2"]);
});

test("a wall between two cells and a start between cells change the route", () => {
  const steps = (p: Cell) =>
    (Number.isInteger(p.x)
      ? around(p)
      : [
          { x: Math.floor(p.x), y: p.y },
          { x: Math.ceil(p.x), y: p.y },
        ]
    ).filter(q => q.y >= 0 && q.y < 2 && q.x >= 0 && q.x < 3 && !(p.y === 0 && q.y === 0 && p.x + q.x === 3));
  const route = findRoute({ x: 0.5, y: 0 }, { goal: p => p.x === 2 && p.y === 0, key, steps });
  assert.deepEqual(route?.map(key), ["1,0", "1,1", "2,1", "2,0"]);
});

test("random graphs give the first of the shortest routes and the same result each time", () => {
  const random = createRandom(7);
  for (let round = 0; round < 200; round++) {
    const edges = Array.from({ length: 8 }, () =>
      Array.from({ length: random.integer(4) }, () => random.integer(8)),
    );
    const before = structuredClone(edges);
    const goals = new Set([random.integer(8), random.integer(8)]);
    // List every route of each length in step order. The first one that arrives is the answer.
    let routes: number[][] = [[]];
    let expected: number[] | null = null;
    for (let length = 0; length < 8 && !expected; length++) {
      expected = routes.find(route => goals.has(route.at(-1) ?? 0)) ?? null;
      routes = routes.flatMap(route => (edges[route.at(-1) ?? 0] ?? []).map(next => [...route, next]));
    }
    const search = () =>
      findRoute(0, {
        goal: n => goals.has(n),
        key: n => n,
        *steps(n) {
          yield* edges[n] ?? [];
        },
      });
    assert.deepEqual(search(), expected);
    assert.deepEqual(search(), expected);
    assert.deepEqual(edges, before);
  }
});

test("the limit counts the start and each new node, and stops an endless search", () => {
  assert.deepEqual(line(3, 4), [1, 2, 3]);
  assert.throws(() => line(3, 3), RangeError);
  assert.deepEqual(line(0, 1), []);
  assert.equal(line(10, 10), null);
  assert.throws(() => line(10, 9), RangeError);
  let calls = 0;
  const endless = (limit?: number) =>
    findRoute(0, {
      goal: () => false,
      key: n => n,
      limit,
      steps(n) {
        calls++;
        return [n + 1];
      },
    });
  assert.throws(() => endless(), /65536/);
  assert.equal(calls, 65_536);
  assert.throws(() => endless(65_537), /65537/);
  assert.equal(calls, 65_536 + 65_537);
  assert.deepEqual(line(3, 1_048_576), [1, 2, 3]);
});

test("an invalid limit or key fails", () => {
  const unused = () => assert.fail();
  for (const limit of [0, -1, 1.5, Number.NaN, Infinity, 1_048_577, "9" as never, null as never])
    assert.throws(() => findRoute(0, { goal: unused, steps: unused, key: unused, limit }), RangeError);
  for (const bad of [Number.NaN, Infinity, undefined as never, {} as never]) {
    const find = (key: (n: number) => number) =>
      findRoute(0, { goal: n => n === 2, steps: n => [n + 1], key });
    assert.throws(() => find(() => bad), TypeError);
    assert.throws(() => find(n => (n === 1 ? bad : n)), TypeError);
  }
});

test("callbacks keep their receiver and their errors reach the caller", () => {
  class Grid {
    size = 3;
    goal(n: number) {
      return n === this.size;
    }
    steps(n: number) {
      return [n + 1].filter(next => next <= this.size);
    }
    key(n: number) {
      return n * this.size;
    }
  }
  assert.deepEqual(findRoute(0, new Grid()), [1, 2, 3]);
  const failure = new Error("broken rule");
  const steps = () => {
    throw failure;
  };
  assert.throws(() => findRoute(0, { goal: () => false, key: n => n, steps }), failure);
});
