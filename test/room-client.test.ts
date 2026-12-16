import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { WebSocketServer } from "ws";
import {
  connectRoom,
  type Admission,
  type RoomClose,
  type RoomSnapshot,
  type Seat,
} from "../src/client/rooms.ts";
import { createRoomHost } from "../src/server/host.ts";
import { game, type Field, type Point } from "../examples/seed-dash/game.ts";

function locationAt(t: TestContext, port: number) {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://127.0.0.1:" + port + "/"),
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "location");
  });
}

function player(t: TestContext, request: Admission) {
  const changed = new EventTarget();
  let current: RoomSnapshot<Field> | undefined;
  let credentials: Seat | undefined;
  let reason: RoomClose | undefined;
  const client = connectRoom<Field, Point>(request, {
    seat(s) {
      credentials = s;
    },
    draw(s) {
      current = s;
      changed.dispatchEvent(new Event("change"));
    },
    closed(r) {
      reason = r;
      changed.dispatchEvent(new Event("change"));
    },
  });
  async function until(predicate: (frame: RoomSnapshot<Field>) => boolean) {
    while (!current || !predicate(current)) {
      if (reason) assert.fail("Room closed unexpectedly.");
      await once(changed, "change", { signal: t.signal });
    }
    return current;
  }
  return {
    ...client,
    until,
    get seat() {
      assert(credentials);
      return credentials;
    },
    async ended() {
      while (!reason) await once(changed, "change", { signal: t.signal });
      return reason;
    },
  };
}

test("browser SDK resumes with fresh credentials and only sends commands during active play", {
  timeout: 6000,
}, async t => {
  const { server, sockets, rooms } = createRoomHost({ ...game, tickMs: 20 }, {});
  t.after(() => {
    rooms.stop();
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  locationAt(t, address.port);
  const a = player(t, { type: "create" });
  const target = { x: 6, y: 4 };
  assert(!a.send(target));
  await a.until(frame => frame.phase === "waiting");
  assert(!a.send(target));
  const invite = a.seat.invite;
  assert(invite);
  const b = player(t, { type: "join", invite });
  await a.until(frame => frame.phase === "playing");
  assert(a.send(target));
  await b.until(frame => frame.state.birds[0]?.score === 1);
  a.close();
  assert.equal(await a.ended(), "disconnected");
  const paused = await b.until(frame => frame.phase === "paused");
  assert(!b.send(target));
  const token = a.seat.token;
  const c = player(t, { type: "resume", token });
  const back = await c.until(frame => frame.phase === "playing");
  assert.equal(back.roomId, paused.roomId);
  assert.equal(back.state.birds[0]?.score, 1);
  assert.equal(back.slot, 0);
  assert.notEqual(c.seat.token, token);
  assert.equal(await player(t, { type: "resume", token }).ended(), "expired");
  assert.equal(await player(t, { type: "resume", token: c.seat.token }).ended(), "occupied");
  assert(c.send({ x: 0, y: 0 }));
  await b.until(frame => frame.state.birds[0]?.target.x === 0);
  assert(c.leave());
  assert(!c.leave());
  assert(!c.send(target));
  assert.equal(await b.ended(), "ended");
  assert.equal(await c.ended(), "ended");
});

test("browser SDK rejects invalid or stale room frames and keeps credentials out of URLs and diagnostics", {
  timeout: 5000,
}, async t => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  locationAt(t, address.port);
  const token = "a".repeat(43);
  const seat: Seat = { type: "seat", slot: 1, roomId: "example", token, reconnectMs: 60000 };
  const frame: RoomSnapshot<null> = {
    type: "snapshot",
    slot: 1,
    roomId: "example",
    epoch: 3,
    tick: 12,
    phase: "playing",
    connected: [true, true],
    state: null,
  };
  const diagnostics: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => diagnostics.push(args));
  for (const bad of [
    null,
    { ...frame, slot: 0 },
    { ...frame, roomId: "other" },
    { ...frame, epoch: 2 },
    { ...frame, tick: 11 },
    { ...frame, connected: [false, true] },
    seat,
    { ...frame, state: token },
    { ...frame, tick: 13, token },
    { ...frame, tick: 13, invite: "ABCDE" },
    { ...frame, tick: 13, epoch: 3, connected: [true, true, true] },
    frame,
  ]) {
    let draws = 0;
    const connected = once(server, "connection");
    const ended = new Promise<RoomClose>(resolve => {
      connectRoom<null, number>(
        { type: "resume", token },
        {
          seat: () => {},
          draw(data) {
            if (data.state !== null) throw Error("private view");

            draws++;
          },
          closed: resolve,
        },
      );
    });
    const [socket, request] = await connected;
    assert.equal(request.url, "/play");
    const [raw] = await once(socket, "message");
    assert.equal(JSON.parse(raw.toString()).type, "resume");
    const closed = once(socket, "close");
    socket.send(JSON.stringify(seat));
    socket.send(JSON.stringify(frame));
    socket.send(JSON.stringify(bad));
    socket.send("invalid");
    assert.equal((await closed)[0], 4002);
    assert.equal(await ended, "invalid");
    assert.equal(draws, 1);
  }
  assert.deepEqual(diagnostics, []);
});
