import { stubReportError } from "./report-error.ts";
import { peer } from "./room-peer.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { WebSocketServer } from "ws";
import { type Field, game, type Point } from "../examples/seed-dash/game.ts";
import { connect } from "../src/client/connection.ts";
import {
  type Admission,
  connectRoom,
  partialDecoder,
  type RoomClose,
  type RoomSnapshot,
  type Seat,
} from "../src/client/rooms.ts";
import { createRoomHost } from "../src/server/host.ts";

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
  const invites: string[] = [];
  const client = connectRoom<Field, Point>(request, {
    invite: value => invites.push(value),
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
    invites,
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
  assert(!a.release());
  await a.until(frame => frame.phase === "waiting");
  assert(!a.send(target));
  const invite = a.seat.invite;
  assert(invite);
  const b = player(t, { type: "join", invite });
  await a.until(frame => frame.phase === "playing");
  assert(!a.release());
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
  const reported = stubReportError(t);
  for (const bad of [
    null,
    { ...frame, tick: 13, slot: 0 },
    { ...frame, tick: 13, roomId: "other" },
    { ...frame, epoch: 2 },
    { ...frame, tick: 11 },
    { ...frame, tick: 13, connected: [false, true] },
    { ...frame, tick: 13, phase: "paused" },
    // The player's own seat is always connected.
    { ...frame, tick: 13, phase: "paused", connected: [true, false] },
    seat,
    { ...frame, state: token },
    { ...frame, tick: 13, token },
    { ...frame, tick: 13, invite: "ABCDE" },
    { type: "invite", invite: "ABCDEFGHJKLM" },
    { ...frame, tick: 13, epoch: 3, connected: [true, true, true] },
    { ...frame, tick: 13, ack: -1 },
    { ...frame, tick: 13, rosterV1: -1 },
    { ...frame, tick: 13, rosterV2: 30 },
    { ...frame, tick: 13, ack: "1" },
    { ...frame, tick: 13, ack: 1.5 },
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
  assert.deepEqual(reported, []);
});

function gate() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fakeHost(t: TestContext) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  locationAt(t, address.port);
  const seat: Seat = { type: "seat", slot: 0, roomId: "test", token: "a".repeat(43), reconnectMs: 60000 };
  const frame: RoomSnapshot<number> = {
    type: "snapshot",
    roomId: "test",
    slot: 0,
    connected: [true, false],
    phase: "waiting",
    epoch: 1,
    tick: 0,
    state: 0,
  };
  return { server, seat, frame };
}

test("a new invite is valid only as the answer to a removal", { timeout: 20_000 }, async t => {
  const { server, seat, frame } = await fakeHost(t);
  const invite = "ABCDEFGHJKLM";
  for (const answers of [
    [{ type: "invite", invite }, frame],
    [{ type: "invite", invite: "ABCDEFGHJKL0" }],
    [{ type: "invite", invite, slot: 0 }],
    [{ type: "invite" }],
    // The host refused, because the players changed first.
    [
      { ...frame, phase: "playing", rosterV1: 1000, epoch: 2, tick: 1 },
      { type: "invite", invite },
    ],
    [
      { type: "invite", invite },
      { type: "invite", invite },
    ],
  ]) {
    const connected = once(server, "connection");
    const invites: string[] = [];
    let drawn = () => {};
    const ready = new Promise<void>(resolve => {
      drawn = resolve;
    });
    let client: ReturnType<typeof connectRoom<number, number>> | undefined;
    const ended = new Promise<RoomClose>(resolve => {
      client = connectRoom<number, number>(
        { type: "create" },
        { seat: () => {}, draw: () => drawn(), closed: resolve, invite: value => invites.push(value) },
      );
    });
    const [socket] = await connected;
    await once(socket, "message");
    socket.send(JSON.stringify(seat));
    socket.send(JSON.stringify({ ...frame, phase: "playing", rosterV1: 1000 }));
    await ready;
    assert(client?.remove(1, 1));
    for (const answer of answers) socket.send(JSON.stringify(answer));
    // The repeated frame, or the wrong answer, ends the connection.
    assert.equal(await ended, "invalid");
    assert(!client?.remove(1, 1));
    assert.deepEqual(
      invites,
      JSON.stringify(answers[0]) === JSON.stringify({ type: "invite", invite }) ? [invite] : [],
    );
  }
});

test("an idle lobby checks the link and reports a silent drop without a close event", {
  timeout: 5000,
}, async t => {
  const { server, seat, frame } = await fakeHost(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const connection = once(server, "connection");
  const joined = gate();
  const reasons: RoomClose[] = [];
  const client = connectRoom<number, number>(
    { type: "create" },
    {
      seat() {},
      draw() {
        joined.resolve();
      },
      closed(reason) {
        reasons.push(reason);
      },
    },
  );
  const [socket] = await connection;
  await once(socket, "message");
  const ready = once(socket, "message");
  socket.send(JSON.stringify(seat));
  assert.deepEqual(JSON.parse(String((await ready)[0])), { type: "ready" });
  socket.send(JSON.stringify(frame));
  await joined.promise;
  const check = once(socket, "message");
  t.mock.timers.tick(15000);
  assert.deepEqual(JSON.parse(String((await check)[0])), { type: "ping" });
  socket.send(JSON.stringify({ type: "pong" }));
  const arrived = once(socket, "pong");
  socket.ping();
  await arrived;
  t.mock.timers.tick(10000);
  assert.deepEqual(reasons, []);
  socket.pause();
  t.mock.timers.tick(5000);
  t.mock.timers.tick(10000);
  assert.deepEqual(reasons, ["disconnected"]);
  assert(!client.send(1));
  socket.terminate();
});

/** Open a connection on the fake host and wait for its first message. */
async function openRoom(
  server: WebSocketServer,
  request: Admission,
  events: Omit<Parameters<typeof connectRoom<number, number>>[1], "closed">,
) {
  const reasons: RoomClose[] = [];
  const connection = once(server, "connection");
  const client = connectRoom<number, number>(request, { ...events, closed: reason => reasons.push(reason) });
  const [socket] = await connection;
  await once(socket, "message");
  return {
    client,
    socket,
    reasons,
    /** Send messages, then wait until the client has read them. */
    async deliver(...messages: object[]) {
      for (const message of messages) socket.send(JSON.stringify(message));
      const read = once(socket, "pong");
      socket.ping();
      await read;
    },
  };
}

test("a joining player waits for a slow first commit and still notices a dead host", {
  timeout: 5000,
}, async t => {
  const { server, seat, frame } = await fakeHost(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const alive of [true, false]) {
    let draws = 0;
    const { socket, reasons, deliver } = await openRoom(
      server,
      { type: "join", invite: "ABCDEFGHJKLM" },
      { seat() {}, draw: () => void draws++ },
    );
    await deliver(seat);
    for (let i = 0; i < 2; i++) {
      t.mock.timers.tick(14_000);
      const check = once(socket, "message");
      t.mock.timers.tick(1000);
      assert.deepEqual(JSON.parse(String((await check)[0])), { type: "ping" });
      assert.deepEqual(reasons, []);
      if (!alive) break;
      await deliver({ type: "pong" });
    }
    if (alive) {
      await deliver(frame);
      assert.equal(draws, 1);
      assert.deepEqual(reasons, []);
    } else {
      t.mock.timers.tick(10_000);
      assert.deepEqual(reasons, ["disconnected"]);
    }
    socket.terminate();
  }
});

test("the socket URL has a scheme that every browser accepts", async t => {
  const { WebSocket } = globalThis;
  const opened: string[] = [];
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: class {
      constructor(url: URL) {
        // Browsers refused http: and https: here until 2024.
        if (!/^wss?:/.test(url.href)) throw new SyntaxError(`The scheme of ${url.href} is not allowed.`);
        opened.push(url.href);
      }
      close() {}
    },
  });
  t.after(() => {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: WebSocket });
    Reflect.deleteProperty(globalThis, "location");
  });
  for (const page of ["http://127.0.0.1:3000/game/?mode=duel#a", "https://play.example/"]) {
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(page) });
    connectRoom({ type: "create" }, { seat() {}, draw() {}, closed() {} }).close();
    connect(
      () => {},
      () => {},
    );
  }
  assert.deepEqual(opened, [
    "ws://127.0.0.1:3000/play",
    "ws://127.0.0.1:3000/play",
    "wss://play.example/play",
    "wss://play.example/play",
  ]);
});

