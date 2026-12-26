import { WebSocket } from "ws";
import assert from "node:assert/strict";
import { EventEmitter, on, once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { type Game, type PrivateGame, projectInterest } from "../src/game.ts";
import { createRoomHost } from "../src/server/host.ts";
import type { RoomSnapshot } from "../src/room.ts";
import type { RoomOptions } from "../src/server/rooms.ts";
import { createLocalSaveStore } from "../src/server/saves.ts";
import { attachRoom, requireLocalHost } from "../src/server.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder, type Trace } from "../src/testing/trace.ts";
import { type Command, createTideCall, type Deal, type View } from "../examples/tide-call/game.ts";
import { rulesRevision } from "../examples/tide-call/revision.ts";
import { closePeers, peer, threadPeer } from "./room-peer.ts";
import { directory, poll } from "./save-fixtures.ts";

const counter: Game<number[], number> = {
  slots: 2,
  tickMs: 20,
  initial: () => [0, 0],
  accepts: (x): x is number => typeof x === "number" && Number.isSafeInteger(x),
  legal: (_, slot, value) => value > 0 && value <= slot + 1,
  step: (s, frame) => s.map((score, i) => score + (frame[i] ?? 0)),
};

async function serve(t: TestContext, host: ReturnType<typeof createRoomHost>) {
  const { server, sockets, rooms } = host;
  t.after(async () => {
    const stopped = Promise.all([once(server, "close"), once(sockets, "close")]);
    rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await Promise.all([stopped, closePeers()]);
    assert.equal(rooms.list().length, 0);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  return "ws://127.0.0.1:" + address.port + "/play";
}

async function pair<V = number[]>(url: string) {
  const a = peer<V>(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<V>(url, { type: "join", invite });
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
  assert.equal(b.seat.invite, undefined);
  assert.equal(a.frame.roomId, b.frame.roomId);
  assert.equal(a.frame.slot, 0);
  assert.equal(b.frame.slot, 1);
  return { a, b, invite };
}

const bounded = { timeout: 8000 };

test("two independent games retain seats, reject stale commands and close separately", bounded, async t => {
  const host = createRoomHost({ ...counter, tickMs: 1000 / 30, cadence: { every: 2 } }, {}, { maxRooms: 2 });
  const url = await serve(t, host);
  const { a, b, invite } = await pair(url);
  const other = await pair(url);
  assert.notEqual(a.frame.roomId, other.a.frame.roomId);
  assert.equal(await peer(url, { type: "create" }).closed, 4010);
  assert.equal(await peer(url, { type: "join", invite }).closed, 4001);
  const token = b.seat.token;
  assert.equal(await peer(url, { type: "resume", token }).closed, 4009);
  const epoch = a.frame.epoch;
  a.send(1);
  b.send(2);
  await a.until(f => f.state[0] === 1 && f.state[1] === 2);
  b.socket.terminate();
  const paused = await a.until(f => f.phase === "paused");
  assert.deepEqual(paused.connected, [true, false]);
  assert(paused.expiresInMs && paused.expiresInMs <= 60_000);
  a.send(1);
  assert.equal(await peer(url, { type: "join", invite }).closed, 4001);
  other.a.send(1);
  const ongoing = await other.b.until(f => f.state[0] === 1);
  assert.deepEqual(ongoing.state, [1, 0]);
  assert.equal(host.rooms.list().find(r => r.roomId === paused.roomId)?.tick, paused.tick);
  const resumed = peer<number[]>(url, { type: "resume", token });
  const back = await resumed.until(f => f.phase === "playing");
  assert.equal(back.slot, 1);
  assert.equal(back.expiresInMs, undefined);
  assert.equal(back.roomId, paused.roomId);
  assert.deepEqual(back.state, [1, 2]);
  assert.notEqual(resumed.seat.token, token);
  assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
  await a.until(f => f.epoch === back.epoch);
  a.send(1, epoch);
  a.send(2);
  a.send("1");
  a.socket.send("bad json");
  a.socket.send(Buffer.from(JSON.stringify({ type: "leave" })));
  resumed.send(1, back.epoch, 2);
  await a.until(f => f.state[1] === 3);
  resumed.send(2, back.epoch, 2);
  resumed.send(2, back.epoch, 1);
  const later = await a.until(f => f.tick > back.tick + 3);
  assert.deepEqual(later.state, [1, 3]);
  assert(!JSON.stringify(host.rooms.list()).includes(invite));
  assert(!JSON.stringify(host.rooms.list()).includes(resumed.seat.token));
  assert(host.rooms.close(back.roomId));
  assert(!host.rooms.close(back.roomId));
  assert.equal(await a.closed, 4004);
  assert.equal(await resumed.closed, 4004);
  assert.equal(host.rooms.list().length, 1);
  other.b.send(2);
  await other.a.until(f => f.state[1] === 2);
  other.a.socket.send(JSON.stringify({ type: "leave" }));
  assert.equal(await other.b.closed, 4004);
  assert.deepEqual(host.rooms.list(), []);
});

test("private cards, a committed action and a single replay survive reconnection", bounded, async t => {
  const game = createTideCall("deck");
  const traces = new Map<string, Trace<Deal, Command>>();
  const host = createRoomHost(
    game,
    {},
    {
      capture(initial, roomId) {
        const recorder = createTraceRecorder<Deal, Command>("tide-call", rulesRevision, initial);
        return { record: recorder.record, finish: () => traces.set(roomId, recorder.snapshot()) };
      },
    },
  );
  const url = await serve(t, host);
  const { a, b } = await pair<View>(url);
  const hand = a.frame.state.hand;
  const first = a.frame.state.actions[0];
  assert(first);
  a.send(first);
  await a.until(f => f.state.pending === first.card);
  a.socket.terminate();
  const waiting = await b.until(f => f.phase === "paused");
  assert.equal(waiting.state.pending, null);
  assert(!("hands" in waiting.state));
  assert(!("token" in waiting));
  assert(!("seed" in waiting.state));
  assert.equal(traces.size, 0);
  const next = peer<View>(url, { type: "resume", token: a.seat.token });
  const returned = await next.until(f => f.phase === "playing");
  assert.deepEqual(returned.state.hand, hand);
  assert.equal(returned.state.pending, first.card);
  await b.until(f => f.phase === "playing");
  b.send(b.frame.state.actions[0]);
  const reveal = await next.until(f => f.state.round === 2);
  assert.equal(reveal.state.last?.cards[0], first.card);
  host.rooms.close(reveal.roomId);
  const trace = traces.get(reveal.roomId);
  assert(trace);
  assert.equal(traces.size, 1);
  assert(trace.steps.length >= reveal.tick);
  assert.equal(replayTrace(game, trace, rulesRevision).ok, true);
  for (const secret of [a.seat.token, next.seat.token, b.seat.token, a.seat.invite]) {
    assert(secret && !JSON.stringify(trace).includes(secret));
  }
});

test("a rematch keeps the room, its seats and each request across lost connections", bounded, async t => {
  const game = createTideCall("again");
  const traces: Trace<Deal, Command>[] = [];
  const host = createRoomHost(
    { ...game, tickMs: 20 },
    {},
    {
      capture(initial) {
        const recorder = createTraceRecorder<Deal, Command>("tide-call", rulesRevision, initial);
        return { record: recorder.record, finish: () => traces.push(recorder.snapshot()) };
      },
    },
  );
  const url = await serve(t, host);
  let { a, b } = await pair<View>(url);
  const { roomId } = a.frame;
  async function play() {
    for (let round = 1; round <= 5; round++) {
      for (const player of [a, b]) player.send(player.frame.state.actions[0]);
      await Promise.all([a, b].map(p => p.until(f => f.state.last?.round === round)));
    }
  }
  async function resume(token: string) {
    const back = peer<View>(url, { type: "resume", token });
    await back.until(f => f.phase === "playing");
    return back;
  }
  await play();
  const { dealId, scores } = a.frame.state;
  const ask = { dealId, rematch: true };
  a.send(ask);
  await Promise.all([a, b].map(p => p.until(f => f.state.rematch[0])));
  // The player who asked leaves the page and returns. The request stays and nothing starts.
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  // A request during the pause never reaches the rules.
  b.send(ask);
  a = await resume(a.seat.token);
  await b.until(f => f.phase === "playing");
  const { tick } = a.frame;
  await a.until(f => f.tick >= tick + 3);
  assert.deepEqual(a.frame.state.rematch, [true, false]);
  assert.equal(a.frame.state.dealId, dealId);
  assert.deepEqual(a.frame.state.scores, scores);
  // The player who did not ask can also return and then agree.
  b.socket.terminate();
  await a.until(f => f.phase === "paused");
  b = await resume(b.seat.token);
  await a.until(f => f.phase === "playing");
  assert.deepEqual(b.frame.state.rematch, [true, false]);
  b.send(ask);
  await Promise.all([a, b].map(p => p.until(f => f.state.dealId !== dealId)));
  assert.equal(a.frame.roomId, roomId);
  assert.deepEqual([a.frame.slot, b.frame.slot], [0, 1]);
  assert.equal(a.frame.state.dealId, b.frame.state.dealId);
  assert.deepEqual(a.frame.state.scores, [0, 0]);
  assert.equal(new Set([...a.frame.state.hand, ...b.frame.state.hand]).size, 10);
  for (const player of [a, b]) {
    assert(!("hands" in player.frame.state) && !("seed" in player.frame.state));
  }
  await play();
  // A player can still end the room while the other one waits.
  a.send({ dealId: a.frame.state.dealId, rematch: true });
  await b.until(f => f.state.rematch[0]);
  b.socket.send(JSON.stringify({ type: "leave" }));
  assert.deepEqual(await Promise.all([a.closed, b.closed]), [4004, 4004]);
  assert.deepEqual(host.rooms.list(), []);
  const [trace] = traces;
  assert(trace && traces.length === 1);
  assert.equal(replayTrace(game, JSON.parse(JSON.stringify(trace)), rulesRevision).ok, true);
});

test("admission expires and a lost seat never falls back to a new player", bounded, async t => {
  const limits = { inviteMs: 300, reconnectMs: 200, maxRooms: 1 };
  const { url, rooms, advance } = await waitingHost(t, limits);
  const waiting = peer<number[]>(url, { type: "create" });
  await waiting.until(f => f.phase === "waiting");
  waiting.send(1);
  await waiting.flush();
  advance(299);
  assert.equal(rooms.list().length, 1);
  advance(1);
  assert.equal(await waiting.closed, 4003);
  assert.equal(waiting.frame.tick, 0);
  assert.deepEqual(rooms.list(), []);
  assert.equal(await peer(url, { type: "resume", token: waiting.seat.token }).closed, 4003);
  const { a, b } = await pair(url);
  a.socket.close();
  await b.until(f => f.phase === "paused");
  advance(199);
  assert.equal(rooms.list().length, 1);
  advance(1);
  assert.equal(await b.closed, 4003);
  assert.equal(await peer(url, { type: "resume", token: a.seat.token }).closed, 4003);
  assert.deepEqual(rooms.list(), []);
});

test("private admission enforces host, origin, frame shape and bounds", bounded, async t => {
  for (const invalid of [
    { maxRooms: 0 },
    { inviteMs: -1 },
    { reconnectMs: Infinity },
    { heartbeatMs: 0.5 },
  ]) {
    assert.throws(() => createRoomHost(counter, {}, invalid), RangeError);
  }
  const host = createRoomHost(counter, {});
  requireLocalHost(host.server);
  const url = await serve(t, host);
  assert.equal(await peer(url, { type: "create" }, { origin: "https://other.invalid" }).closed, 1008);
  assert.equal(await peer(url, { type: "create" }, { headers: { Host: "other.invalid" } }).closed, 1008);
  assert.equal(await peer(url + "?invite=example", { type: "create" }).closed, 1008);
  assert.equal(await peer(url, { type: "resume", token: "missing" }).closed, 4003);
  assert.equal(await peer(url, { type: "join", invite: "unknown" }).closed, 4001);
  assert.equal(await peer(url, { type: "join", invite: 1 } as never).closed, 4008);
  assert.deepEqual(host.rooms.list(), []);
});

test(
  "queued moves clear on disconnect and only the first normalized legal command survives",
  bounded,
  async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const received = new EventTarget();
    const host = createRoomHost(
      {
        ...counter,
        tickMs: 250,
        inputPolicy: "first",
        normalizeInput(input) {
          received.dispatchEvent(new Event("accepted"));
          return Math.abs(input);
        },
      },
      {},
    );
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    // Synchronize on the server: the command must really be pending before the disconnect.
    const queued = once(received, "accepted", { signal: t.signal });
    a.send(-1);
    await queued;
    b.socket.terminate();
    const paused = await a.until(f => f.phase === "paused");
    assert.equal(paused.tick, 0);
    const resumed = peer<number[]>(url, { type: "resume", token: b.seat.token });
    await resumed.until(f => f.phase === "playing");
    t.mock.timers.tick(250);
    const frame = await resumed.until(f => f.tick === 1);
    assert.deepEqual(frame.state, [0, 0]);
    resumed.send(-3);
    resumed.send(-2);
    resumed.send(1);
    await resumed.flush();
    t.mock.timers.tick(500);
    const outcome = await a.until(f => f.tick >= 3);
    assert.deepEqual(outcome.state, [0, 2]);
  },
);

test("a fully disconnected match can resume in reverse order with the same seats", bounded, async t => {
  const host = createRoomHost(counter, {});
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const before = await a.until(f => f.tick > 0);
  a.socket.close();
  await b.until(f => f.phase === "paused");
  b.socket.close();
  await b.closed;
  const right = peer<number[]>(url, { type: "resume", token: b.seat.token });
  const solo = await right.until(f => f.phase === "paused");
  assert.deepEqual(solo.connected, [false, true]);
  assert.equal(solo.slot, 1);
  assert.equal(solo.roomId, before.roomId);
  right.send(2);
  const left = peer<number[]>(url, { type: "resume", token: a.seat.token });
  const both = await left.until(f => f.phase === "playing" && f.tick > solo.tick);
  assert.equal(both.slot, 0);
  assert.deepEqual(both.state, [0, 0]);
  assert.notEqual(left.seat.token, a.seat.token);
  assert.notEqual(right.seat.token, b.seat.token);
  assert.equal(left.seat.invite, undefined);
  right.send(2);
  await left.until(f => f.state[1] === 2);
});

test("a dead connection pauses only its match and heartbeat cleanup frees its place", bounded, async t => {
  const host = createRoomHost(counter, {}, { heartbeatMs: 120, reconnectMs: 60 });
  const url = await serve(t, host);
  const { a } = await pair(url);
  const live = peer(url, { type: "create" });
  await live.until(f => f.phase === "waiting");
  const invite = live.seat.invite;
  assert(invite);
  const silent = peer(url, { type: "join", invite }, { autoPong: false });
  await live.until(f => f.phase === "playing");
  await live.until(f => f.phase === "paused");
  assert.equal(await silent.closed, 1006);
  assert.equal(await live.closed, 4003);
  assert.equal(host.rooms.list().length, 1);
  a.send(1);
  await a.until(f => f.state[0] === 1);
});

test("a valid seat token replaces a silent connection long before the heartbeat", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createRoomHost(counter, {}, { heartbeatMs: 60_000 });
  const url = await serve(t, host);
  const a = peer<number[]>(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const silent = peer<number[]>(url, { type: "join", invite }, { autoPong: false });
  await silent.until(f => f.phase === "playing");
  let pings = 0;
  silent.socket.on("ping", () => pings++);
  const { token } = silent.seat;
  // Repeated attempts share one check and never extend it. The last one is 1 ms before its end.
  for (const ms of [0, 300, 600, 600, 499]) {
    t.mock.timers.tick(ms);
    assert.equal(await peer(url, { type: "resume", token }).closed, 4009);
  }
  assert.equal(pings, 1);
  assert.equal(a.frame.phase, "playing");
  t.mock.timers.tick(1);
  assert.equal(await silent.closed, 1006);
  const paused = await a.until(f => f.phase === "paused");
  assert.deepEqual(paused.connected, [true, false]);
  const back = peer<number[]>(url, { type: "resume", token });
  await back.until(f => f.phase === "playing");
  assert.equal(back.frame.slot, 1);
  assert.equal(back.frame.roomId, paused.roomId);
  assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
  back.send(2);
  await a.until(f => f.state[1] === 2);
});

test("a player who never finishes the close handshake leaves at once and can return", bounded, async t => {
  for (const roster of [undefined, (state: number[]) => state]) {
    const host = createRoomHost(counter, {}, { heartbeatMs: 60_000, ...(roster ? { roster } : {}) });
    const url = await serve(t, host);
    const a = peer<number[]>(url, { type: "create" });
    // An open roster plays before the guest arrives.
    await a.until(f => f.phase === (roster ? "playing" : "waiting"));
    const invite = a.seat.invite;
    assert(invite);
    const b = peer<number[]>(url, { type: "join", invite });
    await Promise.all([a, b].map(p => p.until(f => f.connected.every(Boolean))));
    const [, old] = host.sockets.clients;
    assert(old);
    // A paused socket sends its close frame but never reads the reply or the end of the connection.
    b.socket.pause();
    b.socket.close();
    const left = await a.until(f => f.connected[1] === false, 1000);
    assert.equal(left.phase, roster ? "playing" : "paused");
    const back = peer<number[]>(url, { type: "resume", token: b.seat.token });
    await back.until(f => f.phase === "playing" && f.connected.every(Boolean));
    assert.equal(back.frame.slot, 1);
    back.send(2);
    await a.until(f => f.state[1] === 2);
    // The late close of the old connection does not touch the new one.
    const { epoch } = back.frame;
    assert.equal(old.readyState, WebSocket.CLOSING);
    const ended = once(old, "close", { signal: t.signal });
    b.socket.terminate();
    await ended;
    back.send(1);
    await a.until(f => f.state[1] === 3);
    assert.equal(back.frame.epoch, epoch);
  }
});

test("a returning player replaces a half-closed connection while the match is paused", bounded, async t => {
  const host = createRoomHost(counter, {}, { heartbeatMs: 60_000 });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  const [old] = host.sockets.clients;
  b.socket.pause();
  b.socket.close();
  // The paused match has no tick that could notice the close frame.
  await poll(() => old?.readyState === WebSocket.CLOSING);
  const back = peer<number[]>(url, { type: "resume", token: b.seat.token });
  assert.deepEqual((await back.until(f => f.phase === "paused")).connected, [false, true]);
  b.socket.terminate();
});

test("a heartbeat frees a half-closed seat while a match waits or is paused", bounded, async t => {
  async function check(phase: "waiting" | "paused") {
    const host = createRoomHost(
      { ...counter, slots: 3, initial: () => [0, 0, 0] },
      {},
      { heartbeatMs: 200, reconnectMs: 1000 },
    );
    const url = await serve(t, host);
    const a = peer(url, { type: "create" });
    await a.until(f => f.phase === "waiting");
    const invite = a.seat.invite;
    assert(invite);
    const b = peer(url, { type: "join", invite });
    await a.until(f => f.connected[1] === true);
    if (phase === "paused") {
      const c = peer(url, { type: "join", invite });
      await a.until(f => f.phase === "playing");
      c.socket.terminate();
      await a.until(f => f.phase === "paused");
    }
    // The peer sends its close frame but never ends the connection.
    b.socket.pause();
    b.socket.close();
    const left = await a.until(f => f.connected[1] === false);
    assert.equal(left.phase, phase);
    // The reconnect deadline has started too.
    if (phase === "paused") assert.equal(await a.closed, 4003);
    b.socket.terminate();
  }
  await Promise.all([check("waiting"), check("paused")]);
});

test("a live player keeps the seat through repeated attempts and heartbeats", bounded, async t => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const host = createRoomHost(counter, {}, { heartbeatMs: 700 });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { epoch } = a.frame;
  let pings = 0;
  b.socket.on("ping", () => pings++);
  // Attempts land at many points of the heartbeat cycle, for longer than one check lasts.
  let attempts = 0;
  for (let ms = 0; ms < 3000; ms += 90) {
    assert.equal(await peer(url, { type: "resume", token: b.seat.token }).closed, 4009);
    attempts++;
    t.mock.timers.tick(90);
    await b.flush();
  }
  // At least one check outside the heartbeats, and never more than one for each attempt.
  assert(pings > 5 && pings <= attempts + 5, `${pings} pings for ${attempts} attempts.`);
  b.send(2);
  await b.flush();
  t.mock.timers.tick(counter.tickMs);
  await a.until(f => f.state[1] === 2);
  assert.equal(a.frame.epoch, epoch);
});

test("a slow pong just before a heartbeat does not cost a live player the seat", bounded, async t => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const host = createRoomHost(counter, {}, { heartbeatMs: 1500 });
  const url = await serve(t, host);
  const a = peer<number[]>(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<number[]>(url, { type: "join", invite }, { autoPong: false });
  await b.until(f => f.phase === "playing");
  const { epoch } = b.frame;
  b.socket.on("ping", () => setTimeout(() => b.socket.pong(), 600));
  let pings = 0;
  b.socket.on("ping", () => pings++);
  // Deliver each ping and each pong before the clock moves again.
  async function advance(ms: number) {
    for (let at = 0; at < ms; at += 300) {
      t.mock.timers.tick(300);
      await b.flush();
      await b.flush();
    }
  }
  await advance(1500);
  assert.equal(pings, 1);
  // The check starts 300 ms before the next heartbeat. Its pong arrives 300 ms after that heartbeat.
  await advance(1200);
  assert.equal(await peer(url, { type: "resume", token: b.seat.token }).closed, 4009);
  await b.flush();
  assert.equal(pings, 2);
  await advance(2400);
  assert.equal(pings, 4);
  b.send(2);
  await b.flush();
  t.mock.timers.tick(counter.tickMs);
  await a.until(f => f.state[1] === 2);
  assert.equal(a.frame.epoch, epoch);
});

test("a stalled host reads a late pong before it drops the player", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createRoomHost(counter, {}, { heartbeatMs: 60_000 });
  const url = await serve(t, host);
  const a = peer<number[]>(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const [own] = host.sockets.clients;
  assert(a.seat.invite);
  // The guest answers while the host stalls.
  const guest = threadPeer(t, url, { type: "join", invite: a.seat.invite });
  const { token } = await guest.first;
  const { epoch } = await a.until(f => f.phase === "playing");
  const socket = [...host.sockets.clients].find(client => client !== own);
  assert(socket);
  const ping = socket.ping.bind(socket);
  t.mock.method(socket, "ping", () => {
    ping();
    // Stall after the socket reads of this turn, so the deadline passes before the pong is read.
    setImmediate(() => {
      guest.stall();
      t.mock.timers.tick(2000);
    });
  });
  const answered = once(socket, "pong", { signal: t.signal });
  const lost = once(socket, "close").then(() => assert.fail("The host dropped a responsive player."));
  assert.equal(await peer(url, { type: "resume", token }).closed, 4009);
  await Promise.race([answered, lost]);
  a.send(1);
  await a.until(f => f.state[0] === 1);
  assert.equal(a.frame.epoch, epoch);
  assert.equal(socket.readyState, WebSocket.OPEN);
});

test("a stalled host reads a late pong before its heartbeat drops the player", bounded, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const host = createRoomHost({ ...counter, slots: 1, initial: () => [0] }, {}, { heartbeatMs: 1000 });
  const player = threadPeer(t, await serve(t, host), { type: "create" });
  await player.first;
  await poll(() => host.rooms.list()[0]?.phase === "playing");
  const [socket] = host.sockets.clients;
  assert(socket);
  const answered = once(socket, "pong", { signal: t.signal });
  const lost = once(socket, "close").then(() => assert.fail("The host dropped a responsive player."));
  t.mock.timers.tick(1000);
  // Stall after the socket reads of this turn. The next heartbeat is then due before the pong is read.
  setImmediate(() => {
    player.stall();
    t.mock.timers.tick(1000);
  });
  await Promise.race([answered, lost]);
  assert.equal(socket.readyState, WebSocket.OPEN);
  assert.equal(host.rooms.list()[0]?.phase, "playing");
});

test("a wrong, retired or unconfirmed token never checks a connection", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pings = t.mock.method(WebSocket.prototype, "ping");
  const host = createRoomHost(counter, {}, { heartbeatMs: 60_000 });
  const url = await serve(t, host);
  const { a, b, invite } = await pair(url);
  const retired = b.seat.token;
  b.socket.terminate();
  await a.until(f => f.phase === "paused");
  const back = peer<number[]>(url, { type: "resume", token: retired }, { autoPong: false });
  await back.until(f => f.phase === "playing");
  for (const token of [retired, "a".repeat(43), "", invite])
    assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
  assert.equal(await peer(url, { type: "join", invite }).closed, 4001);
  // A seat that awaits confirmation keeps its own five-second limit.
  a.socket.terminate();
  await back.until(f => f.phase === "paused");
  const pending = await unconfirmed(url, a.seat.token);
  assert.equal(await peer(url, { type: "resume", token: a.seat.token }).closed, 4009);
  // This is longer than a check lasts, and shorter than that limit.
  t.mock.timers.tick(2300);
  assert.equal(pings.mock.callCount(), 0);
  await back.flush();
  assert.equal(host.sockets.clients.size, 2);
  assert.equal(pending.socket.readyState, WebSocket.OPEN);
  assert.equal(back.socket.readyState, WebSocket.OPEN);
  pending.socket.terminate();
});

