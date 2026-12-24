import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocket } from "ws";
import { generate, parseLandscape, sample, paint, tile } from "../examples/terrain/landscape.ts";
import { route, walker, canStep } from "../examples/terrain/game.ts";
import { terrainHost } from "../examples/terrain/serve.ts";
import { createMatch } from "../src/server/match.ts";
import { simulate } from "../src/game.ts";
import { heightAt } from "../src/world3d.ts";

const center = { x: 64, z: 48 },
  east = { x: 65, z: 48 };
test("seed, edits and shared tile edges survive JSON", () => {
  const base = generate(116);
  assert.deepEqual(generate(116), base);
  assert.notDeepEqual(generate(117).heights, base.heights);
  const raised = paint(base, "Raise", center, 4);
  assert.equal(sample(raised, center), Math.round((sample(base, center) + 1) * 100) / 100);
  const trees = paint(raised, "Forest", center, 8);
  assert.deepEqual(trees, paint(raised, "Forest", center, 8));
  assert.ok(trees.cover.flat().includes("pine"));
  const map = paint(trees, "River", center, 2);
  assert.deepEqual(map, paint(map, "River", center, 2));
  assert.equal(sample(map, center), Math.round((sample(raised, center) - 2) * 100) / 100);
  assert.deepEqual(parseLandscape(JSON.parse(JSON.stringify(map))), map);
  for (const col of [3, 4])
    for (const row of [2, 3]) {
      const t = tile(map, col, row);
      for (let i = 0; i <= 32; i++) {
        const z = row * 16 + i / 2,
          x = col * 16 + i / 2;
        assert.equal(heightAt(t.world, 64, z), sample(map, { x: 64, z }));
        assert.equal(heightAt(t.world, x, 48), sample(map, { x, z: 48 }));
      }
      assert.equal(t.cover[48 - row * 16]?.[64 - col * 16], "river");
    }
  assert.throws(() => tile(map, 8, 0));
  assert.throws(() => generate(-1));
  for (const bad of [{ version: 2 }, { heights: [] }, { cover: [[]] }, { seed: 0.5 }])
    assert.throws(() => parseLandscape({ ...map, ...bad }));
  map.heights[0]?.splice(0, 1, Infinity);
  assert.throws(() => parseLandscape(map));
});
test("path and collision agree after edits", () => {
  const map = generate(116);
  assert.deepEqual(route(map, center, east), [east]);
  const blocked = paint(map, "River", east, 1);
  const start = { x: 63, z: 48 };
  assert.deepEqual(route(blocked, start, center), []);
  assert.equal(canStep(blocked, start, center), false);
  const clear = paint(blocked, "Clear", east, 1);
  assert.equal(canStep(clear, start, center), false);
  const trees = paint(map, "Forest", center, 8);
  const z = trees.cover.findIndex(row => row.includes("pine"));
  const x = trees.cover[z]?.indexOf("pine") ?? 0;
  assert.equal(canStep(trees, { x: x - 1, z }, { x, z }), false);
  assert.equal(canStep(paint(trees, "Clear", { x, z }, 1), { x: x - 1, z }, { x, z }), true);
  const game = walker(map);
  assert.equal(game.accepts({ x: 1.1, z: 1 }), false);
  assert.deepEqual(game.step(game.initial(), [{ x: 70, z: 48 }]), game.initial());
});
test("equal routes prefer east, west, south, north and leave out the start", () => {
  const map = generate(116);
  map.heights = map.heights.map(row => row.map(() => 0));
  const p = (x: number, z: number) => ({ x, z });
  assert.deepEqual(route(map, center, p(65, 49)), [east, p(65, 49)]);
  assert.deepEqual(route(map, center, p(63, 47)), [p(63, 48), p(63, 47)]);
  assert.deepEqual(route(map, center, center), []);
});
test("host serves every module that the page imports", { timeout: 5000 }, async t => {
  const { server, sockets } = terrainHost();
  // Wait, because the next test mocks clearInterval and this host must still clear its own timer.
  t.after(async () => {
    const closed = once(server, "close");
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const modules = new Set([`http://127.0.0.1:${address.port}/client.js`]);
  for (const url of modules) {
    const response = await fetch(url, { signal: t.signal });
    assert.equal(response.status, 200, url);
    for (const [, target] of (await response.text()).matchAll(/(?:from|import)\s*"(\.{1,2}\/[^"]+)"/g))
      modules.add(new URL(target as string, url).href);
  }
  assert([...modules].some(url => url.endsWith("/src/level.js")));
});
test("host and replay follow the edited Studio samples across a seam", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const original = paint(generate(116), "Raise", center, 5);
  const json = JSON.stringify(original);
  const { server, sockets } = terrainHost(JSON.parse(json));
  t.after(async () => {
    const closed = once(server, "close");
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const socket = new WebSocket("ws://127.0.0.1:" + address.port + "/play");
  const game = walker(parseLandscape(JSON.parse(json)));
  const frames: (typeof center)[][] = [];
  for (const [i, p] of [center, east, center, { x: 63, z: 48 }].entries()) {
    if (i > 0) {
      socket.send(JSON.stringify(p));
      frames.push([p]);
    }
    let state: ReturnType<typeof game.initial>;
    do {
      const message = once(socket, "message");
      t.mock.timers.tick(game.tickMs);
      const [raw] = await message;
      state = JSON.parse(raw.toString()).state;
      if (state.x !== p.x) assert.deepEqual(state, simulate(game, frames.slice(0, -1)));
    } while (state.x !== p.x);
    assert.deepEqual(state, simulate(game, frames));
    assert.equal(state.y, sample(original, p));
  }
});

test("a metre step works both ways and an illegal target cannot displace a queued move", () => {
  const map = generate(116);
  const row = map.heights[48];
  assert(row);
  row[64] = 1.24;
  row[65] = 2.24;
  assert(canStep(map, center, east));
  assert(canStep(map, east, center));
  const game = walker(map);
  const match = createMatch(game);
  const far = { x: 70, z: 48 };
  match.queue(0, east);
  match.queue(0, far);
  match.advance();
  assert.deepEqual(match.snapshot(0, [true]).state, simulate(game, [[east]]));
  assert.throws(() => simulate(game, [[far]]), /Invalid input/);
  row[65] = 2.25;
  assert(!canStep(map, center, east));
  assert(!canStep(map, east, center));
});

test("a signed zero from the wire leaves a state that a trace can record", () => {
  const game = walker(generate(116));
  const match = createMatch(game, undefined, false, { state: { x: 1, z: 48, y: 0 }, tick: 0 });
  const map = generate(116);
  assert(canStep(map, { x: 1, z: 48 }, { x: 0, z: 48 }));
  match.queue(0, JSON.parse('{"x":-0,"z":48}'));
  match.advance();
  assert(Object.is(match.state.x, 0));
});

test("outer vertices retain exact heights even with steep neighbouring cells", () => {
  const map = generate(116);
  map.heights[12]?.splice(127, 2, -100, 90.01);
  map.heights[13]?.splice(127, 2, -99.97, 91.01);
  const a = { x: 128, z: 12 },
    b = { x: 128, z: 13 };
  assert.equal(sample(map, a), 90.01);
  assert.equal(sample(map, b), 91.01);
  assert(canStep(map, a, b));
  assert(canStep(map, b, a));
});