const partialFrame = (tick: number) => ({
  type: "partial",
  version: 1,
  roomId: "test",
  slot: 0,
  connected: [true, true],
  phase: "playing",
  epoch: 1,
  tick,
  base: null,
  fields: {},
  changed: [],
  removed: [],
  order: [],
  retained: [{ tick, events: ["over"] }],
});

for (const source of ["seat", "invite", "critical"] as const)
  test(`an error in the ${source} callback of a custom client reaches the author`, {
    timeout: 5000,
  }, async t => {
    const { server, seat, frame } = await fakeHost(t);
    const reported = stubReportError(t);
    const failure = new Error("showInvite is not defined");
    const fail = (name: string) => {
      if (name === source) throw failure;
    };
    const room = await openRoom(
      server,
      { type: "create" },
      {
        seat: () => fail("seat"),
        invite: () => fail("invite"),
        draw() {},
        partial: partialDecoder(() => fail("critical")),
      },
    );
    const closed = once(room.socket, "close");
    room.socket.send(JSON.stringify(seat));
    if (source === "invite") {
      await room.deliver({ ...frame, phase: "playing", rosterV1: 1000 });
      assert(room.client.remove(1, 1));
      room.socket.send(JSON.stringify({ type: "invite", invite: "ABCDEFGHJKLM" }));
    } else room.socket.send(JSON.stringify(partialFrame(1)));
    assert.equal((await closed)[0], 4002);
    assert.deepEqual(room.reasons, ["invalid"]);
    assert.equal(reported.length, 1);
    assert.equal(reported[0], failure);
  });