test("a failing game or capture cannot stop a different room", bounded, async t => {
  let matches = 0;
  const host = createRoomHost(
    {
      ...counter,
      initial: () => [++matches, 0],
      step(state, inputs) {
        if (state[0] === 1) throw new Error("Hidden state");
        return counter.step(state, inputs);
      },
    },
    {},
    {
      capture() {
        return {
          record() {
            throw new Error("secret");
          },
          finish() {
            throw new Error("secret");
          },
        };
      },
    },
  );
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const url = await serve(t, host);
  const first = await pair(url);
  const second = await pair(url);
  assert.equal(await first.a.closed, 1011);
  assert.equal(await first.b.closed, 1011);
  second.b.send(2);
  await second.a.until(f => f.state[1] === 2);
  assert.equal(host.rooms.list().length, 1);
  host.rooms.stop();
  assert.equal(await second.b.closed, 1001);
  assert.equal(errors.length, 2);
  assert(!errors.join("").includes("secret"));
  assert.equal(await peer(url, { type: "create" }).closed, 4010);
});

test("malformed admissions cannot allocate rooms or act as a leave", bounded, async t => {
  const host = createRoomHost(counter, {});
  const url = await serve(t, host);
  for (const request of [
    { type: "create", token: "unknown" },
    { type: "join", invite: "unknown", slot: 0 },
    { type: "resume", token: "unknown", roomId: "example" },
    { type: "leave" },
    null,
    [],
  ])
    assert.equal(await peer(url, request as never).closed, 4008);
  assert.deepEqual(host.rooms.list(), []);
  const { a, b } = await pair(url);
  a.socket.send(JSON.stringify({ type: "leave", epoch: 0, input: 1 }));
  a.send(1);
  await b.until(f => f.state[0] === 1);
});

