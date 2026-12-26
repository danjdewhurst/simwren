import assert from "node:assert/strict";
import test from "node:test";
import { game, hostedYard, site } from "../examples/construction/game.ts";
import { construction, type Edit, footprint } from "../src/construction.ts";
import { acceptsCommand, simulate } from "../src/game.ts";

const post = { kind: "support", x: 0, y: 0, vertical: false } as const;
const floor = { ...post, kind: "floor", y: 1 } as const;
const wall = { ...post, kind: "wall", vertical: true, y: 2 } as const;
const roof = { ...post, kind: "roof", y: 4 } as const;
const remove = { kind: "remove", x: 0, y: 0 } as const;
const other = { ...post, x: 5 };
const frames: (Edit | null)[][] = [
  [post, other],
  [null, floor],
  [wall, null],
  [null, roof],
];

test("slot order resolves simultaneous overlapping footprints and lost support", () => {
  const start = game.initial();
  const rival = { ...floor, y: 0 };
  assert.equal(acceptsCommand(game, start, 1, rival), true);
  const state = simulate(game, [[post, rival]]);
  assert.deepEqual(state.parts, [{ ...post, owner: 0 }]);
  assert.equal(acceptsCommand(game, state, 1, remove), false);
  assert.equal(acceptsCommand(game, state, 1, { ...remove, owner: 0 }), false);
  assert.equal(acceptsCommand(game, state, 0, { ...post, x: 1, owner: 1 }), false);
  assert.equal(acceptsCommand(game, state, 1, floor), true);
  assert.deepEqual(game.step(state, [remove, floor]), start);
  assert.equal(state.parts.length, 1);
});

test("restore and replay preserve a partial collapse across owners", () => {
  const saved = simulate(game, frames);
  const json = JSON.stringify(saved);
  const restored = site.restore(JSON.parse(json));
  assert.deepEqual(restored, saved);
  assert.equal(site.preview(restored, 0, remove).collapsed, 3);
  const end = simulate({ ...game, initial: () => restored }, [[remove, null]]);
  assert.deepEqual(end.parts, [{ ...other, owner: 1 }]);
  assert.deepEqual(simulate(game, JSON.parse(JSON.stringify([...frames, [remove, null]]))), end);
  assert.equal(JSON.stringify(restored), json);
  for (const invalid of [
    { ...saved, version: 2 },
    { ...saved, parts: saved.parts.slice(1) },
    { ...saved, parts: [...saved.parts, ...saved.parts] },
    { ...saved, parts: [{ ...post, owner: 2 }] },
  ])
    assert.throws(() => site.restore(invalid), /Invalid structure/);
});

test("a bridge survives on either end, even when its second support came later", () => {
  const state = simulate(game, [...frames, [{ ...post, x: 2 }, null], [remove, null]]);
  assert.deepEqual(site.restore(state), state);
  assert.equal(state.parts.length, 5);
  assert.equal(site.preview(state, 1, { ...remove, x: 2, y: 1 }).collapsed, 2);
  assert.equal(site.preview(state, 0, { ...post, y: 5 }).error, "support");
});

test("preview and host reject illegal placements before confirmation", () => {
  const state = simulate(game, frames);
  assert.deepEqual(footprint(wall), [
    { x: 0, y: 2 },
    { x: 0, y: 3 },
  ]);
  for (const [edit, reason] of [
    [{ ...floor, x: 8 }, "bounds"],
    [{ ...floor, x: 4, y: 3 }, "support"],
    [{ ...floor, x: 2 }, "overlap"],
    [{ ...post, y: 0.5 }, "invalid"],
    [remove, "owner"],
    [{ ...remove, x: 9 }, "empty"],
  ] as const) {
    assert.equal(site.preview(state, 1, edit).error, reason);
    assert.equal(acceptsCommand(game, state, 1, edit), false);
  }
  assert.equal(construction(10, 6, 2, 2).preview(state, 0, { ...post, x: 8 }).error, "limit");
  assert.throws(() => construction(0, 6, 2, 2), RangeError);
});

test("only complete JSON commands and stable integer coordinates enter a replay", () => {
  const state = game.initial();
  for (const edit of [
    { ...post, x: -0 },
    { ...post, y: -0 },
    Object.assign(Object.create({ kind: "support" }), { x: 0, y: 0, vertical: false, extra: true }),
  ]) {
    assert.equal(game.accepts(edit), false);
    assert.equal(site.preview(state, 0, edit).error, "invalid");
  }
  assert.equal(site.preview(state, -0, post).error, "invalid");
  assert.throws(() => site.restore({ version: 1, parts: [{ ...post, owner: -0 }] }), /Invalid structure/);
});

test("a roster reset invalidates a delayed build", () => {
  const host = hostedYard();
  const old = host.initial();
  const request = { match: old.match, edit: post };
  assert(!host.accepts(Object.assign(Object.create({ match: old.match }), { edit: post, extra: true })));
  assert(!host.accepts(Object.assign(Object.create({ edit: post }), { match: old.match, extra: true })));
  assert(acceptsCommand(host, old, 0, request));
  const fresh = host.initial();
  assert(!acceptsCommand(host, fresh, 0, request));
  assert.deepEqual(host.step(fresh, [request, null]), fresh);
});

test("simultaneous removals can exceed both individual collapse estimates", () => {
  const right = { ...remove, x: 2 };
  const bridge = simulate(game, [
    [post, { ...post, x: 2 }],
    [floor, null],
  ]);
  assert.equal(site.preview(bridge, 0, remove).collapsed, 0);
  assert.equal(site.preview(bridge, 1, right).collapsed, 0);
  assert.deepEqual(game.step(bridge, [remove, right]), game.initial());
});

test("each player has a separate construction quota on restore and build", () => {
  const single = construction(10, 6, 2, 1);
  const first = simulate(game, [[post, null]]);
  assert.equal(single.preview(first, 0, other).error, "limit");
  const both = single.preview(first, 1, other).next;
  assert(both);
  assert.deepEqual(single.restore(both), both);
  assert.throws(
    () =>
      single.restore(
        simulate(game, [
          [post, null],
          [other, null],
        ]),
      ),
    /Invalid structure/,
  );
});

test("removal and restore stay linear in the number of parts", () => {
  const count = 8192;
  const large = construction(count, 8, 1, count);
  let reads = 0;
  const parts = Array.from({ length: count }, (_, i) => ({
    ...post,
    owner: 0,
    y: i % 8,
    get x() {
      reads++;
      return i >> 3;
    },
  }));
  const result = large.preview({ version: 1, parts }, 0, remove);
  assert.equal(result.collapsed, 7);
  assert(reads < 50 * count, `${reads} reads`);
  // A quadratic restore of this yard takes several seconds.
  const before = process.cpuUsage();
  assert.equal(large.restore({ version: 1, parts }).parts.length, count);
  const { user, system } = process.cpuUsage(before);
  assert((user + system) / 1000 < 2000, "restore used 2 s or more of CPU time");
});