test("a malformed partial frame stays out of the diagnostics", { timeout: 5000 }, async t => {
  const { server, seat } = await fakeHost(t);
  const reported = stubReportError(t);
  const room = await openRoom(
    server,
    { type: "create" },
    { seat() {}, draw() {}, partial: partialDecoder(() => {}) },
  );
  const closed = once(room.socket, "close");
  room.socket.send(JSON.stringify(seat));
  room.socket.send(JSON.stringify({ ...partialFrame(1), order: ["secret"] }));
  assert.equal((await closed)[0], 4002);
  assert.deepEqual(room.reasons, ["invalid"]);
  assert.deepEqual(reported, []);
});

test("a critical event that closes the connection reports one close", { timeout: 5000 }, async t => {
  const { server, seat } = await fakeHost(t);
  let draws = 0;
  const { client, reasons, socket } = await openRoom(
    server,
    { type: "create" },
    { seat() {}, draw: () => void draws++, partial: partialDecoder(() => client.close()) },
  );
  const closed = once(socket, "close");
  socket.send(JSON.stringify(seat));
  socket.send(JSON.stringify(partialFrame(1)));
  await closed;
  assert.deepEqual(reasons, ["disconnected"]);
  assert.equal(draws, 0);
});

test("a player who ends the match during a slow draw gets no queued frame", { timeout: 5000 }, async t => {
  const { server, seat, frame } = await fakeHost(t);
  const slow = gate();
  const drawn: number[] = [];
  const { client, deliver, socket } = await openRoom(
    server,
    { type: "create" },
    {
      seat() {},
      draw({ tick }) {
        drawn.push(tick);
        return slow.promise;
      },
    },
  );
  await deliver(seat, frame, { ...frame, tick: 1 });
  assert(client.leave());
  slow.resolve();
  await deliver({ ...frame, tick: 2 });
  assert.deepEqual(drawn, [0]);
  socket.terminate();
});

test("a slow draw cannot overwrite a pause or finish after the close callback", {
  timeout: 5000,
}, async t => {
  const { server, seat, frame } = await fakeHost(t);
  const connection = once(server, "connection");
  const first = gate();
  const second = gate();
  const paused = gate();
  const done = gate();
  const seen: string[] = [];
  const client = connectRoom<number, number>(
    { type: "create" },
    {
      seat() {},
      async draw(f) {
        if (f.phase === "paused") {
          paused.resolve();
          await second.promise;
        } else await first.promise;
        seen.push(f.phase);
      },
      transportClosed(reason) {
        seen.push(reason);
      },
      closed() {
        seen.push("closed");
        done.resolve();
      },
    },
  );
  const [socket] = await connection;
  await once(socket, "message");
  socket.send(JSON.stringify(seat));
  for (const tick of [0, 1, 2])
    socket.send(JSON.stringify({ ...frame, connected: [true, true], phase: "playing", tick }));
  socket.send(JSON.stringify({ ...frame, phase: "paused", epoch: 2, tick: 2 }));
  const received = once(socket, "pong");
  socket.ping();
  await received;
  assert(!client.send(1));
  first.resolve();
  await paused.promise;
  assert.deepEqual(seen, ["playing"]);
  client.close();
  assert.deepEqual(seen, ["playing", "disconnected"]);
  second.resolve();
  await done.promise;
  assert.deepEqual(seen, ["playing", "disconnected", "paused", "closed"]);
});