test(
  "a four-seat room retains the creator invite through an absence until all slots have owners",
  bounded,
  async t => {
    const game = { ...counter, slots: 4, initial: () => [0, 0, 0, 0] };
    const host = createRoomHost(game, {}, { maxRooms: 3 });
    const url = await serve(t, host);
    assert.equal(host.rooms.capacity, 12);
    const a = peer<number[]>(url, { type: "create" });
    const start = await a.until(f => f.phase === "waiting");
    const invite = a.seat.invite;
    assert(invite && start.expiresInMs);
    const b = peer<number[]>(url, { type: "join", invite });
    await b.until(f => f.phase === "waiting");
    a.socket.close();
    const absent = await b.until(f => !f.connected[0]);
    assert.equal(absent.phase, "waiting");
    assert.deepEqual(absent.connected, [false, true, false, false]);
    const c = peer<number[]>(url, { type: "join", invite });
    await c.until(f => f.phase === "waiting");
    assert.equal(c.seat.slot, 2);
    assert.equal(c.seat.invite, undefined);
    const back = peer<number[]>(url, { type: "resume", token: a.seat.token });
    const waiting = await back.until(f => f.phase === "waiting");
    assert(waiting.expiresInMs && waiting.expiresInMs <= start.expiresInMs);
    assert.equal(back.seat.invite, invite);
    const d = peer<number[]>(url, { type: "join", invite });
    const full = await d.until(f => f.phase === "playing");
    assert.equal(full.slot, 3);
    assert.equal(full.expiresInMs, undefined);
    assert.equal(await peer(url, { type: "join", invite }).closed, 4001);
    d.send(4);
    for (const client of [back, b, c, d]) await client.until(f => f.state[3] === 4);
    const info = host.rooms.list()[0];
    assert(info);
    info.connected.fill(false);
    assert.deepEqual(host.rooms.list()[0]?.connected, [true, true, true, true]);
  },
);

test("one slot starts immediately and never issues an invite", bounded, async t => {
  const host = createRoomHost({ ...counter, slots: 1, initial: () => [0] }, {});
  const url = await serve(t, host);
  const only = peer<number[]>(url, { type: "create" });
  await only.until(f => f.phase === "playing");
  assert.equal(only.seat.invite, undefined);
  only.send(1);
  await only.until(f => f.state[0] === 1);
});

test("a blocked outbound buffer cannot strand a player across a roster change", bounded, async t => {
  const host = createRoomHost(counter, {});
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const [serverSide] = host.sockets.clients;
  assert(serverSide);
  // Simulate an exhausted socket write buffer without relying on TCP buffer sizes.
  Object.defineProperty(serverSide, "bufferedAmount", { value: 65537 });
  await b.until(f => f.phase === "paused");
  assert.equal(await a.closed, 1006);
  const back = peer<number[]>(url, { type: "resume", token: a.seat.token });
  await back.until(f => f.phase === "playing");
  back.send(1);
  await b.until(f => f.state[0] === 1);
});

test("a policy exception denies access and a diagnostic failure cannot close the game", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const host = createRoomHost(
    counter,
    {},
    {
      allowRequest(req) {
        if (req.headers["x-deny"]) throw new Error("private");
        return true;
      },
      onEvent() {
        throw new Error("private");
      },
    },
  );
  const url = await serve(t, host);
  assert.equal(await peer(url, { type: "create" }, { headers: { "x-deny": "1" } }).closed, 1008);
  const response = await fetch(url.replace("ws:", "http:"), { headers: { "x-deny": "1" } });
  assert.equal(response.status, 403);
  const { a, b } = await pair(url);
  a.send(1);
  await b.until(f => f.state[0] === 1);
  host.rooms.stop();
  assert.equal(errors.length, 3);
  assert(errors.every(message => !message.includes("private")));
});

// Simulate a link that breaks between the server sending a new credential and
// the client acknowledging it. Do not expose any frame to the test reporter.
async function unconfirmed(url: string, token: string) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  const seat = once(socket, "message");
  socket.send(JSON.stringify({ type: "resume", token }));
  const [raw] = await seat;
  const next = JSON.parse(raw.toString());
  assert.equal(next.type, "seat");
  const closed = once(socket, "close");
  return { socket, closed, token: String(next.token) };
}

test(
  "an interrupted resume cannot consume the only credential or commit an unconfirmed leave",
  bounded,
  async t => {
    const host = createRoomHost(counter, {});
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    a.send(1);
    await b.until(f => f.state[0] === 1);
    const original = a.seat.token;
    a.socket.terminate();
    const paused = await b.until(f => f.phase === "paused");
    const first = await unconfirmed(url, original);
    assert.equal(host.rooms.list()[0]?.phase, "paused");
    assert.equal(await peer(url, { type: "resume", token: original }).closed, 4009);
    first.socket.send(JSON.stringify({ type: "leave" }));
    assert.equal((await first.closed)[0], 4008);
    // This client never persisted the first replacement.
    const second = await unconfirmed(url, original);
    assert.equal(await peer(url, { type: "resume", token: first.token }).closed, 4003);
    second.socket.close();
    await second.closed;
    assert.equal(host.rooms.list()[0]?.tick, paused.tick);
    // This client persisted the replacement just before losing the connection.
    const back = peer<number[]>(url, { type: "resume", token: second.token });
    const restored = await back.until(f => f.phase === "playing");
    assert.deepEqual(restored.state, [1, 0]);
    assert.equal(restored.roomId, paused.roomId);
    for (const token of [original, first.token, second.token]) {
      assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
    }
  },
);

test("a pending resume cannot extend the original seat expiry", bounded, async t => {
  const { url, rooms, advance } = await waitingHost(t, { reconnectMs: 300 });
  const { a, b } = await pair(url);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  advance(200);
  const pending = await unconfirmed(url, a.seat.token);
  advance(100);
  assert.equal((await pending.closed)[0], 4003);
  assert.equal(await b.closed, 4003);
  assert.equal(await peer(url, { type: "resume", token: pending.token }).closed, 4003);
  assert.deepEqual(rooms.list(), []);
});

test("an unconfirmed arrival cannot retire an invite, start play or hold a room", bounded, async t => {
  const host = createRoomHost(counter, {}, { maxRooms: 1 });
  const url = await serve(t, host);
  async function loseOffer(request: object) {
    const socket = new WebSocket(url);
    await once(socket, "open");
    const reply = once(socket, "message");
    socket.send(JSON.stringify(request));
    const [data] = await reply;
    const seat = JSON.parse(data.toString());
    assert.equal(seat.type, "seat");
    const ended = once(socket, "close");
    socket.close();
    await ended;
    assert.equal(await peer(url, { type: "resume", token: seat.token }).closed, 4003);
  }
  await loseOffer({ type: "create" });
  assert.deepEqual(host.rooms.list(), []);
  const a = peer(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  await loseOffer({ type: "join", invite });
  assert.equal(a.frame.phase, "waiting");
  assert.equal(a.frame.tick, 0);
  await peer(url, { type: "join", invite }).until(f => f.phase === "playing");
});

test("a late admission can retry the reserved seat", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  const host = createRoomHost(counter, {});
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  const late = new WebSocket(url);
  await once(late, "open");
  const closed = once(late, "close");
  now += 5000;
  t.mock.timers.tick(5000);
  assert.equal((await closed)[0], 4000);
  const resumed = peer(url, { type: "resume", token: a.seat.token });
  await resumed.until(f => f.phase === "playing");
  assert.equal(resumed.frame.roomId, b.frame.roomId);
});

test("denied sockets cannot occupy the admission budget", bounded, async t => {
  const host = createRoomHost(counter, {}, { maxRooms: 1, allowRequest: req => !req.headers["x-deny"] });
  const url = await serve(t, host);
  const denied = Array.from(
    { length: 20 },
    () => new WebSocket(url, { headers: { "x-deny": "yes" }, autoPong: false }),
  );
  for (const socket of denied) socket.on("open", () => socket.pause());
  t.after(() => {
    for (const socket of denied) socket.terminate();
  });
  await Promise.all(denied.map(socket => once(socket, "open")));
  await pair(url);
});

test("the host limits admitted sockets and accepts another after one leaves", bounded, async t => {
  const host = createRoomHost(counter, {}, { maxRooms: 1 });
  const url = await serve(t, host);
  // One room with two seats, and 16 sockets that have not sent a request yet.
  const admitted = Array.from({ length: 18 }, () => new WebSocket(url));
  t.after(() => {
    for (const socket of admitted) socket.terminate();
  });
  await Promise.all(admitted.map(socket => once(socket, "open")));
  assert.equal(await peer(url, { type: "create" }).closed, 4010);
  assert(admitted.every(socket => socket.readyState === WebSocket.OPEN));
  admitted[0]?.close();
  await poll(() => host.sockets.clients.size === 17);
  await peer(url, { type: "create" }).until(f => f.phase === "waiting");
});

