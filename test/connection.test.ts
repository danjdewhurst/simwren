import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocketServer } from "ws";
import { connect } from "../src/client/connection.ts";
import type { Snapshot } from "../src/game.ts";

test("the browser connection closes on invalid envelopes without logging the private payload", {
  timeout: 5000,
}, async t => {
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
        if (data.state !== null) throw new Error("Invalid view");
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
  assert.equal(diagnostics.length, 11);
  for (const args of diagnostics) {
    assert.deepEqual(args, ["Could not render the room snapshot. Check the host and client versions."]);
  }
});
