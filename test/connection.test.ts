import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { type WebSocket as Peer, WebSocketServer } from "ws";
import { connect } from "../src/client/connection.ts";
import type { Snapshot } from "../src/game.ts";
import { stubReportError } from "./report-error.ts";

const generic = "Could not render the room snapshot. Check the host and client versions.";

async function listen(t: TestContext) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
    Reflect.deleteProperty(globalThis, "location");
  });
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://127.0.0.1:" + address.port + "/"),
  });
  return server;
}

test("the browser connection closes on invalid envelopes without logging the private payload", {
  timeout: 5000,
}, async t => {
  const server = await listen(t);
  const reported = stubReportError(t);
  const failure = new Error("Invalid view");
  const diagnostics: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => diagnostics.push(args));
  const frame = { slot: 0, connected: [true, false], state: null };
  const ready = once(server, "connection", { signal: t.signal });
  const counts: number[] = [];
  let nested: number | false = false;
  const drawn = new EventTarget();
  const observed = connect(
    () => drawn.dispatchEvent(new Event("draw")),
    () => {},
    (dir, n) => {
      counts.push(n);
      if (dir === "tx" && counts.length === 1) nested = observed.send("next");
      throw new Error("observer failure");
    },
    () => {},
  );
  const [remote] = await ready;
  const notice = once(remote, "message", { signal: t.signal });
  remote.send(JSON.stringify(frame));
  await once(drawn, "draw", { signal: t.signal });
  assert.equal(counts.pop(), JSON.stringify(frame).length);
  observed.sendChat({ action: "join" }, undefined);
  assert.equal(observed.send("é"), 1);
  assert.equal(nested, 2);
  assert.deepEqual(counts, [4, 6]);
  assert.equal((await notice)[0].toString(), JSON.stringify("é"));
  observed.close();
  for (const bad of [
    "secret",
    null,
    { slot: 0, connected: [true] },
    { ...frame, slot: 1 },
    { ...frame, connected: [true, "secret"] },
    { ...frame, state: "secret" },
    { ...frame, tick: -1 },
    { ...frame, ack: "1" },
    { ...frame, tick: 1.5 },
    { ...frame, ack: 1.5 },
    { ...frame, tick: 2 ** 53 },
  ]) {
    const peer = once(server, "connection", { signal: t.signal });
    const received: Snapshot<unknown>[] = [];
    const closed = new EventTarget();
    const disconnected = once(closed, "disconnected", { signal: t.signal });
    const room = connect<unknown, number>(
      data => {
        if (data.state !== null) throw failure;
        received.push(data);
      },
      reason => closed.dispatchEvent(new Event(reason)),
    );
    const [socket] = await peer;
    socket.send(JSON.stringify(frame));
    const done = once(socket, "close", { signal: t.signal });
    socket.send(typeof bad === "string" ? bad : JSON.stringify(bad));
    const [code] = await done;
    assert.equal(code, 4002);
    await disconnected;
    assert.equal(room.send(1), false);
    assert.deepEqual(received, [frame]);
  }
  assert.equal(diagnostics.length, 10);
  for (const args of diagnostics) {
    assert.deepEqual(args, [generic]);
  }
  // Only the frame that reached draw has an error to report.
  assert.equal(reported.length, 1);
  assert.equal(reported[0], failure);
});

for (const kind of ["throws", "rejects"])
  for (const reporter of ["reportError", "console.error"])
    test(`a draw callback that ${kind} sends its error to ${reporter} once and closes`, {
      timeout: 5000,
    }, async t => {
      const server = await listen(t);
      // An error handler that closes the connection must not change the close code.
      const reported = stubReportError(t, reporter === "reportError", () => room.close());
      const logged: unknown[][] = [];
      t.mock.method(console, "error", (...args: unknown[]) => logged.push(args));
      const failure = new TypeError("score is undefined");
      const peer = once(server, "connection", { signal: t.signal });
      let room: { close(): void };
      const closed = new Promise<string>(resolve => {
        room = connect(() => {
          if (kind === "throws") throw failure;
          return Promise.reject(failure);
        }, resolve);
      });
      const [socket] = await peer;
      const done = once(socket, "close", { signal: t.signal });
      socket.send(JSON.stringify({ slot: 0, connected: [true], state: null }));
      const [code, text] = await done;
      assert.equal(code, 4002);
      assert.equal(text.toString(), "Invalid snapshot");
      assert.equal(await closed, "disconnected");
      const errors = reporter === "reportError" ? reported : logged.shift();
      assert.equal(errors?.length, 1);
      assert.equal(errors[0], failure);
      assert.deepEqual(logged, []);
    });

test("practice bots take real seats, answer once for each tick from their own view and stop alone", {
  timeout: 5000,
}, async t => {
  const server = await listen(t);
  const reported = stubReportError(t);
  t.mock.method(console, "error", () => {});
  const next = async () => (await once(server, "connection", { signal: t.signal }))[0] as Peer;
  const gone = (peer: Peer) => once(peer, "close", { signal: t.signal });
  const drawn = new EventTarget();
  const joined = next();
  const room = connect<string, string>(
    () => drawn.dispatchEvent(new Event("draw")),
    () => {},
  );
  const player = await joined;
  const failure = new Error("A broken bot");
  const seen: unknown[][] = [];
  const practice = room.practice(
    [0, 1, 2].map(slot => (view, tick) => {
      seen.push([slot, view, tick]);
      if (view === "broken") throw failure;
      return view === "wait" ? null : `move ${tick}`;
    }),
  );
  const show = async (connected: boolean[]) => {
    const draw = once(drawn, "draw", { signal: t.signal });
    player.send(JSON.stringify({ slot: 0, connected, state: "mine" }));
    await draw;
  };
  const frame = (slot: number, state: string, tick: number) =>
    JSON.stringify({ slot, connected: [true, true, true], state, tick });

  assert.equal(practice.start(), false, "No seat is known before the first snapshot");
  await show([true, true, true]);
  assert.equal(practice.start(), false, "The room is full");
  assert.equal(practice.active, 0);
  await show([true, false, false]);

  const bots: Peer[] = [];
  for (const active of [1, 2]) {
    const peer = next();
    assert.equal(practice.start(), true);
    assert.equal(practice.active, active);
    bots.push(await peer);
  }
  const [first, second] = bots;
  assert(first && second);
  const moves: string[] = [];
  first.on("message", data => moves.push(String(data)));
  const answered = once(first, "message", { signal: t.signal });
  // The same tick arrives twice, for example when another seat changes.
  for (const [state, tick] of [
    ["wait", 1],
    ["go", 2],
    ["go", 2],
  ] as const)
    first.send(frame(2, state, tick));
  await answered;
  const again = once(first, "message", { signal: t.signal });
  first.send(frame(2, "go", 3));
  await again;
  assert.deepEqual(moves, ['"move 2"', '"move 3"']);
  assert.deepEqual(seen, [
    [2, "wait", 1],
    [2, "go", 2],
    [2, "go", 3],
  ]);

  const broken = gone(second);
  second.send(frame(1, "broken", 3));
  await broken;
  assert.deepEqual(reported, [failure]);
  assert.equal(first.readyState, 1);
  assert.equal(player.readyState, 1);
  assert.equal(practice.active, 1);

  const stopped = gone(first);
  practice.stop();
  assert.equal(practice.active, 0);
  await stopped;
  assert.equal(player.readyState, 1);

  // The bots never outlive the player's own connection.
  const last = next();
  assert.equal(practice.start(), true);
  const orphan = gone(await last);
  player.close();
  await orphan;
  assert.equal(practice.active, 0);
  assert.equal(practice.start(), false);
});