test("the invite deadline starts before creator confirmation", bounded, async t => {
  const { url, rooms, advance } = await waitingHost(t, { maxRooms: 1, inviteMs: 150 });
  const socket = new WebSocket(url);
  await once(socket, "open");
  const closed = once(socket, "close");
  socket.send(JSON.stringify({ type: "create" }));
  await once(socket, "message");
  advance(150);
  assert.equal((await closed)[0], 4003);
  assert.deepEqual(rooms.list(), []);
});

test("a silent peer cannot hold a provisional seat past confirmation timeout", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createRoomHost(counter, {});
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  const pending = await unconfirmed(url, a.seat.token);
  pending.socket.pause();
  t.after(() => pending.socket.terminate());
  t.mock.timers.tick(5000);
  const resumed = peer(url, { type: "resume", token: a.seat.token });
  await resumed.until(f => f.phase === "playing");
  assert.equal(resumed.frame.slot, 0);
});

test("the rooms host acknowledges each handled input sequence and nothing else", bounded, async t => {
  const url = await serve(t, createRoomHost(counter, {}));
  const { a } = await pair(url);
  const epoch = a.frame.epoch;
  assert.equal(a.frame.ack, 0);
  a.send(1);
  assert.equal((await a.until(f => f.ack !== 0)).ack, 1);
  a.send(1);
  assert.equal((await a.until(f => f.ack !== 1)).ack, 2);
  // An input from an old epoch, an input whose sequence is not newer and a ping change nothing.
  const pong = new Promise<void>(resolve =>
    a.socket.on("message", bytes => {
      if (JSON.parse(bytes.toString()).type === "pong") resolve();
    }),
  );
  a.send(1, epoch - 1, 3);
  a.send(1, epoch, 2);
  a.send(1, epoch, 1);
  a.socket.send(JSON.stringify({ type: "ping" }));
  await pong;
  const tick = (await a.until(f => f.type === "snapshot")).tick;
  const later = await a.until(f => f.type === "snapshot" && f.tick > tick + 1);
  assert.equal(later.ack, 2);
  assert.deepEqual(later.state, [2, 0]);
  // The acknowledgement repeats the sequence, so it can skip numbers.
  a.send(1, epoch, 5);
  assert.equal((await a.until(f => f.type === "snapshot" && f.ack !== 2)).ack, 5);
});

test(
  "private interest snapshots replace entities on movement, teleport, removal and resume",
  bounded,
  async t => {
    const initial = [
      { id: "home", x: 0, owner: null },
      { id: "edge", x: 3, owner: null },
      { id: "away", x: 100, owner: null },
      { id: "beacon", x: 200, owner: 1 },
    ];
    type State = { positions: number[]; entities: typeof initial };
    type View = { id: string; x: number; y: number }[];
    const game: PrivateGame<State, number | "remove", View> = {
      slots: 2,
      tickMs: 20,
      initial: () => ({ positions: [0, 100], entities: initial }),
      accepts: (value): value is number | "remove" => value === "remove" || Number.isSafeInteger(value),
      legal: (_, slot, input) => input !== "remove" || slot === 0,
      step: (state, inputs) => ({
        positions: state.positions.map((x, slot) => {
          const input = inputs[slot];
          return typeof input === "number" ? input : x;
        }),
        entities: inputs[0] === "remove" ? state.entities.filter(e => e.id !== "away") : state.entities,
      }),
      view: (state, slot) =>
        projectInterest(
          state.entities,
          ({ id, x, owner }) => (owner === null || owner === slot ? { id, x, y: 0 } : null),
          {
            distance: { from: { x: state.positions[slot] ?? 0, y: 0 }, radius: 2 },
            relevant: e => e.id === "beacon" && state.positions[slot] === 100,
          },
        ),
    };
    const url = await serve(t, createRoomHost(game, {}));
    const { a, b } = await pair<View>(url);
    const home = { id: "home", x: 0, y: 0 };
    const edge = { id: "edge", x: 3, y: 0 };
    const away = { id: "away", x: 100, y: 0 };
    const beacon = { id: "beacon", x: 200, y: 0 };
    assert.deepEqual(a.frame.state, [home]);
    assert.deepEqual(b.frame.state, [away, beacon]);
    a.send(1);
    assert.deepEqual((await a.until(f => f.ack === 1)).state, [home, edge]);
    a.send(100);
    assert.deepEqual((await a.until(f => f.ack === 2)).state, [away]);
    function record(client: ReturnType<typeof peer<View>>) {
      const frames: (typeof client.frame)[] = [];
      client.socket.on("message", bytes => {
        const frame = JSON.parse(bytes.toString());
        if (frame.type === "snapshot") frames.push(frame);
      });
      return frames;
    }
    const first = record(a);
    const second = record(b);
    a.send("remove");
    await a.until(f => f.ack === 3);
    const removal = first.find(f => f.ack === 3);
    assert.ok(removal);
    assert.deepEqual(removal.state, []);
    await b.until(f => f.tick >= removal.tick);
    assert.deepEqual(second.find(f => f.tick === removal.tick)?.state, [beacon]);
    const token = b.seat.token;
    b.socket.terminate();
    await a.until(f => f.phase === "paused");
    const resumed = peer<View>(url, { type: "resume", token });
    const resumeFrames = record(resumed);
    await resumed.until(() => true);
    assert.deepEqual(resumeFrames[0]?.state, [beacon]);
    assert.deepEqual((await a.until(f => f.phase === "playing")).state, []);
    resumed.send(0);
    assert.deepEqual((await resumed.until(f => f.ack === 1)).state, [home]);
  },
);

test("batch overflow consumes sequence numbers and disconnect discards the batch", bounded, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let resolve = () => {};
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  const host = createRoomHost(
    {
      ...counter,
      accepts: (x): x is number => {
        if (x === 1) resolve();
        return counter.accepts(x);
      },
      tickMs: 250,
      batch: { limit: 2, select: inputs => inputs[0] ?? null },
    },
    {},
  );
  const { a, b } = await pair(await serve(t, host));
  a.send(0);
  a.send(0);
  a.send(1);
  await a.flush();
  t.mock.timers.tick(250);
  const result = await a.until(f => f.ack === 3);
  assert.equal(result.state[0], 0);
  a.send(1);
  await promise;
  b.socket.terminate();
  const paused = await a.until(f => f.phase === "paused");
  await peer(a.socket.url, { type: "resume", token: b.seat.token }).until(f => f.phase === "playing");
  t.mock.timers.tick(250);
  assert.equal((await a.until(f => f.tick > paused.tick)).state[0], 0);
});

test("open roster reserves seats while peers play and replays private replacements", bounded, async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const log: (readonly (number | null)[] | { slot: number; change: string })[] = [];
  const transition = (s: number[], slot: number, change: string) =>
    s.map((v, i) => (i === slot && change === "joined" ? 0 : v));
  const game: PrivateGame<number[], number, number> = {
    ...counter,
    slots: 4,
    initial: () => [0, 0, 0, 0],
    view: (s, i) => s[i] ?? 0,
    step(s, inputs) {
      log.push(inputs);
      return counter.step(s, inputs);
    },
  };
  const host = createRoomHost(
    game,
    {},
    {
      reconnectMs: 1000,
      roster(s, slot, change) {
        log.push({ slot, change });
        return transition(s, slot, change);
      },
    },
  );
  const url = await serve(t, host);
  const a = peer<number>(url, { type: "create" });
  await a.until(f => f.tick > 0);
  a.send(1);
  await a.until(f => f.state === 1);
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<number>(url, { type: "join", invite });
  await b.until(f => f.phase === "playing");
  assert.equal(b.frame.state, 0);
  b.send(2);
  await b.until(f => f.state === 2);
  const token = b.seat.token;
  assert.equal(await peer(url, { type: "resume", token }).closed, 4009);
  b.socket.terminate();
  await a.until(f => !f.connected[1] && f.epoch > b.frame.epoch);
  a.send(1);
  await a.until(f => f.state === 2);
  const back = peer<number>(url, { type: "resume", token });
  await back.until(f => f.slot === 1 && f.state === 2);
  assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
  back.socket.terminate();
  await a.until(f => f.epoch > back.frame.epoch);
  now = 1000;
  assert.equal(await peer(url, { type: "resume", token: back.seat.token }).closed, 4003);
  const fresh = peer<number>(url, { type: "join", invite });
  await fresh.until(f => f.slot === 1 && f.state === 0);
  await a.until(f => f.connected[1] === true);
  assert.equal(a.frame.state, 2);
  fresh.socket.terminate();
  await a.until(f => !f.connected[1]);
  a.socket.terminate();
  await a.closed;
  await poll(() => host.rooms.list()[0]?.phase === "paused");
  const tick = host.rooms.list()[0]?.tick;
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(host.rooms.list()[0]?.tick, tick);
  let state = game.initial();
  for (const event of JSON.parse(JSON.stringify(log)) as typeof log)
    state = "slot" in event ? transition(state, event.slot, event.change) : counter.step(state, event);
  assert.deepEqual(state, [2, 0, 0, 0]);
  now = 2000;
  assert.equal(await peer(url, { type: "resume", token: a.seat.token }).closed, 4003);
  assert.deepEqual(host.rooms.list(), []);
});

test("an expired invite cancels an unconfirmed guest without ending open play", bounded, async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const host = createRoomHost(counter, {}, { inviteMs: 1000, roster: state => [...state] });
  const url = await serve(t, host);
  const a = peer<number[]>(url, { type: "create" });
  await a.until(f => f.phase === "playing");
  const invite = a.seat.invite;
  assert(invite);
  const guest = new WebSocket(url);
  await once(guest, "open");
  guest.send(JSON.stringify({ type: "join", invite }));
  await once(guest, "message");
  now = 1000;
  guest.send(JSON.stringify({ type: "ready" }));
  assert.equal((await once(guest, "close"))[0], 4003);
  assert.equal(await peer(url, { type: "join", invite }).closed, 4001);
  a.send(1);
  assert.deepEqual((await a.until(f => f.state[0] === 1)).connected, [true, false]);
});

test("both hosts encode a public state once per update", bounded, async t => {
  const encoded: number[] = [];
  const tracked = (n: number) => ({
    n,
    toJSON() {
      encoded[n] = (encoded[n] ?? 0) + 1;
      return { n, price: "$&" };
    },
  });
  const game: Game<{ n: number }, never> = {
    slots: 3,
    tickMs: 20,
    requireFullRoom: true,
    initial: () => tracked(0),
    accepts: (_): _ is never => false,
    step: state => tracked(state.n + 1),
  };
  function check(frames: { slot: number; tick?: number; state: unknown }[]) {
    for (const [slot, frame] of frames.entries()) {
      assert.equal(frame.slot, slot);
      assert.deepEqual(frame.state, { n: frame.tick, price: "$&" });
    }
    // Roster changes send the first state again.
    assert.deepEqual(encoded.slice(1, 5), [1, 1, 1, 1]);
    encoded.length = 0;
  }

  const a = peer<unknown>(await serve(t, createRoomHost(game, {})), { type: "create" });
  await a.until(f => f.phase === "waiting");
  const { invite } = a.seat;
  assert(invite);
  const guests = [1, 2].map(() => peer<unknown>(a.socket.url, { type: "join", invite }));
  const slots = await Promise.all([a, ...guests].map(p => p.until(f => f.tick >= 5)));
  a.socket.send('{"type":"leave"}');
  assert.equal(await a.closed, 4004);
  check(slots.sort((x, y) => x.slot - y.slot));

  const server = createServer();
  const sockets = attachRoom(server, game);
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "ws://127.0.0.1:" + address.port + "/play";
  const frames = await Promise.all(
    [0, 1, 2].map(async () => {
      const socket = new WebSocket(url);
      for await (const [data] of on(socket, "message", { signal: t.signal })) {
        const frame = JSON.parse(String(data));
        if (frame.tick >= 5) return frame;
      }
    }),
  );
  check(frames.sort((x, y) => x.slot - y.slot));
});

