import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { get } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { WebSocket } from "ws";
import { game } from "../examples/seed-dash/game.ts";
import { createSeedDashHost } from "../examples/seed-dash/serve.ts";
import type { View } from "../examples/tide-call/game.ts";
import { createTideCallHost } from "../examples/tide-call/serve.ts";
import { createBurrowHost } from "../examples/burrow/serve.ts";
import { createBurrowboundHost } from "../examples/burrowbound/serve.ts";
import { createCastleHost } from "../examples/castle-crash/serve.ts";
import { createValleyHost } from "../examples/echo-valley/serve.ts";
import { createHarbourHost } from "../examples/harbour/serve.ts";
import { createYardHost } from "../examples/lantern-yard/serve.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { createWildwoodHost } from "../examples/wildwood/serve.ts";
import type { Snapshot } from "../src/game.ts";
import type { createHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";

async function start(t: TestContext, { server, sockets }: ReturnType<typeof createHost>) {
  t.after(async () => {
    const closed = Promise.all([once(sockets, "close"), once(server, "close")]);
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  return "127.0.0.1:" + address.port;
}

test("each 3D page loads a small Three.js that keeps its licence notice", async t => {
  const hosts = {
    castle: createCastleHost,
    harbour: createHarbourHost,
    studio: createStudioHost,
    valley: createValleyHost,
    wildwood: createWildwoodHost,
    yard: createYardHost,
  };
  for (const [name, create] of Object.entries(hosts)) {
    const address = await start(t, create());
    let bytes = 0;
    for (const file of ["three.core.js", "three.module.js"]) {
      const response = await fetch(`http://${address}/${file}`);
      assert.equal(response.status, 200, name);
      const code = await response.text();
      assert.match(code, /@license\s+\* Copyright [\d-]+ Three\.js Authors/, name);
      bytes += gzipSync(code).length;
    }
    // The readable files of Three.js 0.187.0 need 422 KB.
    assert(bytes < 220_000, `${name}: ${bytes} bytes after gzip`);
  }
});

test("an example names a used port or a missing file in one line", { timeout: 30000 }, async t => {
  const used = createServer().listen(0, "127.0.0.1");
  t.after(() => used.close());
  await once(used, "listening");
  const { port } = used.address() as AddressInfo;
  async function run(example: string, ...args: string[]) {
    const child = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", `examples/${example}/serve.ts`, ...args],
      { env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"], signal: t.signal },
    );
    const [out, err, [code]] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      once(child, "exit"),
    ]);
    return { out, err, code };
  }
  const busy = {
    out: "",
    err: `Cannot listen on port ${port}. Set PORT to another port, or to 0 for a free port.\n`,
    code: 1,
  };
  const [leap, studio, missing] = await Promise.all([
    run("lantern-leap"),
    run("studio"),
    run("studio", "no-such-level.json"),
  ]);
  assert.deepEqual(leap, busy);
  assert.deepEqual(studio, busy);
  assert.deepEqual(missing, {
    out: "",
    err: 'File not found: "no-such-level.json". Check the path.\n',
    code: 1,
  });
  // A host that other code starts still gives the original error.
  await assert.rejects(listenHost(createSeedDashHost(), port, "127.0.0.1"), {
    code: "EADDRINUSE",
    syscall: "listen",
    port,
  });
});

test("an example host refuses a website that points its own name at this computer", {
  timeout: 30000,
}, async t => {
  await Promise.all(
    ["seed-dash/serve.ts", "tide-call/serve.ts", "seed-dash/chat-host.ts", "lantern-leap/serve.ts"].map(
      async file => {
        const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", `examples/${file}`], {
          env: { ...process.env, PORT: "0" },
          stdio: ["ignore", "pipe", "inherit"],
        });
        t.after(() => child.kill());
        const [line] = await once(createInterface({ input: child.stdout }), "line", { signal: t.signal });
        const port = Number(/ready on port (\d+)$/.exec(line)?.[1]);
        assert(port, line);
        const status = async (host: string) => {
          const request = get({ host: "127.0.0.1", port, headers: { Host: host } });
          const [response] = await once(request, "response", { signal: t.signal });
          response.resume();
          return response.statusCode;
        };
        const seat = async (host: string) => {
          const socket = new WebSocket(`ws://127.0.0.1:${port}/play`, {
            headers: { Host: host, Origin: `http://${host}` },
          });
          t.after(() => socket.terminate());
          return Promise.race([
            once(socket, "message").then(() => "seat"),
            once(socket, "close").then(([code]) => code),
          ]);
        };
        const foreign = `game.invalid:${port}`;
        assert.deepEqual([await status(foreign), await seat(foreign)], [403, 1008], file);
        for (const own of [`127.0.0.1:${port}`, `localhost:${port}`])
          assert.deepEqual([await status(own), await seat(own)], [200, "seat"], file);
      },
    ),
  );
});

