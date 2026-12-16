import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import test, { type TestContext } from "node:test";
import { compilerError } from "../src/dev.ts";
import { changedPaths, createDevTools } from "../src/devtools/server.ts";
import { acceptsHost, requireLocalHost } from "../src/server.ts";
import { maxTraceBytes } from "../src/trace-file.ts";

test("a compiler error names the first located file, line and column", () => {
  const output = [
    "/project/node_modules/simwren/dist/src/game.d.ts",
    "TSFILE: /project/dist/client.js",
    "client.ts(3,7): error TS2322: Type 'number' is not assignable to type 'string'.",
    "game.ts(9,1): error TS1005: ';' expected.",
  ].join("\n");
  assert.deepEqual(compilerError(output), {
    file: "client.ts",
    line: 3,
    column: 7,
    message: "TS2322: Type 'number' is not assignable to type 'string'.",
  });
  assert.equal(
    compilerError("rules/move.ts(12,4): error TS2304: Cannot find name 'x'.").file,
    "rules/move.ts",
  );
  assert.deepEqual(compilerError("error TS5023: Unknown compiler option 'foo'."), {
    message: "TS5023: Unknown compiler option 'foo'.",
  });
  assert.deepEqual(compilerError(""), {});
  assert.deepEqual(compilerError("game.ts(1,1): warning TS0000: not an error"), {});
});

test("changed paths use the replay path format and stop at the limit", () => {
  assert.deepEqual(changedPaths({ a: 1 }, { a: 1 }), []);
  assert.deepEqual(
    changedPaths(
      { tick: 1, birds: [{ x: 1 }, { x: 2 }], "odd key": 0, gone: true },
      { tick: 2, birds: [{ x: 1 }, { x: 3 }, { x: 4 }], "odd key": 1, added: null },
    ),
    // Object keys in lexical order, as replay compares them.
    ["$.added", "$.birds[1].x", "$.birds[2]", "$.gone", '$["odd key"]', "$.tick"],
  );
  assert.deepEqual(changedPaths([1, 2], [1]), ["$[1]"]);
  assert.deepEqual(changedPaths({ a: [] }, { a: {} }), ["$.a"]);
  assert.deepEqual(changedPaths(null, 0), ["$"]);
  const before = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i]));
  const after = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i + 1]));
  assert.equal(changedPaths(before, after).length, 200);
  assert.equal(changedPaths(before, after, 3).length, 3);
});

test("a dev host can check the Host header for a room that does not listen", async t => {
  const front = createServer();
  const room = createServer();
  requireLocalHost(front);
  requireLocalHost(room, front);
  front.listen(0, "127.0.0.1");
  await once(front, "listening");
  t.after(() => front.close());
  const address = front.address();
  assert(address && typeof address === "object");
  assert.equal(room.address(), null);
  assert(acceptsHost(room, "127.0.0.1:" + address.port));
  assert(acceptsHost(room, "localhost:" + address.port));
  assert(!acceptsHost(room, "127.0.0.1:" + (address.port + 1)));
  assert(!acceptsHost(room, "other.invalid:" + address.port));
});

const trace = {
  version: 1,
  gameId: "counter",
  rulesRevision: "1",
  initialState: { count: 0 },
  steps: [1, 2, 3].map(count => ({ inputs: [1], expectedState: { count } })),
};

