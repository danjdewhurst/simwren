import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { createGame, type Move, type State } from "../examples/studio/game.ts";
import { readExport } from "../examples/studio/read.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { sample } from "../examples/studio/sample.ts";
import { simulate, type Snapshot } from "../src/game.ts";

test("both players collect gems in Sunrise Grove and replay the win", () => {
  const game = createGame(sample);
  const frames: (Move | null)[][] = [];
  function walk(steps: number, first: Move | null, second: Move | null = null) {
    for (let i = 0; i < steps; i++) frames.push([first, second]);
  }
  walk(12, { x: 0, z: -1 }, { x: 1, z: 0 });
  walk(4, { x: -1, z: 0 }, { x: 1, z: 0 });
  walk(16, { x: -1, z: 0 });
  walk(20, { x: 0, z: -1 });
  walk(44, { x: 1, z: 0 });
  const initial = game.initial();
  let state = initial;
  for (const frame of frames) state = game.step(state, frame);
  assert.deepEqual(initial, game.initial());
  assert.deepEqual(state.collected, [true, true, true, true, true]);
  assert(state.won);
  assert.deepEqual(game.step(state, [{ x: 1, z: 1 }, null]), state);
  assert.deepEqual(simulate(game, JSON.parse(JSON.stringify(frames))), state);
});

test("studio rejects malformed moves and stops players at imported colliders", () => {
  const game = createGame({ ...sample, objects: [{ asset: "crate", x: 10, z: 12 }] });
  for (const value of [
    null,
    {},
    [],
    { x: 2, z: 0 },
    { x: 1, z: -0.5 },
    { x: "1", z: 0 },
    { x: 1, z: 0, won: true },
  ])
    assert.equal(game.accepts(value), false);
  const state = simulate(
    game,
    Array.from({ length: 8 }, () => [{ x: 1, z: 0 }, null]),
  );
  assert(state.players[0] && state.players[0].x > 9 && state.players[0].x < 9.3);
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return join(dir, "export.json");
}

const entry = "dist/examples/studio/serve.js";

test("studio refuses invalid or oversized exports before it listens", t => {
  const path = fixture(t);
  for (const [content, pattern] of [
    ["{unknown_test_value}", /Invalid UTF-8 or JSON/],
    [" ".repeat(4 * 1024 * 1024 + 1), /4 MiB/],
  ] as const) {
    writeFileSync(path, content);
    assert.throws(() => readExport(path), pattern);
  }
  for (const input of [{}, { projectVersion: 2 }]) assert.throws(() => createStudioHost(input), /version/i);
  writeFileSync(path, "{}");
  const child = spawnSync(process.execPath, [entry, path], { encoding: "utf8", timeout: 30_000 });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /version/);
});

async function startStudio(t: TestContext, input: unknown) {
  const path = fixture(t);
  writeFileSync(path, JSON.stringify(input));
  const child = spawn(process.execPath, [entry, path], {
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => {
    child.kill();
  });
  const lines = createInterface({ input: child.stdout });
  const { value: line } = await lines[Symbol.asyncIterator]().next();
  assert(line, "Studio host exited before startup");
  const match = /^Studio ready on port (\d+)$/.exec(line);
  assert(match);
  return `127.0.0.1:${match[1]}`;
}

/** A host in this process whose ticks run only when the test asks. */
async function hostStudio(t: TestContext, input: unknown) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { server, sockets } = createStudioHost(input);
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
  return `127.0.0.1:${address.port}`;
}

test("studio serves the validated project and hosts its second level when selected", {
  timeout: 10000,
}, async t => {
  const { assets, version, ...grove } = sample;
  const start = { ...grove, name: "One gem", gems: [{ x: 10, z: 12 }] };
  const project = {
    projectVersion: 1,
    assets,
    start: "one",
    levels: [
      { id: "grove", ...grove },
      { id: "one", ...start },
    ],
  };
  const host = await hostStudio(t, { ...project, ignored: "omit me" });
  assert.deepEqual(await (await fetch(`http://${host}/project.json`)).json(), project);
  assert.deepEqual(await (await fetch(`http://${host}/level.json`)).json(), { version, assets, ...start });
  for (const path of [
    "/src/level.js",
    "/src/project3d.js",
    "/src/rules3d.js",
    "/workspace.js",
    "/editor-ui.js",
    "/editor-session.js",
    "/object-inspector.js",
    "/play-session.js",
  ]) {
    const response = await fetch(`http://${host}${path}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /javascript/);
  }
  const socket = new WebSocket(`ws://${host}/play`);
  t.after(() => socket.terminate());
  const [bytes] = await once(socket, "message", { signal: t.signal });
  assert.deepEqual(JSON.parse(bytes.toString()).state.collected, [false]);
});

test("studio host serves and plays the exported level", { timeout: 10000 }, async t => {
  const level = { ...sample, name: "One gem", gems: [{ x: 10, z: 12 }] };
  const host = await startStudio(t, { ...level, ignored: "omit me" });
  const response = await fetch(`http://${host}/level.json`);
  assert.deepEqual(await response.json(), level);
  const socket = new WebSocket(`ws://${host}/play`);
  t.after(() => socket.terminate());
  async function snapshot(): Promise<Snapshot<State>> {
    const [bytes] = await once(socket, "message", { signal: t.signal });
    return JSON.parse(bytes.toString());
  }
  const first = await snapshot();
  assert.deepEqual(first.state.collected, [false]);
  socket.send(JSON.stringify({ x: 1, z: 0 }));
  let frame = await snapshot();
  while (frame.state.players[0]?.x === 9) frame = await snapshot();
  assert.equal(frame.state.players[0]?.x, 9.25);
  assert.equal(frame.state.won, false);
  socket.send(JSON.stringify({ x: 1, z: 0 }));
  while (!frame.state.won) frame = await snapshot();
  assert.deepEqual(frame.state.collected, [true]);
});

test("Studio owns custom outcomes and clears them for a new roster", { timeout: 10000 }, async t => {
  const level = structuredClone(puzzle);
  const handler = level.rules?.handlers[0];
  assert(handler);
  handler.actions = [{ add: "count", amount: 1 }, { outcome: "loss" }];
  const host = await hostStudio(t, level);
  function join() {
    const socket = new WebSocket(`ws://${host}/play`);
    t.after(() => socket.terminate());
    return socket;
  }
  async function read(socket: WebSocket): Promise<Snapshot<State>> {
    const message = once(socket, "message", { signal: t.signal });
    t.mock.timers.tick(50);
    const [data] = await message;
    return JSON.parse(data.toString());
  }
  const first = join();
  await read(first);
  first.send(JSON.stringify({ x: 1, z: 0, won: true }));
  let response = await read(first);
  while (response.ack !== 1) response = await read(first);
  let state = response.state;
  assert.equal(state.won, false);
  assert.equal(state.players[0]?.x, 2);
  while (!state.custom?.lost) {
    first.send(JSON.stringify({ x: 1, z: 0 }));
    state = (await read(first)).state;
  }
  assert.equal(state.custom.variables.count, 1);
  const reset = (await read(join())).state;
  assert.equal(reset.custom?.lost, false);
  assert.equal(reset.custom?.variables.count, 0);
});