test("hosts serve only their explicit browser assets", { timeout: 5000 }, async t => {
  const seedDash = await start(t, createSeedDashHost());
  const tideCall = await start(t, createTideCallHost());
  const burrow = await start(t, createBurrowHost());
  const burrowbound = await start(t, createBurrowboundHost());
  const connection = [
    "/src/client/connection.js",
    "text/javascript",
    "dist/src/client/connection.js",
  ] as const;
  const sites = [
    [
      seedDash,
      [
        ["/", "text/html", "examples/seed-dash/index.html"],
        ["/client.js", "text/javascript", "dist/examples/seed-dash/client.js"],
        ["/src/client/ui.js", "text/javascript", "dist/src/client/ui.js"],
        ["/src/input.js", "text/javascript", "dist/src/input.js"],
        ["/src/predict.js", "text/javascript", "dist/src/predict.js"],
        ["/game.js", "text/javascript", "dist/examples/seed-dash/game.js"],
        ["/motion.js", "text/javascript", "dist/examples/seed-dash/motion.js"],
        connection,
      ],
    ],
    [
      tideCall,
      [
        ["/", "text/html", "examples/tide-call/index.html"],
        ["/client.js", "text/javascript", "dist/examples/tide-call/client.js"],
        ["/bot.js", "text/javascript", "dist/examples/tide-call/bot.js"],
        ["/ui.css", "text/css", "examples/tide-call/ui.css"],
        ["/sea.webp", "image/webp", "examples/tide-call/sea.webp"],
        ["/coast.webp", "image/webp", "examples/tide-call/coast.webp"],
        ["/cards.webp", "image/webp", "examples/tide-call/cards.webp"],
        connection,
      ],
    ],
    [
      burrow,
      [
        ["/", "text/html", "examples/burrow/index.html"],
        ["/client.js", "text/javascript", "dist/examples/burrow/client.js"],
        ["/game.js", "text/javascript", "dist/examples/burrow/game.js"],
        ["/levels.js", "text/javascript", "dist/examples/burrow/levels.js"],
        ["/render.js", "text/javascript", "dist/examples/burrow/render.js"],
        ["/player-names.js", "text/javascript", "dist/examples/player-names.js"],
        ["/walk.js", "text/javascript", "dist/examples/walk.js"],
        ["/glide.js", "text/javascript", "dist/examples/glide.js"],
        ["/src/level.js", "text/javascript", "dist/src/level.js"],
        ["/src/client/ui.js", "text/javascript", "dist/src/client/ui.js"],
        ["/src/client/assets.js", "text/javascript", "dist/src/client/assets.js"],
        ["/assets/sprites", "image/png", "examples/burrow/assets/sprites.png"],
        connection,
      ],
    ],
    [
      burrowbound,
      [
        ["/", "text/html", "examples/burrowbound/index.html"],
        ["/client.js", "text/javascript", "dist/examples/burrowbound/client.js"],
        ["/game.js", "text/javascript", "dist/examples/burrowbound/game.js"],
        ["/art.js", "text/javascript", "dist/examples/burrowbound/art.js"],
        ["/walk.js", "text/javascript", "dist/examples/walk.js"],
        ["/glide.js", "text/javascript", "dist/examples/glide.js"],
        ["/src/client/audio.js", "text/javascript", "dist/src/client/audio.js"],
        ["/src/client/ui.js", "text/javascript", "dist/src/client/ui.js"],
        connection,
      ],
    ],
  ] as const;
  // Every relative import in a served module must resolve to another served path.
  for (const [host, files] of sites) {
    const served = new Set(files.map(([path]) => path as string));
    for (const [path, type, file] of files) {
      if (type !== "text/javascript") continue;
      for (const [, target] of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*"(\.{1,2}\/[^"]+)"/g)) {
        const resolved = new URL(target as string, "http://" + host + path).pathname;
        assert(served.has(resolved), `${host}${path} imports unserved ${resolved}`);
      }
    }
  }
  for (const [host, files] of sites) {
    for (const [path, type, file] of files) {
      const response = await fetch("http://" + host + path, { signal: t.signal });
      assert.equal(response.status, 200);
      const mime = type.startsWith("text/") ? type + "; charset=utf-8" : type;
      assert.equal(response.headers.get("content-type"), mime);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(file));
    }
    const foreign = host === tideCall ? "/game.js" : "/cards.webp";
    const extra =
      host === burrow
        ? ["/match.js", "/revision.js", "/src/game.js", "/sprites.js", "/assets/sprites.png", "/assets.json"]
        : [];
    for (const path of [
      foreign,
      "/match.js",
      "/serve.js",
      "/package.json",
      "/.simwren/traces/match.json",
      ...extra,
    ]) {
      const response = await fetch("http://" + host + path, { signal: t.signal });
      assert.equal(response.status, 404);
      assert.equal(await response.text(), "");
    }
  }
});

