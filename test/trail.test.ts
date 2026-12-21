import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Cache, load, nearest, owner, type Region } from "../examples/trail/regions.ts";
import { hikers } from "../examples/trail/serve.ts";
import { generate, paint } from "../examples/terrain/landscape.ts";
import { acceptsCommand, simulate } from "../src/game.ts";

test("prefetch by distance, with one owner for corners and outer edges", () => {
  assert.equal(owner({ x: 128, z: 96 }), 47);
  assert.deepEqual(nearest({ x: 64, z: 48 }, 4), [28, 20, 27, 19]);
  assert.deepEqual(nearest({ x: 64, z: 48 }, 2, { x: 63, z: 48 }), [28, 27]);
});

test("a late cancelled pair cannot replace a retry or evict a live region", async () => {
  const requests: { id: number; signal: AbortSignal; resolve: (r: Region) => void }[] = [];
  const cache = new Cache((id, signal) => new Promise(resolve => requests.push({ id, signal, resolve })));
  cache.focus([28, 27]);
  cache.focus([28, 20]);
  assert.equal(requests[1]?.signal.aborted, true);
  cache.focus([28, 27]);
  assert.equal(requests.length, 2);
  requests[1]?.resolve({ receipt: "old" } as Region);
  await setImmediate();
  assert.equal(cache.ready.size, 0);
  assert.deepEqual(
    requests.map(r => r.id),
    [28, 27, 27],
  );
  requests[2]?.resolve({ receipt: "current" } as Region);
  await setImmediate();
  assert.equal(cache.ready.get(27)?.receipt, "current");
  cache.focus([28, 20]);
  assert.equal(cache.ready.size, 0);
  cache.focus([]);
  for (const r of requests) r.resolve({} as Region);
  assert(requests.every(r => r.id === 27 || r.signal.aborted));
});

test("host validates the destination pair, ownership and Studio walk rules", () => {
  const keys = Array.from({ length: 48 }, (_, i) => i.toString(16).padStart(64, "0"));
  const map = generate(116),
    game = hikers(map, keys),
    state = game.initial();
  const west = { x: 63, z: 48, receipt: keys[27] ?? "" };
  assert(!game.accepts({ x: 63, z: 48 }));
  assert(!acceptsCommand(game, state, 0, { ...west, receipt: keys[28] }));
  assert(!acceptsCommand(game, state, 1, { ...west }));
  assert(!acceptsCommand(game, state, 0, { ...west, x: 62 }));
  assert.deepEqual(simulate(game, [[west, null]]), [
    { x: 63, z: 48 },
    { x: 0, z: 0 },
  ]);
  assert.deepEqual(state, game.initial());
  const zero = game.normalizeInput?.({ x: -0, z: -0, receipt: keys[0] ?? "" });
  assert.deepEqual(zero, { x: 0, z: 0, receipt: keys[0] });
  for (const blocked of [
    paint(map, "River", west, 1),
    paint(paint(map, "Lower", west, 1), "Lower", west, 1),
  ]) {
    assert(!acceptsCommand(hikers(blocked, keys), state, 0, west));
  }
});

test("a failed tile releases its error stream before the request slot", async t => {
  let release = () => {};
  const cancellation = new Promise<void>(resolve => {
    release = resolve;
  });
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            return cancellation;
          },
        }),
        { status: 404 },
      ),
  );
  let settled = false;
  const failure = assert.rejects(load(1, new AbortController().signal), /ground/).then(() => {
    settled = true;
  });
  await setImmediate();
  assert(!settled);
  release();
  await failure;
});
