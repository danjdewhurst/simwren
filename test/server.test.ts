import { createPredictor } from "../src/predict.ts";
import { motion } from "../examples/seed-dash/motion.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { WebSocket } from "ws";
import { game, type Field } from "../examples/seed-dash/game.ts";
import type { Snapshot } from "../src/game.ts";
import { attachRoom, heartbeat, limitMessages, retainMatch } from "../src/server.ts";

type View = Snapshot<Field>;
function until(socket: WebSocket, match: (view: View) => boolean) {
  return new Promise<View>(resolve => {
    function receive(raw: Buffer) {
      const view = JSON.parse(raw.toString()) as View;
      if (match(view)) {
        socket.off("message", receive);
        resolve(view);
      }
    }
    socket.on("message", receive);
  });
}

test("server owns slots, ignores invalid commands and resets on leave", { timeout: 5000 }, async t => {
  const server = createServer();
  const sockets = attachRoom(server, { ...game, tickMs: 10 });
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const connect = () => new WebSocket("ws://127.0.0.1:" + address.port + "/play");
  const a = connect();
  assert.equal((await until(a, () => true)).slot, 0);
  const b = connect();
  assert.equal((await until(b, () => true)).slot, 1);
  assert.equal((await once(connect(), "close"))[0], 4001);

  a.send("bad json");
  a.send(JSON.stringify({ x: 6, y: 4, slot: 1 }));
  const idle = await until(b, v => v.state.tick >= 3);
  assert.deepEqual(idle.state.birds, game.initial().birds);
  a.send(JSON.stringify(idle.state.seed));
  const scored = (v: View) => v.state.birds[0]?.score === 1;
  const [left, right] = await Promise.all([until(a, scored), until(b, scored)]);
  assert.deepEqual(left.state, right.state);
  assert.equal(right.state.birds[1]?.score, 0);
  a.close();
  const solo = await until(b, v => !v.connected[0]);
  assert.deepEqual(solo.state, game.initial());
  assert.equal((await until(connect(), () => true)).slot, 0);
});

for (const phase of ["validation", "step", "snapshot"]) {
  test(`a thrown ${phase} callback stops only its own room`, () => {
    execFileSync(process.execPath, ["test/room-failure.ts", phase], { timeout: 10000, stdio: "pipe" });
  });
}

test("cadence acknowledges skipped steps and closes a congested peer", { timeout: 5000 }, async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const server = createServer();
  const frames: unknown[] = [];
  const sockets = attachRoom(server, { ...game, tickMs: 20, cadence: { every: 2 } }, () => ({
    record(inputs) {
      frames.push(inputs);
    },
    finish() {},
  }));
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const client = new WebSocket("ws://127.0.0.1:" + address.port + "/play");
  const initial = await until(client, () => true);
  const [remote] = sockets.clients;
  assert(remote);
  const predictor = createPredictor({ ...motion, tickMs: 20 });
  predictor.receive(initial, 0);
  const target = { x: 6, y: 4 };
  predictor.input(1, target, 1);
  client.send(JSON.stringify(target));
  await once(remote, "message");
  now = 40;
  const next = await until(client, () => true);
  assert.equal(next.tick, 2);
  assert.equal(next.ack, 1);
  predictor.receive(next, now);
  assert.equal(predictor.stats().pending, 0);
  assert.deepEqual(frames, [
    [target, null],
    [null, null],
  ]);
  Object.defineProperty(remote, "bufferedAmount", { value: 65537 });
  now = 80;
  await once(client, "close");
});

/** Run a room with short liveness checks. */
async function shortChecks<State, Input>(
  t: TestContext,
  ms: number,
  rules: Parameters<typeof attachRoom<State, Input>>[1],
) {
  t.mock.property(heartbeat, "ms", ms);
  const server = createServer();
  const sockets = attachRoom(server, rules);
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "ws://127.0.0.1:" + address.port + "/play";
  return { server, sockets, url, connect: (autoPong = true) => new WebSocket(url, { autoPong }) };
}