test("Burrow Run lists its sprite sheet for the browser asset loader", { timeout: 5000 }, async t => {
  const host = await start(t, createBurrowHost());
  const response = await fetch(`http://${host}/simwren-assets.json`, { signal: t.signal });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    version: 1,
    assets: [{ name: "sprites", type: "sheet", frameWidth: 16, frameHeight: 16, url: "/assets/sprites" }],
  });
});

test("Seed Dash starts through a linked directory and keeps captures private", { timeout: 5000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-host-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ["examples", "dist"]) symlinkSync(resolve(path), join(cwd, path), "junction");
  const child = spawn(process.execPath, ["dist/examples/seed-dash/serve.js"], {
    cwd,
    env: { ...process.env, PORT: "0", SIMWREN_CAPTURE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const address = once(createInterface({ input: child.stderr }), "line", { signal: t.signal });
  const clients: WebSocket[] = [];
  try {
    const lines = createInterface({ input: child.stdout });
    const [ready] = await once(lines, "line", { signal: t.signal });
    const match = /^Seed Dash ready on port (\d+)$/.exec(ready);
    assert(match);
    const host = "127.0.0.1:" + match[1];
    assert.deepEqual(await address, [`Open http://${host}/ on this computer.`]);
    for (const slot of [0, 1]) {
      const socket = new WebSocket("ws://" + host + "/play");
      clients.push(socket);
      const [raw] = await once(socket, "message", { signal: t.signal });
      assert.deepEqual(JSON.parse(raw.toString()), {
        slot,
        connected: [true, slot === 1],
        state: game.initial(),
        tick: 0,
        ack: 0,
      });
    }
    const directory = join(cwd, ".simwren/traces");
    const [file] = readdirSync(directory);
    assert(file);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, file), "utf8")).initialState, game.initial());
    const response = await fetch("http://" + host + "/.simwren/traces/" + file, { signal: t.signal });
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  } finally {
    for (const client of clients) client.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill();
      await closed;
    }
  }
});