test("a private view can reuse one object for every seat", bounded, async t => {
  const view = { slot: -1 };
  const reused = {
    ...counter,
    view: (_: number[], slot: number) => {
      view.slot = slot;
      return view;
    },
  };
  const seats = await pair<typeof view>(await serve(t, createRoomHost(reused, {})));
  assert.deepEqual([seats.a.frame.state.slot, seats.b.frame.state.slot], [0, 1]);
});

test("partial rooms isolate congested peers and never expose another projection", bounded, async t => {
  const host = createRoomHost(
    { ...counter, view: (_, slot) => ({ entities: [{ id: slot, secret: "seat-" + slot }] }) },
    {},
    { partial: true },
  );
  const { a, b } = await pair(await serve(t, host));
  const [slow] = host.sockets.clients;
  assert(slow);
  const start = b.frame.tick;
  Object.defineProperty(slow, "bufferedAmount", { value: 65537 });
  const next = await b.until(f => f.tick >= start + 2);
  assert(!JSON.stringify(next).includes("seat-0"));
  assert.equal(next.phase, "playing");
  assert.equal(await a.closed, 1006);
  const paused = await b.until(f => f.phase === "paused");
  assert("base" in paused && paused.base === null);
  assert(JSON.stringify(paused).includes("seat-1"));
  const back = peer(a.socket.url, { type: "resume", token: a.seat.token });
  const full = await back.until(f => f.phase === "playing");
  assert("base" in full && full.base === null);
  assert(!JSON.stringify(full).includes("seat-1"));
});

test(
  "replacement seats never inherit partial events and a full journal cannot stop peers",
  bounded,
  async t => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const host = createRoomHost(
      {
        ...counter,
        tickMs: 5,
        view: (s, slot) => ({
          entities: [],
          critical: slot === 1 && s[1] === 2 ? ["old private event"] : [],
        }),
      },
      {},
      {
        roster: (state, slot, change) =>
          state.map((score, i) => (slot === i && change === "joined" ? 0 : score)),
        partial: true,
        reconnectMs: 1000,
      },
    );
    const url = await serve(t, host);
    const a = peer(url, { type: "create" });
    await a.until(f => f.tick > 0);
    const invite = a.seat.invite;
    assert(invite);
    const b = peer(url, { type: "join", invite });
    await b.until(f => f.connected[1] === true);
    b.send(2);
    await b.until(f => JSON.stringify(f).includes("old private event"));
    // This raw peer never acknowledges. A full journal disconnects it.
    await b.closed;
    const alone = await a.until(f => !f.connected[1]);
    const delayed = new WebSocket(url);
    await once(delayed, "open");
    delayed.send(JSON.stringify({ type: "resume", token: b.seat.token }));
    const [packet] = await once(delayed, "message");
    const offer = JSON.parse(packet.toString());
    assert.equal(offer.journalV1.retained.length, 64);
    await a.until(f => f.tick > alone.tick + 3);
    assert(!a.frame.connected[1]);
    delayed.send(JSON.stringify({ type: "ready", receivedV1: offer.journalV1.tick }));
    const resumed = await a.until(f => f.connected[1] === true);
    await a.until(f => f.tick > resumed.tick);
    delayed.terminate();
    await a.until(f => !f.connected[1]);
    now = 1000;
    const c = peer(url, { type: "join", invite });
    const first = await c.until(f => f.slot === 1);
    assert(!JSON.stringify(first).includes("old private event"));
    assert(!JSON.stringify(await c.until(f => f.tick > first.tick)).includes("old private event"));
  },
);

test("a flood drops its own connection and leaves other rooms in play", bounded, async t => {
  const host = createRoomHost(counter, {}, { maxRooms: 2 });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const other = await pair(url);
  // A burst below the budget keeps its seat.
  for (let i = 0; i < 9000; i++) a.send(1);
  await a.until(f => f.ack === 9000);
  // Watch the host's end of the connection. The client can see the drop much later.
  const [remote] = host.sockets.clients;
  assert(remote);
  const sent = t.mock.method(remote, "send");
  const dropped = once(remote, "close", { signal: t.signal });
  for (let i = 0; i < 30000; i++) a.socket.send('{"type":"ping"}');
  assert.equal((await dropped)[0], 1006);
  const pongs = sent.mock.calls.filter(call => call.arguments[0] === '{"type":"pong"}').length;
  assert(pongs > 0 && pongs <= 50, `${pongs} pongs`);
  await b.until(f => f.phase === "paused");
  const { tick } = other.a.frame;
  await other.a.until(f => f.tick > tick + 5);
  // The drop is a normal disconnect, so the player can return.
  const back = peer<number[]>(url, { type: "resume", token: a.seat.token });
  assert.equal((await back.until(f => f.phase === "playing")).slot, 0);
});

test("a connection that floods before admission is dropped", bounded, async t => {
  const host = createRoomHost(counter, {});
  const url = await serve(t, host);
  // The first message fails admission. The host then waits for a close reply and would read on.
  const socket = new WebSocket(url);
  await once(socket, "open");
  const [remote] = host.sockets.clients;
  assert(remote);
  const terminated = t.mock.method(remote, "terminate");
  const closed = once(remote, "close");
  for (let i = 0; i < 30000; i++) socket.send("0");
  await closed;
  assert(terminated.mock.callCount() > 0);
  assert.deepEqual(host.rooms.list(), []);
});

const table: Game<number[], number> = { ...counter, slots: 4, initial: () => [0, 0, 0, 0] };

/** A host whose clock and timers move only with advance(). */
async function waitingHost(
  t: TestContext,
  options: RoomOptions<number[], number, number> = {},
  game: Game<number[], number> = counter,
  apis: ("setTimeout" | "setInterval")[] = ["setTimeout"],
) {
  t.mock.timers.enable({ apis });
  // Whole milliseconds, so the sum of two steps meets a deadline exactly.
  let now = Math.ceil(performance.now());
  let step = 0;
  t.mock.method(performance, "now", () => {
    now += step;
    return now;
  });
  const events = new EventEmitter();
  const log: string[] = [];
  const host = createRoomHost(
    game,
    {},
    {
      inviteMs: 300_000,
      reconnectMs: 60_000,
      ...options,
      onEvent(event) {
        log.push(event.type + ("slot" in event ? " " + event.slot : ""));
        events.emit(event.type);
      },
    },
  );
  const url = await serve(t, host);
  type Client = ReturnType<typeof peer<number[]>>;
  const connect = (request: Parameters<typeof peer>[1]) => peer<number[]>(url, request);
  return {
    url,
    connect,
    log,
    rooms: host.rooms,
    room: () => host.rooms.list()[0],
    advance(ms: number) {
      now += ms;
      t.mock.timers.tick(ms);
    },
    /** Move the clock at each read, so a deadline can pass between two checks. */
    creep(ms: number) {
      step = ms;
    },
    /** Move the clock but run no timer, as on a busy host. */
    skip(ms: number) {
      now += ms;
    },
    /** Lose a connection and wait until the host knows. */
    async drop(client: Client) {
      const dropped = once(events, "disconnected", { signal: t.signal });
      client.socket.terminate();
      await dropped;
    },
    async create() {
      const a = connect({ type: "create" });
      await a.until(() => true);
      const invite = a.seat.invite;
      assert(invite);
      return { a, invite };
    },
    async join(invite: string) {
      const guest = connect({ type: "join", invite });
      await guest.until(() => true);
      return guest;
    },
    async resume(client: Client) {
      const back = connect({ type: "resume", token: client.seat.token });
      await back.until(() => true);
      return back;
    },
    refused: (request: Parameters<typeof peer>[1]) => connect(request).closed,
  };
}

const leave = (client: { socket: WebSocket }) => client.socket.send(JSON.stringify({ type: "leave" }));
const release = (client: { socket: WebSocket }) => client.socket.send(JSON.stringify({ type: "release" }));
/** Collect the invites that the host sends after the seat. The other frames keep their usual handling. */
function newInvites(client: { socket: WebSocket }) {
  const found: string[] = [];
  client.socket.on("message", bytes => {
    const frame = JSON.parse(bytes.toString());
    if (frame.type === "invite") {
      assert.deepEqual(Object.keys(frame), ["type", "invite"]);
      found.push(frame.invite);
    }
  });
  return found;
}
/** Wait until the host has handled every message that this player sent before. */
async function handled(client: ReturnType<typeof peer<number[]>>) {
  const before = client.frame.ack ?? 0;
  client.send(1);
  await client.until(f => (f.ack ?? 0) > before);
}

test("the creator can be away until the invite ends before the match starts", bounded, async t => {
  const { room, advance, drop, create, join, resume, refused } = await waitingHost(t);
  const { a, invite } = await create();
  await drop(a);
  assert.equal(room()?.phase, "waiting");
  advance(200_000);
  assert.equal(room()?.phase, "waiting");
  // The guest waits. Two seats have owners, but they were never connected together.
  const b = await join(invite);
  assert.equal(b.frame.phase, "waiting");
  assert.deepEqual(b.frame.connected, [false, true]);
  assert.equal(b.frame.expiresInMs, 100_000);
  assert.equal(await refused({ type: "join", invite }), 4001);
  advance(99_999);
  const back = await resume(a);
  assert.equal(back.seat.invite, invite);
  assert.equal(back.frame.roomId, a.frame.roomId);
  await Promise.all([back, b].map(p => p.until(f => f.phase === "playing" && f.tick > 0)));
  // The start retires the invite and its deadline.
  assert.equal(await refused({ type: "join", invite }), 4001);
  advance(1000);
  b.send(2);
  await back.until(f => f.state[1] === 2);
  assert.equal(await refused({ type: "resume", token: a.seat.token }), 4003);
});

test("an absent guest gives up the seat and the waiting room stays open", bounded, async t => {
  const { url, log, room, advance, drop, create, join, resume, refused } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  const b = await join(invite);
  const c = await join(invite);
  await drop(b);
  const dropped = await a.until(f => f.connected[2] === true && f.connected[1] === false);
  // The players see the time that the room has left, not the time that the seat has left.
  assert.equal(dropped.phase, "waiting");
  assert.equal(dropped.expiresInMs, 300_000);
  // Until the reconnect deadline the seat belongs to its player. A new guest takes the next one.
  advance(59_999);
  const back = await resume(b);
  assert.equal(back.frame.slot, 1);
  await drop(back);
  await a.until(f => f.connected[1] === false && f.epoch > back.frame.epoch);
  const d = await join(invite);
  assert.equal(d.frame.slot, 3);
  assert.equal(await refused({ type: "join", invite }), 4001);
  // An unconfirmed return does not extend the deadline.
  advance(58_000);
  const pending = await unconfirmed(url, back.seat.token);
  const { epoch } = await a.until(f => f.connected[3] === true);
  advance(2000);
  assert.equal((await pending.closed)[0], 4003);
  const released = await a.until(f => f.epoch > epoch);
  assert.equal(released.phase, "waiting");
  assert.deepEqual(released.connected, [true, false, true, true]);
  for (const token of [back.seat.token, pending.token])
    assert.equal(await refused({ type: "resume", token }), 4003);
  assert.equal(room()?.tick, 0);
  const e = await join(invite);
  assert.equal(e.frame.slot, 1);
  const players = [a, e, c, d];
  await Promise.all(players.map(p => p.until(f => f.phase === "playing" && f.tick > 0)));
  e.send(2);
  for (const player of players) await player.until(f => f.state[1] === 2);
  assert(!log.some(entry => entry.startsWith("closed")));
});

