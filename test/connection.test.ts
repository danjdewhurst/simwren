import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { WebSocketServer } from "ws";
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