async function connect(host: string, signal: AbortSignal) {
  const socket = new WebSocket("ws://" + host + "/play");
  const messages: Snapshot<View>[] = [];
  let sent = 0;
  let tick = 0;
  // Check the transport counters here. The tests compare the rest of each snapshot exactly.
  socket.on("message", raw => {
    const { tick: next, ack, ...message } = JSON.parse(raw.toString());
    assert(Number.isSafeInteger(next) && (next >= tick || next === 0));
    assert.equal(ack, sent);
    tick = next;
    messages.push(message);
  });
  await once(socket, "open", { signal });

  // The pong follows all earlier commands and snapshots on this connection.
  async function flush() {
    const pong = once(socket, "pong", { signal });
    socket.ping();
    await pong;
  }
  return {
    socket,
    async send(...commands: unknown[]) {
      for (const command of commands) socket.send(JSON.stringify(command));
      sent += commands.length;
      await flush();
    },
    async read() {
      await flush();
      assert.equal(messages.length, 1);
      const message = messages.shift();
      assert(message);
      return message;
    },
  };
}

type Table = Pick<View, "dealId" | "round" | "scores" | "last" | "winner" | "rematch">;

function snapshot(
  table: Table,
  slot: number,
  hand: number[],
  pending: number | null = null,
  connected = [true, true],
): Snapshot<View> {
  const { dealId, round } = table;
  return {
    slot,
    connected,
    state: {
      ...table,
      hand,
      pending,
      tide: round % 2 === 1 ? "flood" : "ebb",
      actions: pending === null ? hand.map(card => ({ dealId, round, card })) : [],
    },
  };
}

function fresh(message: Snapshot<View>, slot: number, connected: boolean[]) {
  const { dealId, hand } = message.state;
  assert.match(dealId, /^[a-f0-9]{64}$/);
  assert.equal(hand.length, 5);
  assert(hand.every(card => Number.isInteger(card) && card >= 1 && card <= 15));
  assert.deepEqual(
    hand,
    [...new Set(hand)].sort((a, b) => a - b),
  );
  const table: Table = {
    dealId,
    round: 1,
    scores: [0, 0],
    last: null,
    winner: null,
    rematch: [false, false],
  };
  assert.deepEqual(message, snapshot(table, slot, hand, null, connected));
  return table;
}