test("a new guest can take an expired seat before its timer runs", bounded, async t => {
  const { skip, drop, create, join, refused } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  const b = await join(invite);
  await join(invite);
  await drop(b);
  await join(invite);
  assert.equal(await refused({ type: "join", invite }), 4001);
  skip(60_000);
  const next = await join(invite);
  assert.equal(next.frame.slot, 1);
  assert.equal(await refused({ type: "resume", token: b.seat.token }), 4003);
  await a.until(f => f.phase === "playing" && f.tick > 0);
});

test("a waiting room outlives the absence of both players", bounded, async t => {
  const { rooms, room, advance, drop, create, join, resume, refused } = await waitingHost(t);
  const { a, invite } = await create();
  await drop(a);
  const b = await join(invite);
  await drop(b);
  assert.equal(room()?.phase, "waiting");
  advance(60_000);
  assert.equal(await refused({ type: "resume", token: b.seat.token }), 4003);
  const back = await resume(a);
  assert.equal(back.frame.phase, "waiting");
  assert.equal(back.seat.invite, invite);
  const next = await join(invite);
  assert.equal(next.frame.slot, 1);
  await back.until(f => f.phase === "playing" && f.tick > 0);
  leave(next);
  assert.equal(await back.closed, 4004);
  assert.deepEqual(rooms.list(), []);
});

test("a guest can leave a waiting room without the other players", bounded, async t => {
  const { log, rooms, create, join, refused } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  const b = await join(invite);
  const c = await join(invite);
  // The creator cannot give up the first seat.
  release(a);
  release(b);
  assert.equal(await b.closed, 4004);
  const left = await a.until(f => f.connected[2] === true && f.connected[1] === false);
  assert.equal(left.phase, "waiting");
  assert.equal(await refused({ type: "resume", token: b.seat.token }), 4003);
  const d = await join(invite);
  assert.equal(d.frame.slot, 1);
  // The late close of the old connection does not touch the new guest.
  assert.deepEqual(log, ["joined 0", "joined 1", "joined 2", "disconnected 1", "joined 1"]);
  leave(a);
  assert.deepEqual(await Promise.all([a, c, d].map(p => p.closed)), [4004, 4004, 4004]);
  assert.deepEqual(rooms.list(), []);
});

test("each player can leave an open roster and the others play on", bounded, async t => {
  const changes: string[] = [];
  const roster: RoomOptions<number[], number>["roster"] = (state, slot, change) => {
    changes.push(`${change} ${slot}`);
    return state.map((score, i) => (i === slot && change === "joined" ? 0 : score));
  };
  const { rooms, room, advance, create, join, refused } = await waitingHost(t, { roster }, table);
  const { a, invite } = await create();
  const [b, c, d] = [await join(invite), await join(invite), await join(invite)];
  assert.equal(await refused({ type: "join", invite }), 4001);
  b.send(2);
  await a.until(f => f.state[1] === 2);
  // An extra field is not a request to leave.
  d.socket.send(JSON.stringify({ type: "release", slot: 1 }));
  // An old or changed client sends the other message. It must not end the match either.
  release(b);
  assert.equal(await b.closed, 4004);
  leave(c);
  assert.equal(await c.closed, 4004);
  const left = await a.until(f => !f.connected[1] && !f.connected[2]);
  assert.equal(left.phase, "playing");
  assert.deepEqual(left.connected, [true, false, false, true]);
  assert.equal(await refused({ type: "resume", token: b.seat.token }), 4003);
  // The seat is free at once, and its new player starts from zero.
  const e = await join(invite);
  assert.equal(e.frame.slot, 1);
  assert.equal(e.frame.state[1], 0);
  assert.equal(e.seat.invite, undefined);

  // The creator can leave too. The next player in the first seat gets the invite and can end the match.
  release(a);
  assert.equal(await a.closed, 4004);
  await d.until(f => !f.connected[0]);
  const { tick } = d.frame;
  await d.until(f => f.tick > tick + 2);
  const next = await join(invite);
  assert.equal(next.frame.slot, 0);
  assert.equal(next.seat.invite, invite);
  assert.deepEqual(changes, [
    ...[0, 1, 2, 3].map(slot => `joined ${slot}`),
    "disconnected 1",
    "disconnected 2",
    "joined 1",
    "disconnected 0",
    "joined 0",
  ]);

  // The room closes when its last player leaves, also after the end of the invite.
  advance(300_000);
  for (const player of [next, d]) release(player);
  await e.until(f => f.connected.filter(Boolean).length === 1);
  assert.equal(room()?.phase, "playing");
  assert.equal(await refused({ type: "join", invite }), 4001);
  release(e);
  assert.equal(await e.closed, 4004);
  assert.deepEqual(rooms.list(), []);
});

test("the first seat of an open roster can remove a player", bounded, async t => {
  const changes: string[] = [];
  const { url, rooms, log, advance, drop, create, join, connect, refused } = await waitingHost(
    t,
    {
      roster(state, slot, change) {
        changes.push(`${change} ${slot}`);
        return [...state];
      },
    },
    table,
  );
  const { a, invite } = await create();
  const invites = newInvites(a);
  const [b, c] = [await join(invite), await join(invite)];
  const guestInvites = newInvites(c);
  await a.until(f => f.connected[2] === true);
  advance(100_000);
  const remove = (from: typeof a, slot: unknown, epoch = from.frame.epoch, extra = {}) =>
    from.socket.send(JSON.stringify({ type: "remove", slot, epoch, ...extra }));

  // Refuse a guest, an old or future epoch, the own seat, an empty seat and every malformed request.
  await c.until(f => f.epoch === a.frame.epoch);
  remove(c, 1);
  remove(c, 0);
  await handled(c);
  remove(a, 1, a.frame.epoch - 1);
  remove(a, 1, a.frame.epoch + 1);
  for (const slot of [0, 3, 4, -1, 1.5, "1", null, [1]]) remove(a, slot);
  remove(a, 1, a.frame.epoch, { extra: 1 });
  a.socket.send(JSON.stringify({ type: "remove", slot: 1 }));
  await handled(a);
  assert.deepEqual(a.frame.connected, [true, true, true, false]);
  assert.deepEqual(invites, []);

  // A guest who still has to confirm came with the old invite, so that seat goes too.
  const pending = new WebSocket(url);
  t.after(() => pending.terminate());
  await once(pending, "open");
  pending.send(JSON.stringify({ type: "join", invite }));
  await once(pending, "message");
  const cancelled = once(pending, "close");
  const { epoch } = a.frame;
  advance(4000);
  remove(a, 1);
  // The second click has the epoch of the first, so it cannot remove anyone else.
  remove(a, 2, epoch);
  assert.equal(await b.closed, 4014);
  assert.equal((await cancelled)[0], 4001);
  const left = await a.until(f => f.connected[1] === false);
  assert.equal(left.phase, "playing");
  assert.deepEqual(left.connected, [true, false, true, false]);
  assert.equal(invites.length, 1);
  const [next] = invites;
  assert(next && next !== invite && /^[A-HJ-NP-Z2-9]{12}$/.test(next));
  assert.equal(await refused({ type: "join", invite }), 4001);
  assert.equal(await refused({ type: "resume", token: b.seat.token }), 4003);

  // The next player gets the free seat. A click from before that cannot remove them.
  const d = await join(next);
  assert.equal(d.frame.slot, 1);
  await a.until(f => f.connected[1] === true);
  remove(a, 1, left.epoch);
  await handled(a);
  assert.equal(a.frame.connected[1], true);

  // An absent player loses the reserved seat, also in the middle of a return. The game hears of it once.
  await drop(c);
  await a.until(f => f.connected[2] === false);
  const back = await unconfirmed(url, c.seat.token);
  remove(a, 2);
  assert.equal((await back.closed)[0], 4014);
  await a.until(() => invites.length === 2);
  for (const token of [c.seat.token, back.token])
    assert.equal(await refused({ type: "resume", token }), 4003);
  assert.equal(await refused({ type: "join", invite: next }), 4001);
  const last = invites[1];
  assert(last);
  // Both removals came long after the creation. The invite still ends 300 seconds after the creation.
  advance(195_999);
  const e = await join(last);
  assert.equal(e.frame.slot, 2);
  const seats = [
    "joined 0",
    "joined 1",
    "joined 2",
    "disconnected 1",
    "joined 1",
    "disconnected 2",
    "joined 2",
  ];
  assert.deepEqual(changes, seats);
  assert.deepEqual(log, seats);

  // A resume gives the current invite.
  await drop(a);
  const again = connect({ type: "resume", token: a.seat.token });
  await again.until(() => true);
  assert.equal(again.seat.invite, last);
  const late = newInvites(again);
  advance(1);
  assert.equal(await refused({ type: "join", invite: last }), 4001);
  await again.until(f => f.connected[2] === true);
  remove(again, 2);
  assert.equal(await e.closed, 4014);
  await again.until(f => f.connected[2] === false);
  assert.deepEqual([late, guestInvites], [[], []]);
  assert.equal(rooms.list()[0]?.phase, "playing");
});

test("the end of a reservation drops the commands of the previous epoch", bounded, async t => {
  for (const ending of ["removal", "expiry"]) {
    await t.test(ending, async t => {
      const { room, advance, drop, create, connect, join } = await waitingHost(
        t,
        { roster: state => [...state], heartbeatMs: 1_000_000 },
        { ...table, tickMs: 100_000, inputPolicy: "first" },
        ["setTimeout", "setInterval"],
      );
      const { a, invite } = await create();
      const b = await join(invite);
      const c = connect({ type: "join", invite, name: "Cy" });
      await c.until(() => true);
      await drop(c);
      const { epoch } = await b.until(f => f.connected[2] === false);
      advance(59_999);
      b.send(1);
      await b.flush();
      if (ending === "expiry") advance(1);
      else a.socket.send(JSON.stringify({ type: "remove", slot: 2, epoch }));
      await b.until(f => f.epoch > epoch);
      b.send(2);
      await b.flush();
      assert.equal(room()?.tick, 0);
      advance(100_000 - (ending === "expiry" ? 60_000 : 59_999));
      assert.deepEqual((await b.until(f => f.tick === 1)).state, [0, 2, 0, 0]);
    });
  }
});

test("a room with fixed seats ignores a request to remove a player", bounded, async t => {
  const { create, join } = await waitingHost(t);
  const { a, invite } = await create();
  const b = await join(invite);
  await a.until(f => f.phase === "playing");
  a.socket.send(JSON.stringify({ type: "remove", slot: 1, epoch: a.frame.epoch }));
  await handled(a);
  assert.deepEqual(a.frame.connected, [true, true]);
  assert.equal(b.socket.readyState, WebSocket.OPEN);
});

test("a room stays open for an absent player when the last connected player leaves", bounded, async t => {
  const { rooms, room, advance, drop, create, join, resume } = await waitingHost(
    t,
    { roster: s => [...s] },
    table,
  );
  const { a, invite } = await create();
  const b = await join(invite);
  await drop(b);
  release(a);
  assert.equal(await a.closed, 4004);
  assert.equal(room()?.phase, "paused");
  const back = await resume(b);
  assert.equal(back.frame.phase, "playing");
  await drop(back);
  advance(60_000);
  assert.deepEqual(rooms.list(), []);
});

test("a release that arrives after the start changes nothing", bounded, async t => {
  const { log, rooms, create, join } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  const guests = [await join(invite), await join(invite)];
  const last = await join(invite);
  const [b] = guests;
  assert(b);
  // The guest sent this before the first playing frame arrived.
  release(b);
  await b.until(f => f.phase === "playing");
  b.send(2);
  for (const player of [a, ...guests, last]) await player.until(f => f.state[1] === 2);
  assert.deepEqual(log, ["joined 0", "joined 1", "joined 2", "joined 3"]);
  // It also changes nothing during a pause.
  last.socket.terminate();
  await b.until(f => f.phase === "paused");
  release(b);
  b.socket.send(JSON.stringify({ type: "ping" }));
  await new Promise<void>(resolve =>
    b.socket.on("message", bytes => {
      if (JSON.parse(bytes.toString()).type === "pong") resolve();
    }),
  );
  assert.deepEqual(rooms.list()[0]?.connected, [true, true, true, false]);
  leave(b);
  assert.equal(await a.closed, 4004);
});