for (const kind of ["throws", "rejects"])
  for (const reporter of ["reportError", "console.error"])
    test(`a room draw callback that ${kind} sends its error to ${reporter} once and closes`, {
      timeout: 5000,
    }, async t => {
      const { server, seat, frame } = await fakeHost(t);
      // An error handler that closes the room must not change the close code or reason.
      const reported = stubReportError(t, reporter === "reportError", () => room.close());
      let room: { close(): void };
      const logged: unknown[][] = [];
      t.mock.method(console, "error", (...args: unknown[]) => logged.push(args));
      const failure = new TypeError("score is undefined");
      const reasons: string[] = [];
      const connection = once(server, "connection", { signal: t.signal });
      const ended = new Promise<RoomClose>(resolve => {
        room = connectRoom<number, number>(
          { type: "create" },
          {
            seat() {},
            draw() {
              if (kind === "throws") throw failure;
              return Promise.reject(failure);
            },
            transportClosed: reason => reasons.push(reason),
            closed: resolve,
          },
        );
      });
      const [socket] = await connection;
      const done = once(socket, "close", { signal: t.signal });
      socket.send(JSON.stringify(seat));
      socket.send(JSON.stringify(frame));
      socket.send(JSON.stringify({ ...frame, tick: 1 }));
      const [code, text] = await done;
      assert.equal(code, 4002);
      assert.equal(text.toString(), "Invalid room snapshot");
      assert.equal(await ended, "invalid");
      assert.deepEqual(reasons, ["invalid"]);
      const errors = reporter === "reportError" ? reported : logged.shift();
      assert.equal(errors?.length, 1);
      assert.equal(errors[0], failure);
      assert.deepEqual(logged, []);
    });

test("a fast pause and resume cannot send old controls in a new epoch", { timeout: 5000 }, async t => {
  const { server, seat, frame } = await fakeHost(t);
  const connection = once(server, "connection");
  const first = gate();
  const resumed = gate();
  const client = connectRoom<number, number>(
    { type: "create" },
    {
      seat() {},
      draw(f) {
        if (f.epoch === 1) return first.promise;
        resumed.resolve();
      },
      closed() {},
    },
  );
  const [socket] = await connection;
  await once(socket, "message");
  const active = { ...frame, phase: "playing", connected: [true, true] };
  socket.send(JSON.stringify(seat));
  socket.send(JSON.stringify(active));
  socket.send(JSON.stringify({ ...frame, phase: "paused", epoch: 2 }));
  socket.send(JSON.stringify({ ...active, epoch: 3 }));
  const received = once(socket, "pong");
  socket.ping();
  await received;
  assert(!client.send(1));
  first.resolve();
  await resumed.promise;
  assert(client.send(2));
  client.close();
});

test("browser SDK passes a new profile key to the seat callback and rejects a malformed key", {
  timeout: 5000,
}, async t => {
  const { server, seat } = await fakeHost(t);
  const profile = "b".repeat(43);
  for (const [offer, valid] of [
    [{ ...seat, profile }, true],
    [{ ...seat, profile: "short" }, false],
    [{ ...seat, profile: null }, false],
  ] as const) {
    const received: Seat[] = [];
    const connected = once(server, "connection");
    const ended = new Promise<RoomClose>(resolve => {
      connectRoom<number, number>(
        { type: "create", profile: "c".repeat(43) },
        { seat: value => received.push(value), draw: () => {}, closed: resolve },
      );
    });
    const [socket] = await connected;
    const [raw] = await once(socket, "message");
    // The client sends its stored key only in a create or join request.
    assert.deepEqual(JSON.parse(raw.toString()), { type: "create", profile: "c".repeat(43) });
    socket.send(JSON.stringify(offer));
    if (valid) {
      const [ready] = await once(socket, "message");
      assert.deepEqual(JSON.parse(ready.toString()), { type: "ready" });
      assert.deepEqual(received, [{ ...seat, profile }]);
      socket.close(4004);
      assert.equal(await ended, "ended");
    } else {
      assert.equal((await once(socket, "close"))[0], 4002);
      assert.equal(await ended, "invalid");
      assert.deepEqual(received, []);
    }
  }
});