test("a silent peer loses its seat at the second check and a waiting player joins", {
  timeout: 10000,
}, async t => {
  const { connect } = await shortChecks(t, 400, { ...game, tickMs: 10 });
  const live = connect();
  await until(live, () => true);
  const silent = connect(false);
  let pings = 0;
  silent.on("ping", () => pings++);
  assert.equal((await until(silent, () => true)).slot, 1);
  await until(live, view => view.connected[1] === true);
  assert.equal((await once(connect(), "close"))[0], 4001);

  const reset = until(live, view => !view.connected[1]);
  assert.equal((await once(silent, "close"))[0], 1006);
  assert.equal(pings, 1);
  assert.deepEqual((await reset).state, game.initial());
  const next = connect();
  const joined = await until(next, () => true);
  assert.deepEqual([joined.slot, joined.connected], [1, [true, true]]);

  for (let i = 0; i < 3; i++) await Promise.all([once(live, "ping"), once(next, "ping")]);
  const later = await until(next, () => true);
  assert.deepEqual(later.connected, [true, true]);
});

test("a peer that never finishes the close handshake frees its seat at once", { timeout: 5000 }, async t => {
  const { connect, sockets } = await shortChecks(t, 60_000, { ...game, tickMs: 10 });
  const live = connect();
  await until(live, () => true);
  const half = connect();
  assert.equal((await until(half, () => true)).slot, 1);
  await until(live, view => view.connected[1] === true);
  const old = [...sockets.clients][1];
  assert(old);
  // A paused socket sends its close frame but never reads the reply or the end of the connection.
  const reset = until(live, view => !view.connected[1]);
  half.pause();
  half.close();
  assert.deepEqual((await reset).state, game.initial());
  const next = connect();
  assert.equal((await until(next, () => true)).slot, 1);
  // The late close of the old connection does not free the new player's seat.
  assert.equal(old.readyState, WebSocket.CLOSING);
  const ended = once(old, "close");
  half.terminate();
  await ended;
  const { tick = 0 } = await until(next, () => true);
  assert.deepEqual((await until(next, view => (view.tick ?? 0) > tick + 1)).connected, [true, true]);
});

test("a player whom the server disconnects cannot command the next player's bird", {
  timeout: 5000,
}, async t => {
  const { connect, sockets } = await shortChecks(t, 60_000, { ...game, tickMs: 10 });
  const live = connect();
  await until(live, () => true);
  const old = connect();
  await until(old, () => true);
  const [, server] = sockets.clients;
  assert(server);
  // The old browser does not read the close frame, so it can still send.
  const freed = until(live, view => !view.connected[1]);
  old.pause();
  server.close(1000);
  await freed;
  const next = connect();
  const { slot, state } = await until(next, () => true);
  assert.equal(slot, 1);
  const received = once(server, "message");
  old.send(JSON.stringify(state.seed));
  await received;
  const { tick = 0 } = await until(next, () => true);
  const later = await until(next, view => (view.tick ?? 0) > tick + 2);
  assert.deepEqual(later.state.birds[1], state.birds[1]);
  assert.equal(later.ack, 0);
  old.terminate();
});

test("a retained match keeps its state when a silent peer loses its seat", { timeout: 5000 }, async t => {
  const resets: number[] = [];
  const { server, connect } = await shortChecks(t, 100, {
    slots: 2,
    tickMs: 10,
    initial: () => 0,
    accepts: (_value): _value is never => false,
    step: (n: number) => n + 1,
    resetSeat(n: number, slot: number) {
      resets.push(slot);
      return n;
    },
  });
  retainMatch(server);
  const live = connect();
  await until(live, () => true);
  const silent = connect(false);
  const joined = await until(silent, () => true);
  await until(live, view => view.connected[1] === true);
  const alone = await until(live, view => !view.connected[1]);
  assert(Number(alone.state) > Number(joined.state));
  assert.deepEqual(resets, [0, 1, 1]);
});