test("a leave from a waiting guest still ends the room", bounded, async t => {
  const { rooms, create, join } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  leave(await join(invite));
  assert.equal(await a.closed, 4004);
  assert.deepEqual(rooms.list(), []);
});

test("two guest deadlines during one check cannot close a waiting room", bounded, async t => {
  for (let gap = 0; gap <= 8; gap++)
    await t.test(`${gap} reads before the first deadline`, async t => {
      const { log, advance, skip, creep, drop, create, join } = await waitingHost(t, {}, table);
      const { a, invite } = await create();
      const b = await join(invite);
      const c = await join(invite);
      await drop(b);
      skip(1);
      await drop(c);
      await a.until(f => !f.connected[1] && !f.connected[2]);
      // The second deadline is one read after the first.
      skip(59_999 - gap);
      creep(1);
      await join(invite);
      creep(0);
      advance(10);
      for (let guest = 0; guest < 2; guest++) await join(invite);
      await a.until(f => f.phase === "playing");
      assert(!log.some(entry => entry.startsWith("closed")));
    });
});

test("a deadline between two checks never revives a released seat", bounded, async t => {
  const results: string[] = [];
  for (let gap = 1; gap <= 8; gap++)
    await t.test(`${gap} reads before the deadline`, async t => {
      const { url, log, rooms, skip, creep, drop, create, join, refused } = await waitingHost(t, {}, table);
      const { a, invite } = await create();
      const b = await join(invite);
      await drop(b);
      const pending = await unconfirmed(url, b.seat.token);
      const { epoch } = await a.until(f => f.connected[1] === false && f.epoch > b.frame.epoch);
      skip(60_000 - gap);
      creep(1);
      const outcome = Promise.race([
        pending.closed.then(([code]) => String(code)),
        once(pending.socket, "message").then(() => "resumed"),
      ]);
      pending.socket.send(JSON.stringify({ type: "ready" }));
      const result = await outcome;
      creep(0);
      results.push(result);
      await a.until(f => f.epoch > epoch);
      if (result === "resumed") {
        assert.deepEqual(log.slice(2), ["disconnected 1", "resumed 1"]);
        pending.socket.terminate();
        await pending.closed;
      } else {
        assert.equal(result, "4003");
        assert.deepEqual(log.slice(2), ["disconnected 1"]);
        assert.equal(await refused({ type: "resume", token: pending.token }), 4003);
        assert.equal((await join(invite)).frame.slot, 1);
      }
      assert.equal(rooms.list().length, 1);
    });
  // The range covers both sides of the deadline.
  assert.deepEqual([...new Set(results)].sort(), ["4003", "resumed"]);
});

test("a new guest cannot confirm across the invite deadline", bounded, async t => {
  const results: string[] = [];
  for (let gap = 1; gap <= 8; gap++)
    await t.test(`${gap} reads before the deadline`, async t => {
      const { url, rooms, skip, creep, create } = await waitingHost(t, {}, table);
      const { a, invite } = await create();
      const socket = new WebSocket(url);
      await once(socket, "open");
      socket.send(JSON.stringify({ type: "join", invite }));
      await once(socket, "message");
      const closed = once(socket, "close").then(([code]) => String(code));
      const joined = once(socket, "message").then(() => "joined");
      skip(300_000 - gap);
      creep(1);
      socket.send(JSON.stringify({ type: "ready" }));
      const result = await Promise.race([closed, joined]);
      creep(0);
      results.push(result);
      if (result === "4003") {
        assert.equal(await a.closed, 4003);
        assert.deepEqual(rooms.list(), []);
      } else socket.terminate();
      await closed;
    });
  assert(results.includes("4003"));
});

test("the invite deadline ends a waiting room for everyone", bounded, async t => {
  const { rooms, advance, drop, create, join, refused } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  const b = await join(invite);
  const c = await join(invite);
  advance(290_000);
  await drop(a);
  await drop(c);
  // Neither absence outlives the invite, although the guest has a longer reconnect time.
  const waiting = await b.until(f => !f.connected[0] && !f.connected[2]);
  assert.equal(waiting.expiresInMs, 10_000);
  advance(9999);
  assert.equal(rooms.list().length, 1);
  advance(1);
  assert.equal(await b.closed, 4003);
  assert.deepEqual(rooms.list(), []);
  assert.equal(await refused({ type: "join", invite }), 4001);
  for (const client of [a, c])
    assert.equal(await refused({ type: "resume", token: client.seat.token }), 4003);
});

test("a full room keeps its reconnect rules, even before the first step", bounded, async t => {
  for (const tickMs of [20, 2_000_000_000]) {
    for (const ending of ["expiry", "leave"]) {
      await t.test(`${ending} with ${tickMs} ms ticks`, async t => {
        const game = { ...counter, tickMs };
        const { rooms, advance, drop, create, join, resume, refused } = await waitingHost(t, {}, game);
        const { a, invite } = await create();
        const b = await join(invite);
        await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
        if (tickMs === 20) await a.until(f => f.tick > 0);
        assert.equal(await refused({ type: "join", invite }), 4001);
        if (ending === "leave") {
          leave(b);
          assert.equal(await a.closed, 4004);
        } else {
          await drop(a);
          const paused = await b.until(f => f.phase === "paused");
          assert.equal(paused.expiresInMs, 60_000);
          const back = await resume(a);
          assert.equal(back.seat.invite, undefined);
          await drop(b);
          assert.equal((await back.until(f => f.phase === "paused")).expiresInMs, 60_000);
          advance(59_999);
          assert.equal(rooms.list().length, 1);
          advance(1);
          assert.equal(await back.closed, 4003);
        }
        assert.deepEqual(rooms.list(), []);
      });
    }
  }
});

test("a host with saves or recovery never gives a waiting seat to another player", bounded, async t => {
  const hosts: Record<string, () => RoomOptions<number[], number, number>> = {
    saves: () => ({
      saves: {
        store: createLocalSaveStore(directory()),
        gameId: "counter",
        progress: (state, slot) => state[slot] ?? 0,
        accepts: (value): value is number => Number.isSafeInteger(value),
        restore: (state, slot, saved) => state.with(slot, saved),
      },
    }),
    recovery: () => ({
      recovery: {
        path: directory(),
        gameId: "counter",
        acceptsState: (value): value is number[] => Array.isArray(value),
      },
    }),
  };
  for (const [name, options] of Object.entries(hosts)) {
    await t.test(name, async t => {
      const { rooms, room, advance, drop, create, join, resume, refused } = await waitingHost(t, options());
      // The creator can be away and the invite stays, as on other hosts.
      const first = await create();
      await drop(first.a);
      assert.equal(room()?.phase, "waiting");
      advance(200_000);
      const guest = await join(first.invite);
      assert.equal(guest.frame.phase, "waiting");
      assert.equal(await refused({ type: "join", invite: first.invite }), 4001);
      const back = await resume(first.a);
      assert.equal(back.seat.invite, first.invite);
      await Promise.all([back, guest].map(p => p.until(f => f.phase === "playing" && f.tick > 0)));
      leave(back);
      assert.equal(await guest.closed, 4004);
      // A guest who leaves or stays away still ends the room.
      for (const code of [4004, 4003]) {
        const { a, invite } = await create();
        await drop(a);
        const b = await join(invite);
        if (code === 4004) {
          release(b);
          assert.equal(await b.closed, 4004);
        } else {
          await drop(b);
          advance(59_999);
          assert.equal(rooms.list().length, 1);
          advance(1);
        }
        assert.deepEqual(rooms.list(), []);
        assert.equal(await refused({ type: "resume", token: a.seat.token }), 4003);
      }
    });
  }
});

test("a restored match, an open roster and a verification room keep their rules", bounded, async t => {
  const recovery = {
    path: directory(),
    gameId: "counter",
    acceptsState: (value: unknown): value is number[] => Array.isArray(value),
  };
  const slow = { ...counter, tickMs: 2_000_000_000 };
  let token = "";
  await t.test("saved before the first step", async t => {
    const { rooms, create, join } = await waitingHost(t, { recovery }, slow);
    const { a, invite } = await create();
    await join(invite);
    await a.until(f => f.phase === "playing");
    token = a.seat.token;
    await rooms.stop();
  });
  await t.test("restored before the first step", async t => {
    const { connect, rooms, room, advance } = await waitingHost(t, { recovery }, slow);
    assert.equal(room()?.phase, "paused");
    const back = connect({ type: "resume", token });
    const paused = await back.until(f => f.phase === "paused");
    assert(paused.tick === 0 && paused.expiresInMs && paused.expiresInMs <= 60_000);
    advance(60_000);
    assert.equal(await back.closed, 4003);
    assert.deepEqual(rooms.list(), []);
  });
  await t.test("open roster", async t => {
    const { rooms, room, advance, drop, create, join } = await waitingHost(t, { roster: s => [...s] }, table);
    for (const ending of ["leave", "expiry"]) {
      const { a, invite } = await create();
      assert.equal(a.frame.phase, "playing");
      const b = await join(invite);
      if (ending === "leave") {
        leave(a);
        assert.equal(await b.closed, 4004);
      } else {
        await drop(b);
        await drop(a);
        assert.equal(room()?.phase, "paused");
        advance(60_000);
      }
      assert.deepEqual(rooms.list(), []);
    }
  });
  await t.test("verification", async t => {
    const { rooms, room, advance, drop, join } = await waitingHost(t, { verifyScore: () => false });
    for (const ending of ["expiry", "guest", "leave"]) {
      const run = rooms.verify();
      assert(run.ok);
      const a = await join(run.invite);
      await drop(a);
      assert.equal(room()?.phase, "paused");
      if (ending !== "expiry") {
        const b = await join(run.invite);
        assert.equal(b.frame.phase, "paused");
        if (ending === "leave") {
          leave(b);
          assert.equal(await b.closed, 4004);
        } else {
          await drop(b);
          advance(60_000);
        }
      } else advance(60_000);
      assert.equal(run.progress().closeCode, ending === "leave" ? 4004 : 4003);
      assert.deepEqual(rooms.list(), []);
    }
  });
});

/** Call this before the frame can arrive. Unlike until(), it also sees a frame that a later one replaces at once. */
function arrival(
  client: { socket: WebSocket },
  check: (frame: RoomSnapshot<unknown>) => boolean = () => true,
) {
  return new Promise<RoomSnapshot<unknown>>(resolve => {
    client.socket.on("message", data => {
      const frame = JSON.parse(String(data));
      if (frame.type !== "seat" && check(frame)) resolve(frame);
    });
  });
}

/** Create a one-seat room with a name and read the name back from its first frame. */
async function named(url: string, name: unknown) {
  const only = peer<number[]>(url, { type: "create", name } as never);
  const { names } = await arrival(only);
  only.socket.terminate();
  await only.closed;
  return names?.[0];
}

test("the host cleans each name before another player sees it", bounded, async t => {
  const url = await serve(t, createRoomHost({ ...counter, slots: 1, initial: () => [0] }, {}));
  for (const [raw, clean] of [
    ["Ana", "Ana"],
    ["  Ana \t\n Lee\u00a0\u3000 ", "Ana Lee"],
    ["<img src=x onerror=1>", "<img src=x onerror=1"],
    ["\u202eanA\u2066\u200f", "anA"],
    ["A\u200bn\u200da\ufeff\u2060\u00ad", "Ana"],
    ["A\u034fn\ufe0fa\u3164\u{e0041}", "Ana"],
    ["A\u0000n\u001b\u0085a", "Ana"],
    ["A\ud800n\udc00a", "Ana"],
    ["\ud83d\ude00".repeat(21), "\ud83d\ude00".repeat(20)],
    ["Zoe\u0308", "Zo\u00eb"],
    ["Zoe\u200b\u0308", "Zo\u00eb"],
    ["\u0301\u0302 Ana", "Ana"],
    ["x" + "\u0316".repeat(79), "x" + "\u0316".repeat(3)],
    ["1234567890123456789 x", "1234567890123456789"],
    ["x".repeat(80), "x".repeat(20)],
    ["أنا", "أنا"],
    ["", undefined],
    [" \u2800\u200b\u202e\ud800 ", undefined],
  ] as const)
    assert.equal(await named(url, raw), clean, JSON.stringify(raw));
  for (const name of ["x".repeat(81), 1, null, true, ["Ana"], {}])
    assert.equal(await peer(url, { type: "create", name } as never).closed, 4008, JSON.stringify(name));
  assert.equal(await peer(url, { type: "join", invite: "unknown", name: 1 } as never).closed, 4008);
  assert.equal(await peer(url, { type: "resume", token: "unknown", name: "Ana" } as never).closed, 4008);
  // The longest legal admission stays inside the message limit, even with every unit escaped.
  const profile = "a".repeat(43);
  assert.equal(
    await peer(url, { type: "join", invite: "A".repeat(12), profile, name: "\ud800".repeat(80) }).closed,
    4001,
  );
});