test("Tide Call keeps choices private and scores each of five reveals once", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const host = await start(t, createTideCallHost());
  const a = await connect(host, t.signal);
  const solo = fresh(await a.read(), 0, [true, false]);
  const b = await connect(host, t.signal);
  const [left, right] = await Promise.all([a.read(), b.read()]);
  const table = fresh(left, 0, [true, true]);
  assert.notEqual(table.dealId, solo.dealId);
  assert.deepEqual(fresh(right, 1, [true, true]), table);
  const first = left.state.hand;
  const second = right.state.hand;
  assert.equal(new Set([...first, ...second]).size, 10);
  const { dealId } = table;
  async function tick(leftCard: number | null = null, rightCard: number | null = null) {
    t.mock.timers.tick(100);
    assert.deepEqual(await Promise.all([a.read(), b.read()]), [
      snapshot(table, 0, first, leftCard),
      snapshot(table, 1, second, rightCard),
    ]);
  }

  for (let round = 1; round <= 5; round++) {
    const [x, alternate] = first;
    const [y] = second;
    assert(x && y);
    const one = { dealId, round, card: x };
    const two = { dealId, round, card: y };
    await a.send(two, { ...one, slot: 1 });
    await b.send(one, { ...two, slot: 0 });
    await tick();
    if (round === 1) {
      assert(alternate);
      await Promise.all([a.send({ ...one, card: alternate }, one), b.send(two)]);
    } else if (round % 2 === 1) {
      await a.send(one, two);
      await tick(x);
      await a.send(one, { ...one, card: alternate });
      await tick(x);
      await b.send(two, two);
    } else {
      await b.send(two);
      await tick(null, y);
      await a.send(one);
    }
    const winner = (round % 2 === 1 ? x > y : x < y) ? 0 : 1;
    table.last = { round, cards: [x, y], winner };
    table.scores[winner]++;
    first.shift();
    second.shift();
    if (round === 5) table.winner = table.scores[0] > table.scores[1] ? 0 : 1;
    else table.round++;
    await tick();

    // Retry both plays and a card still owned by slot 0 with the previous round number.
    await a.send(one, { ...one, card: alternate });
    await b.send(two);
    await tick();
  }
  assert.equal(table.scores[0] + table.scores[1], 5);

  // One request waits. The second one deals again without a new connection.
  const ask = { dealId, rematch: true };
  await a.send(ask);
  table.rematch = [true, false];
  await tick();
  await a.send(ask);
  await tick();
  await b.send(ask);
  t.mock.timers.tick(100);
  const [mine, theirs] = await Promise.all([a.read(), b.read()]);
  const again = fresh(mine, 0, [true, true]);
  assert.notEqual(again.dealId, dealId);
  assert.deepEqual(fresh(theirs, 1, [true, true]), again);
  assert.equal(new Set([...mine.state.hand, ...theirs.state.hand]).size, 10);
  await Promise.all([a.send(ask, { dealId, round: 1, card: mine.state.hand[0] }), b.send(ask)]);
  t.mock.timers.tick(100);
  assert.deepEqual(await Promise.all([a.read(), b.read()]), [mine, theirs]);

  const reset = once(b.socket, "message", { signal: t.signal });
  a.socket.close();
  await reset;
  const remaining = await b.read();
  assert.notEqual(fresh(remaining, 1, [false, true]).dealId, dealId);
  await b.send(remaining.state.actions[0]);
  t.mock.timers.tick(100);
  const locked = await b.read();
  assert.deepEqual(locked, {
    ...remaining,
    state: { ...remaining.state, pending: remaining.state.hand[0], actions: [] },
  });
});

test("Tide Call replaces deals on roster changes and rejects old commands", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const host = await start(t, createTideCallHost());
  const a = await connect(host, t.signal);
  const initial = await a.read();
  const solo = fresh(initial, 0, [true, false]);
  const card = initial.state.hand[0];
  assert(card);
  await a.send(initial.state.actions[0]);
  t.mock.timers.tick(100);
  assert.deepEqual(await a.read(), snapshot(solo, 0, initial.state.hand, card, [true, false]));

  const b = await connect(host, t.signal);
  const left = await a.read();
  const joined = fresh(left, 0, [true, true]);
  assert.deepEqual(fresh(await b.read(), 1, [true, true]), joined);
  await a.send(left.state.actions[0]);
  const reset = once(a.socket, "message", { signal: t.signal });
  b.socket.close();
  await reset;
  const alone = await a.read();
  const departed = fresh(alone, 0, [true, false]);
  t.mock.timers.tick(100);
  assert.deepEqual(await a.read(), alone);

  const c = await connect(host, t.signal);
  const [next, replacement] = await Promise.all([a.read(), c.read()]);
  const rejoined = fresh(next, 0, [true, true]);
  assert.deepEqual(fresh(replacement, 1, [true, true]), rejoined);
  assert.equal(new Set([solo.dealId, joined.dealId, departed.dealId, rejoined.dealId]).size, 4);

  // Only the deal ID is stale. The round and card are legal in the new roster.
  await a.send(left.state.actions[0], { ...next.state.actions[0], dealId: joined.dealId });
  await c.send({ ...replacement.state.actions[0], dealId: departed.dealId });
  t.mock.timers.tick(100);
  assert.deepEqual(await Promise.all([a.read(), c.read()]), [next, replacement]);
});