test("a stalled server reads a late pong before it drops the peer", { timeout: 10000 }, async t => {
  const { sockets, url } = await shortChecks(t, 100, { ...game, tickMs: 10 });
  // The client runs on its own thread, so it answers while the server stalls.
  const client = new Worker(
    `const { WebSocket } = require("ws");
    const { parentPort, workerData } = require("node:worker_threads");
    new WebSocket(workerData).on("close", code => parentPort.postMessage(code));`,
    { eval: true, workerData: url },
  );
  t.after(() => client.terminate());
  const [peer] = (await once(sockets, "connection")) as [WebSocket];
  const ping = peer.ping.bind(peer);
  const lost = once(peer, "close").then(() => assert.fail("The server dropped a responsive peer."));
  let checks = 0;
  t.mock.method(peer, "ping", () => {
    ping();
    checks++;
    // Stall after the socket reads of this turn, so the next check is due before the pong is read.
    setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300));
  });
  while (checks < 3) await Promise.race([once(peer, "pong"), lost]);
});

test("the liveness timer never holds the process and stops with the server", async t => {
  const intervals = t.mock.method(globalThis, "setInterval");
  const cleared = t.mock.method(globalThis, "clearInterval");
  const { server, sockets } = await shortChecks(t, 12345, game);
  const timer = intervals.mock.calls.find(call => call.arguments[1] === 12345)?.result;
  assert(timer);
  assert.equal(timer.hasRef(), false);
  const stopped = () => cleared.mock.calls.some(call => call.arguments[0] === timer);
  assert(!stopped());
  sockets.close();
  server.close();
  await once(server, "close");
  assert(stopped());
});

test("a message flood costs only its own connection the seat", { timeout: 10000 }, async t => {
  const { connect } = await shortChecks(t, 15000, { ...game, tickMs: 10 });
  const live = connect();
  await until(live, () => true);
  const flooder = connect();
  await until(flooder, view => view.slot === 1);
  // Messages that queue while the server stalls stay within the budget.
  for (let i = 0; i < 9000; i++) flooder.send("0");
  await until(flooder, view => view.ack === 9000);
  const closed = once(flooder, "close");
  for (let i = 0; i < 30000; i++) flooder.send("0");
  assert.equal((await closed)[0], 1006);
  const after = await until(live, view => !view.connected[1]);
  await until(live, view => view.state.tick > after.state.tick + 3);
  assert.equal(live.readyState, WebSocket.OPEN);
  const next = connect();
  assert.equal((await until(next, () => true)).slot, 1);
});

test("the message budget follows the batch limit, refills and counts control frames", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  function connection(rules: Parameters<typeof limitMessages>[1]) {
    const socket = new EventEmitter() as WebSocket;
    let dropped = false;
    socket.terminate = () => {
      dropped = true;
    };
    limitMessages(socket, rules);
    return (count: number, event = "message") => {
      for (let i = 0; i < count; i++) socket.emit(event);
      return dropped;
    };
  }
  const slow = connection({ tickMs: 100, batch: { limit: 8 } });
  assert.equal(slow(16000), false);
  // One second returns 2000 messages.
  now += 1000;
  assert.equal(slow(2000), false);
  assert.equal(slow(1), true);
  // Idle time never saves more than eight seconds.
  const idle = connection({ tickMs: 100 });
  now += 60000;
  assert.equal(idle(16000), false);
  assert.equal(idle(1), true);
  // 64 commands and a receipt every 16 ms need 4063 a second, and the budget is four times that.
  const fast = connection({ tickMs: 16, batch: { limit: 64 } });
  assert.equal(fast(130000), false);
  assert.equal(fast(1), true);
  // A seat at its full rate keeps its connection when 25 seconds of messages arrive at once.
  for (const [tickMs, limit] of [
    [1, 1],
    [5, 1],
    [16, 8],
    [16, 64],
    [20, 1],
    [100, 256],
  ] as const) {
    const stalled = connection({ tickMs, batch: { limit } });
    assert.equal(stalled(Math.ceil((25_000 / tickMs) * (limit + 1))), false, `${tickMs} ms, ${limit}`);
  }
  for (const event of ["ping", "pong"]) {
    const send = connection({ tickMs: 20 });
    assert.equal(send(16000, event), false);
    assert.equal(send(1, event), true);
  }
});