test("browser SDK reports a save storage outage apart from a full host", { timeout: 5000 }, async t => {
  const { server } = await fakeHost(t);
  for (const [code, expected] of [
    [4013, "storage"],
    [4014, "removed"],
    [4010, "busy"],
  ] as const) {
    const connected = once(server, "connection");
    const ended = new Promise<RoomClose>(resolve => {
      connectRoom<number, number>(
        { type: "create", profile: "c".repeat(43) },
        { seat: () => {}, draw: () => {}, closed: resolve },
      );
    });
    const [socket] = await connected;
    await once(socket, "message");
    socket.close(code);
    assert.equal(await ended, expected);
  }
});
test("open roster SDK accepts partial play and resumes after disconnect", {
  timeout: 6000,
}, async t => {
  const { server, sockets, rooms } = createRoomHost({ ...game, tickMs: 20 }, {}, { roster: s => ({ ...s }) });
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
  const solo = await a.until(s => s.tick > 0);
  assert.ok(solo.rosterV1 && solo.rosterV1 > 0);
  assert.deepEqual(solo.connected, [true, false]);
  const invite = a.seat.invite;
  assert(invite);
  const b = player(t, { type: "join", invite });
  await b.until(s => s.connected.every(Boolean));
  const token = b.seat.token;
  const joined = await a.until(s => s.connected.every(Boolean));
  b.close();
  await a.until(s => !s.connected[1] && s.tick > joined.tick);
  const back = player(t, { type: "resume", token });
  await back.until(s => s.connected.every(Boolean));
  assert.notEqual(back.seat.token, token);
  // Only the first seat can remove a player. The answer brings the new invite.
  const { epoch } = await a.until(s => s.connected.every(Boolean) && s.tick > joined.tick + 2);
  assert(!back.remove(0, epoch));
  assert(!back.remove(1, epoch));
  assert(!a.remove(1, epoch - 1));
  assert(a.remove(1, epoch));
  assert.equal(await back.ended(), "removed");
  await a.until(s => !s.connected[1]);
  assert.equal(a.invites.length, 1);
  const [fresh] = a.invites;
  assert(fresh && fresh !== invite);
  const guest = player(t, { type: "join", invite: fresh });
  await guest.until(s => s.connected.every(Boolean));
  // Each player can leave during play, and the other one plays on.
  assert(guest.release());
  assert.equal(await guest.ended(), "ended");
  assert(!guest.release());
  const left = await a.until(s => !s.connected[1] && s.tick > joined.tick);
  const next = player(t, { type: "join", invite: fresh });
  await next.until(s => s.connected.every(Boolean) && s.tick > left.tick);
  assert(a.release());
  assert.equal(await a.ended(), "ended");
  await next.until(s => !s.connected[0]);
});

test("the paired SDK client resyncs a missing baseline and handles skipped events once", {
  timeout: 8000,
}, async t => {
  const { server, sockets, rooms } = createRoomHost(
    {
      slots: 1,
      tickMs: 25,
      cadence: { every: 2 },
      initial: () => 0,
      accepts: (_): _ is never => false,
      step: n => n + 1,
      view: n => ({ entities: [{ id: 1, x: n }], critical: [n] }),
    },
    {},
    { partial: true },
  );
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
  const seen: unknown[] = [];
  const decode = partialDecoder((_, events) => seen.push(...events));
  let lost = false;
  const recovered = await new Promise<number>((resolve, reject) => {
    connectRoom<{ entities: { x: number }[] }, never>(
      { type: "create" },
      {
        seat() {},
        partial(packet) {
          if (packet.tick === 2) {
            lost = true;
            return;
          }
          return decode(packet);
        },
        draw(frame) {
          if (frame.tick > 0 && frame.state.entities[0]?.x === frame.tick) resolve(frame.tick);
        },
        closed: reason => reject(new Error(reason)),
      },
    );
  });
  assert(lost);
  assert(recovered >= 4);
  assert.deepEqual(
    seen.slice(0, recovered),
    Array.from({ length: recovered }, (_, i) => i + 1),
  );
});

test("a paired client confirms only updates that carry critical events", { timeout: 5000 }, async t => {
  const { server, seat, frame } = await fakeHost(t);
  const connection = once(server, "connection");
  const client = connectRoom(
    { type: "create" },
    { seat() {}, partial: partialDecoder(() => {}), draw() {}, closed() {} },
  );
  const [socket] = await connection;
  await once(socket, "message");
  socket.send(JSON.stringify(seat));
  await once(socket, "message");
  const answers: unknown[] = [];
  socket.on("message", (data: Buffer) => answers.push(JSON.parse(String(data))));
  const { state: _, ...header } = frame;
  for (const [tick, retained] of [[], [{ tick: 1, events: ["hit"] }], []].entries()) {
    const base = tick ? tick - 1 : null;
    const fields = { type: "partial", version: 1, base, fields: {}, changed: [], removed: [], order: [] };
    socket.send(JSON.stringify({ ...header, ...fields, tick, retained }));
  }
  const answered = once(socket, "pong");
  socket.ping();
  await answered;
  assert.deepEqual(answers, [{ type: "received", version: 1, epoch: 1, tick: 1 }]);
  client.close();
});