async function serve(t: TestContext, replay = async () => ({ ok: true, ticks: 3 })) {
  const devtools = createDevTools({
    replay,
    scripts: { overlay: "dist/src/devtools/overlay.js", debugger: "dist/src/devtools/debugger.js" },
  });
  const server: Server = createServer((req, res) => {
    if (!devtools.handle(req, res)) res.writeHead(418).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    devtools.close();
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return { devtools, base: `http://127.0.0.1:${address.port}/simwren-dev/` };
}

const json = { "Content-Type": "application/json; charset=utf-8" };

test("developer routes inspect an opened trace and leave other paths to the game", async t => {
  const { base } = await serve(t);
  const root = base.replace("/simwren-dev/", "");
  assert.equal((await fetch(root + "/")).status, 418);
  assert.equal((await fetch(root + "/simwren-dev")).status, 418);
  const opened = await fetch(base + "trace", { method: "POST", headers: json, body: JSON.stringify(trace) });
  assert.deepEqual(await opened.json(), { ok: true, gameId: "counter", rulesRevision: "1", ticks: 3 });
  for (const tick of [0, 2, 3]) {
    const response = await fetch(base + "tick?n=" + tick);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(body, {
      ok: true,
      tick,
      inputs: tick ? [1] : null,
      expectedState: { count: tick },
      changes: tick ? ["$.count"] : [],
    });
  }
  const replayed = await fetch(base + "replay", { method: "POST", headers: json, body: "{}" });
  assert.deepEqual(await replayed.json(), { ok: true, ticks: 3 });
  const restored = { ...trace, restored: true };
  const again = await fetch(base + "trace", {
    method: "POST",
    headers: json,
    body: JSON.stringify(restored),
  });
  assert.equal((await again.json()).restored, true);
});

test("developer routes refuse oversized traces and report a failed replay", async t => {
  const { base } = await serve(t, async () => {
    throw new Error("private detail");
  });
  const large = await fetch(base + "trace", {
    method: "POST",
    headers: json,
    body: " ".repeat(maxTraceBytes + 1),
  }).catch(() => undefined);
  // The host answers 413, then closes the request. Either outcome refuses the upload.
  if (large) assert.equal(large.status, 413);
  const invalid = await fetch(base + "trace", { method: "POST", headers: json, body: "\xff" });
  assert.equal((await invalid.json()).code, "json");
  await fetch(base + "trace", { method: "POST", headers: json, body: JSON.stringify(trace) });
  const failed = await fetch(base + "replay", { method: "POST", headers: json, body: "{}" });
  assert.equal(failed.status, 500);
  const body = await failed.text();
  assert.equal(JSON.parse(body).code, "game");
  assert.doesNotMatch(body, /private detail/);
});

test("step timing separates the slowest ticks and streams build status", async t => {
  const { devtools, base } = await serve(t);
  const stream = await fetch(base + "events");
  const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = "";
  async function next(name: string) {
    for (;;) {
      const match = new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`).exec(text);
      if (match) {
        text = text.slice((match.index ?? 0) + match[0].length);
        return JSON.parse(match[1] ?? "null");
      }
      const { value, done } = await reader.read();
      assert(!done, "stream ended");
      text += decoder.decode(value, { stream: true });
    }
  }
  const first = await next("status");
  assert.deepEqual(first.build, { ok: true });
  assert.equal(first.simulation.steps, 0);
  for (const [tick, ms] of [
    [1, 0.5],
    [2, 4],
    [3, 0.25],
    [4, 4],
    [5, 9],
    [6, 1],
    [7, 2],
  ] as const)
    devtools.recordStep(ms, tick);
  const timed = await next("simulation");
  assert.equal(timed.steps, 7);
  assert.equal(timed.sampled, 7);
  assert.equal(timed.lastMs, 2);
  assert.equal(timed.maxMs, 9);
  assert.equal(timed.meanMs, 2.964);
  assert.deepEqual(timed.slowest, [
    { tick: 5, ms: 9 },
    { tick: 2, ms: 4 },
    { tick: 4, ms: 4 },
    { tick: 7, ms: 2 },
    { tick: 6, ms: 1 },
  ]);
  for (let tick = 8; tick <= 300; tick++) devtools.recordStep(0.1, tick);
  assert.equal(devtools.status().simulation.sampled, 240);
  assert.equal(devtools.status().simulation.steps, 300);

  devtools.failed({ ok: false, code: "build", reason: "Failed.", nextStep: "Fix it.", file: "game.ts" });
  assert.equal((await next("status")).build.file, "game.ts");
  devtools.reloaded(2);
  const reloaded = await next("status");
  assert.equal(reloaded.generation, 2);
  assert.deepEqual(reloaded.build, { ok: true });
  assert.equal(reloaded.simulation.steps, 0);
  devtools.close();
  for (;;) if ((await reader.read()).done) break;
});
