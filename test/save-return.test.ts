import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { createRoomHost } from "../src/server/host.ts";
import { createLocalSaveStore, createProfileKey } from "../src/server/saves.ts";
import { peer } from "./room-peer.ts";
import { bounded, delay, directory, poll } from "./save-fixtures.ts";
import { type Tally, tally, tallySaves } from "./save-game.ts";
import { pair, score, serve } from "./save-peers.ts";
import { observed } from "./save-store.ts";

/** A long heartbeat, so only a check from a returning player can end a silent connection. */
const heartbeatMs = 60_000;

/** The guest answers no ping, like a client whose network failed without a close. */
async function silentGuest(url: string) {
  const host = peer<Tally>(url, { type: "create" });
  await host.until(frame => frame.phase === "waiting");
  const { invite } = host.seat;
  assert(invite);
  const silent = peer<Tally>(url, { type: "join", invite }, { autoPong: false });
  await silent.until(frame => frame.phase === "playing");
  let pings = 0;
  silent.socket.on("ping", () => pings++);
  const { profile, token } = silent.seat;
  assert(profile);
  return { host, silent, profile, token, pings: () => pings };
}

for (const maxRooms of [1, 2])
  test(`a saved profile replaces a silent connection with maxRooms ${maxRooms}`, bounded, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const saves = tallySaves(createLocalSaveStore(directory()));
    const host = createRoomHost(tally, {}, { heartbeatMs, maxRooms, saves });
    const url = await serve(t, host);
    const { host: other, silent, profile, token, pings } = await silentGuest(url);
    await score(silent, 2);
    const create = () => peer<Tally>(url, { type: "create", profile });
    // Repeated attempts share one check and never extend it. The last one is 1 ms before its end.
    for (const ms of [0, 400, 1599]) {
      t.mock.timers.tick(ms);
      assert.equal(await create().closed, maxRooms === 1 ? 4010 : 4009);
    }
    assert.equal(pings(), 1);
    assert.equal(other.frame.phase, "playing");
    t.mock.timers.tick(1);
    assert.equal(await silent.closed, 1006);
    await other.until(frame => frame.phase === "paused");
    // Two returning tabs race. One gets the seat and the other gets none.
    const tabs = [create(), create()];
    const first = await Promise.race(tabs.map((tab, index) => tab.closed.then(() => index)));
    const lost = tabs[first];
    const back = tabs[1 - first];
    assert(lost && back);
    const code = await lost.closed;
    assert([4009, 4010].includes(code), `The second tab closed with ${code}.`);
    await back.until(frame => frame.phase === "waiting");
    assert.equal(await other.closed, 4004);
    assert.deepEqual(back.frame.state.points, [2, 0]);
    assert.throws(() => lost.seat);
    assert.equal(host.rooms.list().length, 1);
    // The old seat token no longer opens a second seat.
    assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
  });

for (const maxRooms of [1, 2])
  test(`a saved profile never ends a live connection with maxRooms ${maxRooms}`, bounded, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const saves = tallySaves(createLocalSaveStore(directory()));
    const host = createRoomHost(tally, {}, { heartbeatMs, maxRooms, saves });
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const { profile } = a.seat;
    assert(profile);
    const { epoch } = a.frame;
    let pings = 0;
    a.socket.on("ping", () => pings++);
    let attempts = 0;
    // Attempts continue for longer than one check lasts.
    const refused = maxRooms === 1 ? 4010 : 4009;
    const create = () => peer(url, { type: "create", profile }).closed;
    for (let ms = 0; ms < 3000; ms += 90) {
      assert.deepEqual(await Promise.all([create(), create()]), [refused, refused]);
      attempts += 2;
      t.mock.timers.tick(90);
      await a.flush();
    }
    assert(pings > 5 && pings <= attempts, `${pings} pings for ${attempts} attempts.`);
    await score(a, 1);
    await b.until(frame => frame.state.points[0] === 1);
    assert.equal(a.frame.epoch, epoch);
    assert.equal(a.socket.readyState, WebSocket.OPEN);
    assert.equal(host.rooms.list().length, 1);
  });

test("only the owner's profile key checks a connection", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = { read: async () => undefined, async write() {} };
  const host = createRoomHost(tally, {}, { heartbeatMs, maxRooms: 1, saves: tallySaves(store) });
  const url = await serve(t, host);
  const { host: other, silent } = await silentGuest(url);
  const pings = t.mock.method(WebSocket.prototype, "ping");
  for (const profile of [undefined, createProfileKey()])
    assert.equal(await peer(url, { type: "create", ...(profile ? { profile } : {}) }).closed, 4010);
  t.mock.timers.tick(2300);
  assert.equal(pings.mock.callCount(), 0);
  await other.flush();
  assert.equal(host.sockets.clients.size, 2);
  assert.equal(silent.socket.readyState, WebSocket.OPEN);
});

test("a saved profile replaces a half-closed connection at once", bounded, async t => {
  const host = createRoomHost(
    tally,
    {},
    { heartbeatMs, saves: tallySaves(createLocalSaveStore(directory())) },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile } = b.seat;
  assert(profile);
  await score(b, 2);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const [old] = host.sockets.clients;
  // A paused socket sends its close frame but never reads the reply or the end of the connection.
  b.socket.pause();
  b.socket.close();
  await poll(() => old?.readyState === WebSocket.CLOSING);
  const back = peer<Tally>(url, { type: "create", profile });
  await back.until(frame => frame.phase === "waiting");
  assert.deepEqual(back.frame.state.points, [2, 0]);
  assert.equal(host.rooms.list().length, 1);
  // The late close of the old connection must not release the new seat's claim.
  b.socket.terminate();
  await poll(() => old?.readyState === WebSocket.CLOSED);
  assert.equal(await peer(url, { type: "create", profile }).closed, 4009);
  assert.equal(host.rooms.list().length, 1);
});

test("a returning player waits for the silent seat's pending save", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const disk = observed(createLocalSaveStore(directory()));
  const host = createRoomHost(tally, {}, { heartbeatMs, saves: tallySaves(disk.store) });
  const url = await serve(t, host);
  const { silent, profile } = await silentGuest(url);
  let finish = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  t.after(() => finish());
  disk.beforeWrite = () => gate;
  await score(silent, 3);
  assert.equal(await peer(url, { type: "create", profile }).closed, 4009);
  t.mock.timers.tick(2000);
  assert.equal(await silent.closed, 1006);
  const back = peer<Tally>(url, { type: "create", profile });
  await delay(100);
  assert.throws(() => back.seat);
  finish();
  await back.until(frame => frame.phase === "waiting");
  assert.deepEqual(back.frame.state.points, [3, 0]);
  assert.equal(host.rooms.list().length, 1);
});