test("equal names get a number that no other seat has", bounded, async t => {
  const long = "Maximilian the Great";
  const given = [
    ...["Ana", "Ana", "Ana 2", "Ana", "player 1", "Player 6", long, long, "ana", undefined],
    ...["YOU", "you", "Coral (you)", "Fifteen big (You)", "Fifteen big (you)"],
    ...["maximilian the gre 2", "Yousef", "PLAYER 18", long.toUpperCase()],
  ];
  const slots = given.length;
  const game = { ...counter, slots, initial: () => Array<number>(slots).fill(0) };
  const url = await serve(t, createRoomHost(game, {}));
  const a = peer<number[]>(url, { type: "create", name: "Ana" });
  await a.until(() => true);
  const { invite } = a.seat;
  assert(invite);
  const full = arrival(a, f => f.phase === "playing");
  for (const [slot, name] of given.entries()) {
    if (!slot) continue;
    await peer(url, { type: "join", invite, ...(name ? { name } : {}) }).until(f => f.slot === slot);
  }
  const { names } = await full;
  assert(names);
  const all = names.flatMap(name => name?.toLowerCase() ?? []);
  assert.equal(new Set(all).size, slots - 1);
  assert(all.every(name => name.length <= 20 && name !== "you" && !name.endsWith("(you)")));
  assert.deepEqual(names, [
    "Ana",
    "Ana 2",
    "Ana 2 2",
    "Ana 3",
    "player 1 2",
    "Player 6",
    long,
    "Maximilian the Gre 2",
    "ana 4",
    null,
    "YOU 2",
    "you 3",
    "Coral (you) 2",
    "Fifteen big (You) 2",
    "Fifteen big (you) 3",
    "maximilian the gre 3",
    "Yousef",
    "PLAYER 18",
    "MAXIMILIAN THE GRE 4",
  ]);
});

test("without a name every wire message keeps its exact bytes", bounded, async t => {
  const url = await serve(t, createRoomHost(counter, {}));
  async function record(request: object) {
    const socket = new WebSocket(url);
    await once(socket, "open");
    const messages: string[] = [];
    const arrived = new EventEmitter();
    socket.on("message", data => {
      messages.push(String(data));
      arrived.emit("message");
    });
    socket.send(JSON.stringify(request));
    async function next(match: (text: string) => boolean) {
      let found = messages.find(match);
      while (!found) {
        await once(arrived, "message", { signal: t.signal });
        found = messages.find(match);
      }
      return found;
    }
    const seat = await next(() => true);
    socket.send('{"type":"ready"}');
    return { next, seat, offer: JSON.parse(seat) };
  }
  // A name of only invisible characters counts as no name.
  const a = await record({ type: "create", name: "\u200b" });
  const { roomId, token, invite } = a.offer;
  assert.equal(
    a.seat,
    `{"type":"seat","roomId":"${roomId}","slot":0,"token":"${token}","reconnectMs":60000,"invite":"${invite}"}`,
  );
  const frame = (slot: number, phase: string, connected: string, tick: number, epoch: number, left = "") =>
    `{"type":"snapshot","roomId":"${roomId}","phase":"${phase}","connected":[${connected}],"tick":${tick},` +
    `${left}"epoch":${epoch},"slot":${slot},"state":[0,0],"ack":0}`;
  const waiting = await a.next(text => text.includes('"waiting"'));
  const left = `"expiresInMs":${JSON.parse(waiting).expiresInMs},`;
  assert.equal(waiting, frame(0, "waiting", "true,false", 0, 1, left));
  const b = await record({ type: "join", invite });
  for (const [slot, player] of [a, b].entries())
    for (const tick of [0, 1])
      assert.equal(
        await player.next(text => text.includes(`"playing"`) && text.includes(`"tick":${tick},`)),
        frame(slot, "playing", "true,true", tick, 2),
      );
});

test("only roster frames carry names, and a new player never gets the old name", bounded, async t => {
  const { url, advance, drop, create, join, connect, resume } = await waitingHost(t, {}, table);
  const { a, invite } = await create();
  assert(!("names" in a.frame));
  const enter = async (name?: string) => {
    const guest = connect({ type: "join", invite, ...(name ? { name } : {}) });
    await guest.until(() => true);
    return guest;
  };
  const sees = (slot: number, name: string | null | undefined, connected: boolean) =>
    a.until(f => f.connected[slot] === connected && f.names?.[slot] === name);

  // The name waits for the confirmation of its player.
  const pending = new WebSocket(url);
  await once(pending, "open");
  pending.send(JSON.stringify({ type: "join", invite, name: "Eve" }));
  await once(pending, "message");
  const b = await enter("Bo");
  assert.equal(b.frame.slot, 2);
  assert.deepEqual((await sees(2, "Bo", true)).names, [null, null, "Bo", null]);
  const left = once(pending, "close");
  pending.close();
  await left;

  // A player who gives up the seat takes the name along. An unnamed player follows.
  release(b);
  await b.closed;
  assert(!("names" in (await a.until(f => !f.connected[2]))));
  let c = await enter();
  assert.equal(c.frame.slot, 1);
  assert(!("names" in c.frame));

  // An absent player keeps the name for the reserved seat, and a resume keeps it too.
  const d = await enter("Di");
  assert.equal(d.frame.slot, 2);
  await sees(2, "Di", true);
  await drop(d);
  await sees(2, "Di", false);
  const back = await resume(d);
  assert.equal(back.frame.names?.[2], "Di");
  await drop(back);
  await sees(2, "Di", false);
  // After the deadline the seat is free. The next player has another name or none.
  advance(60_000);
  await a.until(f => !f.connected[2] && f.names === undefined);
  const e = await enter("Di");
  assert.equal(e.frame.names?.[2], "Di");
  release(e);
  await e.closed;
  const f = await join(invite);
  assert.equal(f.frame.slot, 2);
  assert(!("names" in f.frame));
  // Free seat 1 and give it to a named player. The last one starts the match.
  release(c);
  await c.closed;
  c = await enter("Cy");
  assert.equal(c.frame.slot, 1);
  const last = connect({ type: "join", invite, name: "Cy" });
  assert.deepEqual((await arrival(last)).names, [null, "Cy", null, "Cy 2"]);
  const players = [a, c, f, last];
  for (const player of players) {
    const frame = await player.until(f => f.phase === "playing" && f.tick > 0);
    assert(!("names" in frame), "A step repeats no names.");
  }
});

for (const partial of [false, true])
  test(`a ${partial ? "partial" : "full"} open roster drops the name with the player`, bounded, async t => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const game = { ...counter, view: () => ({ entities: [] }) };
    const host = createRoomHost(game, {}, { reconnectMs: 1000, partial, roster: state => [...state] });
    const url = await serve(t, host);
    const rosters: { epoch: number; connected: boolean[]; names?: unknown }[] = [];
    const a = peer(url, { type: "create", name: "Ana" });
    a.socket.on("message", data => {
      const frame = JSON.parse(String(data));
      if (frame.type !== "seat" && frame.epoch !== rosters.at(-1)?.epoch) rosters.push(frame);
      else assert(!("names" in frame));
    });
    await a.until(f => f.tick > 0);
    const { invite } = a.seat;
    assert(invite);
    let freed: Promise<unknown> | undefined;
    for (const name of ["Bo", undefined, "Cy"]) {
      const guest = peer(url, { type: "join", invite, ...(name ? { name } : {}) });
      await guest.until(f => f.connected[1] === true);
      await a.until(f => f.connected[1] === true);
      guest.socket.terminate();
      const { epoch } = await a.until(f => !f.connected[1]);
      freed = arrival(a, f => f.epoch > epoch);
      now += 1000;
    }
    // Without a replacement, the timer frees the seat and tells the players.
    t.mock.timers.tick(1000);
    await freed;
    const seen = rosters.map(({ connected, names }) => [connected[1], names]);
    assert.deepEqual(seen, [
      [false, ["Ana", null]],
      [true, ["Ana", "Bo"]],
      [false, ["Ana", "Bo"]],
      // The free seat has no name before the next player arrives. An unnamed player changes nothing here.
      [false, ["Ana", null]],
      [true, ["Ana", null]],
      [false, ["Ana", null]],
      [true, ["Ana", "Cy"]],
      [false, ["Ana", "Cy"]],
      [false, ["Ana", null]],
    ]);
    const tick = a.frame.tick;
    await a.until(f => f.tick > tick + 2);
    assert.equal(rosters.length, 9);
  });

test("a name never reaches the rules, events, captures, records, saves or logs", bounded, async t => {
  const seen: unknown[] = [];
  const note =
    (kind: string) =>
    (...values: unknown[]) => {
      seen.push([kind, JSON.stringify(values)]);
    };
  for (const method of ["log", "info", "warn", "error"] as const)
    t.mock.method(console, method, note(method));
  const game: Game<number[], number> = {
    ...counter,
    step(state, inputs) {
      note("step")(state, inputs);
      return counter.step(state, inputs);
    },
  };
  const database = directory();
  const saved = directory();
  const hosts: RoomOptions<number[], number, number>[] = [
    {
      recovery: {
        path: database,
        gameId: "counter",
        acceptsState: (value): value is number[] => Array.isArray(value),
      },
    },
    {
      saves: {
        store: createLocalSaveStore(saved),
        gameId: "counter",
        progress: (state, slot) => state[slot] ?? 0,
        accepts: (value): value is number => Number.isSafeInteger(value),
        restore: (state, slot, saved) => state.with(slot, saved),
      },
    },
  ];
  for (const options of hosts) {
    const host = createRoomHost(
      game,
      {},
      {
        ...options,
        onEvent: note("event"),
        capture(initial, roomId, start) {
          note("capture")(initial, roomId, start);
          return { record: note("record"), finish: note("finish") };
        },
      },
    );
    const url = await serve(t, host);
    const a = peer<number[]>(url, { type: "create", name: "Zebedee" });
    await a.until(f => f.names?.[0] === "Zebedee");
    const { invite } = a.seat;
    assert(invite);
    const b = peer<number[]>(url, { type: "join", invite, name: "Zebedee" });
    for (const player of [a, b]) await player.until(f => f.phase === "playing");
    a.send(1);
    b.send(2);
    await b.until(f => f.state[0] === 1 && f.state[1] === 2);
    note("list")(host.rooms.list());
    b.socket.terminate();
    await a.until(f => f.phase === "paused");
    await host.rooms.stop();
  }
  const files = [database, saved].flatMap(path =>
    readdirSync(dirname(path), { recursive: true, withFileTypes: true }).filter(file => file.isFile()),
  );
  assert(files.length >= 3);
  for (const file of files) {
    assert(!file.name.includes("Zebedee"));
    assert(!readFileSync(join(file.parentPath, file.name)).includes("Zebedee"), file.name);
  }
  for (const kind of ["step", "event", "capture", "record", "finish", "list"])
    assert(JSON.stringify(seen).includes(`["${kind}"`), kind);
  assert(!JSON.stringify(seen).includes("Zebedee"));
});
