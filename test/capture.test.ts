import assert from "node:assert/strict";
import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { createCapture } from "../examples/seed-dash/capture.ts";
import { type Field, game } from "../examples/seed-dash/game.ts";
import { gameId, rulesRevision } from "../examples/seed-dash/revision.ts";
import type { Snapshot } from "../src/game.ts";
import { createHost, createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";
import { decode } from "../src/server/match.ts";
import { peer } from "./room-peer.ts";
import { attachRoom } from "../src/server.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder, type Trace, validateTrace } from "../src/testing/trace.ts";
import { command } from "./cli-process.ts";

async function snapshot(socket: WebSocket): Promise<Snapshot<Field>> {
  const [raw] = await once(socket, "message");
  return JSON.parse(raw.toString());
}

// The server processes all earlier messages on this socket before it sends the pong.
async function flush(socket: WebSocket) {
  socket.ping();
  await once(socket, "pong");
}

async function setup(t: TestContext, rules = game) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const root = mkdtempSync(join(tmpdir(), "simwren-"));
  const directory = join(root, "traces");
  const server = createServer();
  const sockets = attachRoom(server, rules, createCapture(directory));
  async function stop() {
    const closed = Promise.all([once(sockets, "close"), once(server, "close")]);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await closed;
    assert.equal(server.listening, false);
    assert.equal(sockets.clients.size, 0);
  }
  t.after(async () => {
    try {
      if (server.listening) await stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    directory,
    sockets,
    stop,
    connect: (origin?: string) => new WebSocket(`ws://127.0.0.1:${address.port}/play`, { origin }),
    tick(...clients: WebSocket[]) {
      const views = clients.map(snapshot);
      t.mock.timers.tick(game.tickMs);
      return Promise.all(views);
    },
    async leaveLast(client: WebSocket) {
      assert.equal(sockets.clients.size, 1);
      const [peer] = sockets.clients;
      assert(peer);
      client.close();
      await once(peer, "close");
    },
  };
}

function captures(directory: string) {
  return readdirSync(directory).map(name => {
    assert.match(name, /^seed-dash-.*\.json$/);
    const path = join(directory, name);
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    const trace: unknown = JSON.parse(readFileSync(path, "utf8"));
    validateTrace(trace);
    assert.equal(trace.gameId, gameId);
    assert.equal(trace.rulesRevision, rulesRevision);
    assert.deepEqual(trace.initialState, game.initial());
    return trace.steps;
  });
}

test("each roster saves only the frames and results seen by the game", { timeout: 5000 }, async t => {
  const { connect, tick, leaveLast, directory } = await setup(t);
  const step = t.mock.method(game, "step");
  const a = connect();
  assert.deepEqual(await snapshot(a), {
    slot: 0,
    connected: [true, false],
    state: game.initial(),
    tick: 0,
    ack: 0,
  });
  a.send('{"x":3,"y":4}');
  await flush(a);
  await tick(a);
  a.send('{"x":5,"y":0}');
  await flush(a);

  const b = connect();
  const joined = await Promise.all([snapshot(a), snapshot(b)]);
  assert.deepEqual(
    joined.map(v => v.slot),
    [0, 1],
  );
  assert.deepEqual(joined[0]?.state, game.initial());
  const [solo] = captures(directory);
  assert.deepEqual(
    solo?.map(s => s.inputs),
    [[{ x: 3, y: 4 }, null]],
  );
  await tick(a, b);

  b.send('{"x":8,"y":6}');
  a.send('{"x":2,"y":4}');
  a.send('{"x":6,"y":4}');
  a.send("bad json");
  a.send('{"x":4,"y":3,"slot":1}');
  a.send(Buffer.from('{"x":1,"y":1}'));
  b.send('{"x":-1,"y":2}');
  await Promise.all([flush(a), flush(b)]);
  const [left, right] = await tick(a, b);
  // Every message counts toward the acknowledgement, including invalid and binary frames.
  assert.deepEqual(left, {
    slot: 0,
    connected: [true, true],
    state: step.mock.calls[2]?.result,
    tick: 2,
    ack: 7,
  });
  assert.deepEqual(right, { ...left, slot: 1, ack: 2 });
  await tick(a, b);
  b.send('{"x":0,"y":1}');
  await flush(b);
  a.close();
  assert.deepEqual(await snapshot(b), {
    slot: 1,
    connected: [false, true],
    state: game.initial(),
    tick: 0,
    ack: 3,
  });
  const match = captures(directory).find(steps => steps.length === 3);
  assert.deepEqual(
    match?.map(s => s.inputs),
    [
      [null, null],
      [
        { x: 6, y: 4 },
        { x: 8, y: 6 },
      ],
      [null, null],
    ],
  );
  assert.deepEqual(
    match,
    step.mock.calls.slice(1).map(call => ({
      inputs: call.arguments[1],
      expectedState: call.result,
    })),
  );

  await tick(b);
  await leaveLast(b);
  const saved = captures(directory);
  assert.equal(saved.length, 3);
  const last = [{ inputs: [null, null], expectedState: step.mock.calls[4]?.result }];
  assert.deepEqual(new Set(saved), new Set([solo, match, last]));
});

test("a round reset remains a step in the same trace", { timeout: 5000 }, async t => {
  const { connect, tick, leaveLast, directory } = await setup(t);
  const a = connect();
  let { state } = await snapshot(a);
  while (state.winner === null && state.tick < 100) {
    a.send(JSON.stringify(state.seed));
    await flush(a);
    const [view] = await tick(a);
    assert(view);
    state = view.state;
  }
  assert.equal(state.winner, 0);
  for (let i = 0; i < state.resetIn; i++) await tick(a);
  await leaveLast(a);
  const saved = captures(directory);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.length, state.tick + state.resetIn);
  assert.deepEqual(saved[0]?.at(-1)?.expectedState, game.initial());
});

test("a failed capture start still lets the client join and play", { timeout: 5000 }, async t => {
  const error = t.mock.method(console, "error", () => {});
  const { connect, tick, leaveLast } = await setup(t);
  const initial = game.initial();
  t.mock.method(game, "initial", () => ({ ...initial, tick: -0 }), { times: 1 });
  const a = connect();
  assert.deepEqual((await snapshot(a)).state, initial);
  const [view] = await tick(a);
  assert.equal(view?.state.tick, 1);
  await leaveLast(a);
  assert.equal(error.mock.callCount(), 1);
});

test("Seed Dash normalizes signed zero before simulation and capture", {
  timeout: 5000,
}, async t => {
  const error = t.mock.method(console, "error", () => {});
  const { connect, tick, leaveLast, directory } = await setup(t);
  const a = connect();
  await snapshot(a);
  await tick(a);
  const step = t.mock.method(game, "step");
  a.send('{"x":-0,"y":4}');
  await flush(a);
  const [moved] = await tick(a);
  assert.equal(moved?.state.birds[0]?.x, 0);
  const [next] = await tick(a);
  assert.equal(next?.state.tick, 3);
  await leaveLast(a);
  assert.equal(error.mock.callCount(), 0);
  const [saved] = captures(directory);
  assert.equal(saved?.length, 3);
  assert.deepEqual(step.mock.calls[0]?.arguments[1], [{ x: 0, y: 4 }, null]);
  assert.deepEqual(saved?.[1], { inputs: [{ x: 0, y: 4 }, null], expectedState: moved?.state });
});

// These rules have no normalizer. A modified client can send the text -0, which JSON.parse keeps.
const signed = '{"at":-0,"path":[-0.0,1,{"x":-1e-999}]}';
const unsigned = { at: 0, path: [0, 1, { x: 0 }] };
type Path = typeof unsigned;
const paths = {
  slots: 1,
  tickMs: 10,
  initial: () => ({ last: null as Path | null }),
  accepts: (value: unknown): value is Path => typeof value === "object" && value !== null && "at" in value,
  step: (state: { last: Path | null }, [input]: readonly (Path | null)[]) => ({ last: input ?? state.last }),
};

test("decode removes only the sign of zero", () => {
  assert(Object.is(decode("-0"), 0));
  assert.deepEqual(decode('[-1,-0,null,"-0",true]'), [-1, 0, null, "-0", true]);
  const value = decode('{"__proto__":{"a":-0}}');
  assert.deepEqual(Object.entries(value as object), [["__proto__", { a: 0 }]]);
  // The longest private frame can hold this depth.
  decode("[".repeat(1023) + "-0" + "]".repeat(1023));
  assert.throws(() => decode("-"), SyntaxError);
});

test("decode refuses a number that becomes infinite", () => {
  const long = "9".repeat(400);
  for (const text of ["1e999", "-1E+999", long, `{"a":[1,{"b":${long}}]}`])
    assert.throws(() => decode(text), SyntaxError);
  assert.deepEqual(decode('{"a":1.7e308,"b":"1e999"}'), { a: 1.7e308, b: "1e999" });
});

test("no client can send an infinite number to the rules of a room", { timeout: 5000 }, async t => {
  // This check is a common mistake. It is right for every number that JSON can store.
  const turning = {
    slots: 1,
    tickMs: 10,
    initial: () => ({ heading: 0, inputs: 0 }),
    accepts: (value: unknown): value is number => typeof value === "number",
    step: (state: { heading: number; inputs: number }, [input]: readonly (number | null)[]) => ({
      heading: (state.heading + (input ?? 0)) % 360,
      inputs: state.inputs + (input === null ? 0 : 1),
    }),
  };
  const rooms = createRoomHost(turning, {});
  for (const [server, hello, wrap] of [
    [createHost(turning, {}).server, "", (_: number, text: string) => text],
    [
      rooms.server,
      '{"type":"create"}',
      (sequence: number, input: string) =>
        `{"type":"input","epoch":1,"sequence":${sequence},"input":${input}}`,
    ],
  ] as const) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/play`);
    t.after(() => {
      socket.terminate();
      server.close();
    });
    let sent = false;
    const state = await new Promise(resolve => {
      socket.on("open", () => hello && socket.send(hello));
      socket.on("message", data => {
        const frame = JSON.parse(data.toString());
        if (frame.type === "seat") return socket.send('{"type":"ready"}');
        // The last command of a tick counts, so the second one must not replace the first.
        if (!sent) for (const [index, text] of ["90", "1e999"].entries()) socket.send(wrap(index + 1, text));
        sent = true;
        if (frame.state.inputs) resolve(frame.state);
      });
    });
    assert.deepEqual(state, { heading: 90, inputs: 1 });
  }
  await rooms.rooms.stop();
});

test("a single room and a private room decode -0 as 0, so the trace survives", { timeout: 5000 }, async t => {
  const error = t.mock.method(console, "error", () => {});
  const traces: Trace[] = [];
  const capture = (initialState: { last: Path | null }) => {
    const recorder = createTraceRecorder<{ last: Path | null }, Path>("paths", "1", initialState);
    return { record: recorder.record, finish: () => void traces.push(recorder.snapshot()) };
  };
  const single = createServer();
  const sockets = attachRoom(single, paths, capture);
  const rooms = createRoomHost(paths, {}, { capture });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    single.close();
  });
  single.listen(0, "127.0.0.1");
  await once(single, "listening");
  const address = single.address();
  assert(address && typeof address === "object");
  const { port, close } = await listenHost(rooms, 0, "127.0.0.1");
  t.after(close);

  const a = new WebSocket(`ws://127.0.0.1:${address.port}/play`);
  await once(a, "message");
  a.send(signed);
  for (;;) {
    const [raw] = await once(a, "message");
    if (JSON.parse(raw.toString()).state.last) break;
  }
  const [held] = sockets.clients;
  assert(held);
  a.close();
  await once(held, "close");

  const b = peer<{ last: Path | null }>(`ws://127.0.0.1:${port}/play`, { type: "create" });
  await b.until(frame => frame.phase === "playing");
  b.socket.send(`{"type":"input","epoch":${b.frame.epoch},"sequence":1,"input":${signed}}`);
  const { roomId } = await b.until(frame => frame.state.last !== null);
  assert(rooms.rooms.close(roomId));

  assert.equal(error.mock.callCount(), 0);
  assert.equal(traces.length, 2);
  for (const trace of traces) {
    const moved = trace.steps.find(step => step.inputs[0]);
    assert.deepEqual(moved?.inputs, [unsigned]);
    assert.deepEqual(moved?.expectedState, { last: unsigned });
  }
});

test("a record error discards only the affected trace", { timeout: 5000 }, async t => {
  const error = t.mock.method(console, "error", () => {});
  const { connect, tick, leaveLast, directory } = await setup(t);
  const a = connect();
  await snapshot(a);
  await tick(a);
  t.mock.method(game, "step", () => ({ ...game.initial(), tick: -0 }), { times: 1 });
  await tick(a);
  await tick(a);
  await leaveLast(a);
  assert.equal(error.mock.callCount(), 1);
  const b = connect();
  await snapshot(b);
  await tick(b);
  await leaveLast(b);
  const saved = captures(directory);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.length, 1);
});