test("a paired client drains the full journal before the first resumed step", { timeout: 8000 }, async t => {
  const { server, sockets, rooms } = createRoomHost(
    {
      slots: 1,
      tickMs: 5,
      cadence: { every: 64, maxCatchUp: 4 },
      initial: () => 0,
      accepts: (_): _ is never => false,
      step: n => n + 1,
      view: n => ({ entities: [], critical: [n] }),
    },
    {},
    { partial: true },
  );
  t.after(() => {
    rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  locationAt(t, address.port);
  const old = peer("ws://127.0.0.1:" + address.port + "/play", { type: "create" });
  await old.until(f => f.tick === 32);
  await old.closed;
  const seen: unknown[] = [];
  await new Promise<void>((resolve, reject) => {
    connectRoom(
      { type: "resume", token: old.seat.token },
      {
        seat() {},
        partial: partialDecoder((_, events) => seen.push(...events)),
        draw(frame) {
          if (frame.tick > 64) resolve();
        },
        closed: r => reject(new Error(r)),
      },
    );
  });
  assert.deepEqual(
    seen.slice(0, 96),
    Array.from({ length: 96 }, (_, i) => i + 1),
  );
});

test("the client keeps the names of an epoch, even when it never draws the roster frame", {
  timeout: 5000,
}, async t => {
  const { server, seat, frame } = await fakeHost(t);
  const connection = once(server, "connection");
  const first = gate();
  const seen: (readonly (string | null)[] | undefined)[] = [];
  const drawn = new EventTarget();
  const client = connectRoom<number, number>(
    { type: "create", name: "Ana" },
    {
      seat() {},
      async draw(frame) {
        seen.push(frame.names);
        drawn.dispatchEvent(new Event("draw"));
        if (seen.length === 1) await first.promise;
      },
      closed() {},
    },
  );
  const [socket] = await connection;
  assert.deepEqual(JSON.parse(String((await once(socket, "message"))[0])), { type: "create", name: "Ana" });
  socket.send(JSON.stringify(seat));
  async function send(frame: object) {
    socket.send(JSON.stringify(frame));
    const received = once(socket, "pong");
    socket.ping();
    await received;
  }
  async function draws(count: number) {
    while (seen.length < count) await once(drawn, "draw", { signal: t.signal });
  }
  const play = { ...frame, phase: "playing", connected: [true, true] };
  // The first draw is slow. It skips a roster frame with Bo and one with the player who replaced Bo.
  await send({ ...play, names: ["Ana", null] });
  await send({ ...play, epoch: 2, names: ["Ana", "Bo"] });
  await send({ ...play, epoch: 3, tick: 1, names: ["Ana", "Cy"] });
  await send({ ...play, epoch: 3, tick: 2 });
  first.resolve();
  await draws(2);
  await send({ ...play, epoch: 3, tick: 3 });
  await draws(3);
  // An epoch without names has none.
  await send({ ...play, epoch: 4, tick: 3 });
  await draws(4);
  assert.deepEqual(seen, [["Ana", null], ["Ana", "Cy"], ["Ana", "Cy"], undefined]);
  client.close();
});

test("the client rejects names of a wrong length, type or size", { timeout: 5000 }, async t => {
  const { server, seat, frame } = await fakeHost(t);
  for (const names of [
    ["Ana"],
    ["Ana", "Bo", "Cy"],
    ["Ana", 2],
    ["Ana", ""],
    ["Ana", "x".repeat(41)],
    null,
    {},
    "ab",
  ]) {
    const connection = once(server, "connection");
    const ended = new Promise<RoomClose>(resolve => {
      connectRoom<number, number>(
        { type: "create" },
        { seat() {}, draw: () => assert.fail("Invalid names reached the game."), closed: resolve },
      );
    });
    const [socket] = await connection;
    await once(socket, "message");
    socket.send(JSON.stringify(seat));
    socket.send(JSON.stringify({ ...frame, names }));
    assert.equal(await ended, "invalid", JSON.stringify(names));
  }
});