test("capture refuses a linked directory or an exhausted file limit", t => {
  const root = mkdtempSync(join(tmpdir(), "simwren-storage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "traces");
  mkdirSync(directory, { mode: 0o700 });
  if (process.platform !== "win32") {
    const link = join(root, "link");
    symlinkSync(directory, link, "dir");
    assert.throws(() => createCapture(link)(game.initial()).finish(), /directory/);
    assert.throws(() => createCapture(link + "/")(game.initial()).finish(), /directory/);
    chmodSync(directory, 0o755);
    assert.throws(() => createCapture(directory)(game.initial()).finish(), /directory/);
    chmodSync(directory, 0o700);
    assert.deepEqual(readdirSync(directory), []);
  }
  for (let i = 0; i < 100; i++) writeFileSync(join(directory, `seed-dash-${i}.json`), "");
  assert.throws(() => createCapture(directory)(game.initial()).finish(), /limit/);
  assert.equal(readdirSync(directory).length, 100);
});

test("a failed save leaves prior files intact and starts the next capture", { timeout: 5000 }, async t => {
  const error = t.mock.method(console, "error", () => {});
  const { connect, tick, leaveLast, directory } = await setup(t);
  writeFileSync(directory, "keep");
  const a = connect();
  await snapshot(a);
  await tick(a);
  const b = connect();
  await Promise.all([snapshot(a), snapshot(b)]);
  assert.equal(error.mock.callCount(), 1);
  assert.equal(readFileSync(directory, "utf8"), "keep");
  rmSync(directory);
  await tick(a, b);
  a.close();
  await snapshot(b);
  assert.equal(captures(directory)[0]?.length, 1);
  await leaveLast(b);
  assert.deepEqual(
    captures(directory)
      .map(steps => steps.length)
      .sort(),
    [0, 1],
  );
});

test("a capture stops at the documented per-roster limit", () => {
  const state = game.initial();
  const capture = createCapture()(state);
  for (let i = 0; i < 14400; i++) capture.record([null, null], state);
  assert.throws(() => capture.record([null, null], state), /limit/);
});

test("the CLI replays both players' accepted moves after the host stops", { timeout: 15000 }, async t => {
  const { connect, tick, leaveLast, directory, stop } = await setup(t);
  const a = connect();
  await snapshot(a);
  const b = connect();
  await Promise.all([snapshot(a), snapshot(b)]);
  const inputs = [
    { x: 6, y: 4 },
    { x: 8, y: 4 },
  ];
  a.send(JSON.stringify(inputs[0]));
  b.send(JSON.stringify(inputs[1]));
  await Promise.all([flush(a), flush(b)]);

  const live = [];
  for (let n = 0; n < 5; n++) {
    const [left, right] = await tick(a, b);
    assert(left && right);
    assert.deepEqual(left.state, right.state);
    live.push(left.state);
  }
  assert.equal(live.at(-1)?.birds[0]?.score, 1);
  const left = once(a, "close");
  const reset = snapshot(b);
  a.close();
  await Promise.all([left, reset]);
  await Promise.all([once(b, "close"), leaveLast(b)]);
  await stop();
  assert.equal(a.readyState, WebSocket.CLOSED);
  assert.equal(b.readyState, WebSocket.CLOSED);

  const matches = readdirSync(directory)
    .map(name => join(directory, name))
    .filter(file => {
      const trace: unknown = JSON.parse(readFileSync(file, "utf8"));
      validateTrace(trace);
      return trace.steps.length > 0;
    });
  assert.equal(matches.length, 1);
  const [file] = matches;
  assert(file);
  const trace: unknown = JSON.parse(readFileSync(file, "utf8"));
  validateTrace(trace);
  assert.deepEqual(trace.steps[0]?.inputs, inputs);
  assert.deepEqual(
    trace.steps.map(step => step.expectedState),
    live,
  );
  assert.equal(command(["replay", file]).ticks, live.length);
  assert.deepEqual(command(["inspect", file, "--tick", "1"]), {
    ok: true,
    tick: 1,
    inputs,
    expectedState: live[0],
  });
});

test("a room can wait for all assigned players without accepting commands or recording idle steps", {
  timeout: 5000,
}, async t => {
  const rules = { ...game, requireFullRoom: true };
  const accepts = t.mock.method(rules, "accepts");
  const { connect, tick, directory, sockets } = await setup(t, rules);
  const a = connect();
  const waiting = await snapshot(a);
  assert.deepEqual(waiting.connected, [true, false]);
  const rejected = connect("https://other.invalid");
  assert.equal((await once(rejected, "close"))[0], 1008);
  a.send('{"x":6,"y":4}');
  await flush(a);
  assert.equal(accepts.mock.callCount(), 0);
  // The room handled the command by ignoring it, so the next snapshot acknowledges it.
  assert.deepEqual(await tick(a), [{ ...waiting, ack: 1 }]);
  const b = connect();
  await Promise.all([snapshot(a), snapshot(b)]);
  assert.deepEqual(captures(directory), [[]]);
  assert.equal((await once(connect(), "close"))[0], 4001);
  const [first] = await tick(a, b);
  assert.equal(first?.state.tick, 1);
  assert.deepEqual(first?.state.birds, game.initial().birds);
  a.send('{"x":6,"y":4}');
  await flush(a);
  const [left, right] = await tick(a, b);
  assert.deepEqual(left?.state, right?.state);
  assert.equal(left?.state.birds[0]?.x, 2);
  // Delay the peer's response to the close handshake past a room tick.
  const [, peer] = sockets.clients;
  assert(peer);
  b.pause();
  peer.close();
  assert.equal(peer.readyState, WebSocket.CLOSING);
  const calls = accepts.mock.callCount();
  a.send('{"x":7,"y":4}');
  await flush(a);
  assert.equal(accepts.mock.callCount(), calls);
  // The next tick frees the seat. The late close event does not reset the room again.
  assert.deepEqual(await tick(a), [{ ...waiting, ack: 3 }]);
  const ended = once(peer, "close");
  b.resume();
  await ended;
  assert.deepEqual(await tick(a), [{ ...waiting, ack: 3 }]);
  const replacement = connect();
  await Promise.all([snapshot(a), snapshot(replacement)]);
  const [next] = await tick(a, replacement);
  assert.deepEqual(next, { ...first, ack: 3 });
  const traces = captures(directory);
  assert.deepEqual(traces.map(trace => trace.length).sort(), [0, 0, 2]);
  assert.deepEqual(
    traces.find(trace => trace.length)?.map(step => step.inputs),
    [
      [null, null],
      [{ x: 6, y: 4 }, null],
    ],
  );
});

test("capture refuses unsafe room IDs before a file operation", () => {
  const start = createCapture();
  for (const value of ["", "../other", "any/path", "A".repeat(36)]) {
    assert.throws(() => start(game.initial(), value), /server-assigned UUID/);
  }
});

test("a private room reference selects its exact replay and tick across a reconnect", {
  timeout: 10_000,
}, async t => {
  const directory = mkdtempSync(join(tmpdir(), "simwren capture "));
  const host = createRoomHost({ ...game, tickMs: 20 }, {}, { capture: createCapture(directory) });
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(async () => {
    await close();
    rmSync(directory, { recursive: true, force: true });
  });
  const endpoint = "ws://127.0.0.1:" + port + "/play";
  async function start() {
    const a = peer<Field>(endpoint, { type: "create" });
    await a.until(f => f.phase === "waiting");
    const invite = a.seat.invite;
    assert(invite);
    const b = peer<Field>(endpoint, { type: "join", invite });
    await Promise.all([a, b].map(player => player.until(f => f.phase === "playing")));
    return { a, b, invite };
  }
  const { a, b, invite } = await start();
  const other = await start();
  a.send({ x: 6, y: 4 });
  const first = await b.until(f => f.state.birds[0]?.score === 1);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  const back = peer<Field>(endpoint, { type: "resume", token: a.seat.token });
  const resumed = await back.until(f => f.phase === "playing");
  assert.equal(resumed.roomId, first.roomId);
  assert.equal(resumed.state.birds[0]?.score, 1);
  back.send({ x: 0, y: 0 });
  const after = await b.until(f => f.state.birds[0]?.target.x === 0);
  assert.deepEqual(readdirSync(directory), []);
  assert(host.rooms.close(first.roomId));
  const name = (id: string) => "seed-dash-" + id + ".json";
  assert.deepEqual(readdirSync(directory), [name(first.roomId)]);
  assert(host.rooms.close(other.a.frame.roomId));
  assert.deepEqual(readdirSync(directory).sort(), [name(first.roomId), name(other.a.frame.roomId)].sort());
  const file = join(directory, name(first.roomId));
  const contents = readFileSync(file, "utf8");
  for (const secret of [first.roomId, invite, a.seat.token, b.seat.token, back.seat.token])
    assert(!contents.includes(secret));
  const trace: unknown = JSON.parse(contents);
  validateTrace(trace);
  assert(replayTrace(game, trace, rulesRevision).ok);
  for (const frame of [first, after]) {
    assert.deepEqual(trace.steps[frame.tick - 1]?.expectedState, frame.state);
  }
  assert.equal(captures(directory).length, 2);
});

test("Seed Dash keeps both a room trace and its recovered segment", t => {
  const path = mkdtempSync(join(tmpdir(), "simwren-segments-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const roomId = "13bcd900-a083-403f-84cf-afe5683d2401";
  const segmentId = "0ee7c628-e201-41b6-9592-45c853753724";
  const capture = createCapture(path);
  capture(game.initial(), roomId).finish();
  capture(game.initial(), roomId, { restored: true, recovery: { tick: 5, segmentId } }).finish();
  assert.deepEqual(readdirSync(path).sort(), [
    `${gameId}-${roomId}-from-5-${segmentId}.json`,
    `${gameId}-${roomId}.json`,
  ]);
});
