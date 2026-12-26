import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import type { Admission } from "../src/room.ts";
import { WebSocket } from "ws";
import { createRoomHost } from "../src/server/host.ts";
import { createLocalSaveStore, createProfileKey, type SaveStore } from "../src/server/saves.ts";
import { type Points, type Tally, tally, tallySaves } from "./save-game.ts";
import { peer } from "./room-peer.ts";
import { bounded, directory, poll } from "./save-fixtures.ts";
import { serve, pair, score } from "./save-peers.ts";
import { observed } from "./save-store.ts";

test("a new seat waits for the previous seat's last write before it reads the save", bounded, async t => {
  const path = directory();
  const local = createLocalSaveStore(path);
  let open: () => void = () => {};
  let gate: Promise<void> | undefined;
  const written: Points[] = [];
  let reads = 0;
  const store: SaveStore = {
    close: () => local.close(),
    read: (game, key) => {
      reads++;
      return local.read(game, key);
    },
    async write(game, key, text) {
      await gate;
      await local.write(game, key, text);
      written.push(JSON.parse(text).progress);
    },
  };
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  gate = new Promise(resolve => {
    open = resolve;
  });
  await score(a, 3);
  // A live seat refuses the same profile before any flush or read.
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4009);
  assert.equal(reads, 0);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  // The same player creates a room while the last writes wait.
  const next = peer<Tally>(url, { type: "create", profile: key });
  await new Promise(resolve => setTimeout(resolve, 100));
  // One load per profile at a time.
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4009);
  open();
  await next.until(frame => frame.phase === "waiting");
  assert.deepEqual(written.at(-1), { points: 3 });
  assert.deepEqual(next.frame.state.points, [3, 0]);
});

for (const maxRooms of [1, 2])
  test("a profile can replace its absent seat with maxRooms " + maxRooms, bounded, async t => {
    const path = directory();
    const disk = observed(createLocalSaveStore(path));
    const host = createRoomHost(tally, {}, { maxRooms, saves: tallySaves(disk.store) });
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const key = a.seat.profile;
    assert(key);
    // An unknown invite is refused before the host reads the profile.
    assert.equal(await peer(url, { type: "join", invite: "AAAAAAAAAAAA", profile: key }).closed, 4001);
    const own = peer(url, { type: "create", profile: key });
    assert.equal(await own.closed, maxRooms === 1 ? 4010 : 4009);
    await score(a, 2);
    a.socket.terminate();
    await b.until(frame => frame.phase === "paused");
    // The player closed the tab. A new create with the saved key replaces the absent seat.
    const again = peer<Tally>(url, { type: "create", profile: key });
    assert.equal(await b.closed, 4004);
    await again.until(frame => frame.phase === "waiting");
    assert.deepEqual(again.frame.state.points, [2, 0]);
    assert.equal(host.rooms.list().length, 1);
  });

test("an absent seat's key cannot join its own room and keeps that room", bounded, async t => {
  const reads: string[] = [];
  const local = createLocalSaveStore(directory());
  const store: SaveStore = {
    read: (game, key) => {
      reads.push(key);
      return local.read(game, key);
    },
    write: (game, key, text) => local.write(game, key, text),
    close: () => local.close(),
  };
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const url = await serve(t, host);
  const key = createProfileKey();
  const a = peer<Tally>(url, { type: "create", profile: key });
  await a.until(frame => frame.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  a.socket.terminate();
  await poll(() => host.rooms.list()[0]?.connected[0] === false);
  // That player must resume the seat. The host neither reads the save nor ends the room.
  assert.equal(await peer(url, { type: "join", invite, profile: key }).closed, 4009);
  assert.equal(reads.length, 1);
  assert.equal(host.rooms.list().length, 1);
  const b = peer<Tally>(url, { type: "join", invite });
  await b.until(frame => frame.phase === "waiting");
});

test("a failed load keeps the absent seat's match, and a later load ends it", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const local = createLocalSaveStore(directory());
  const host = createRoomHost(tally, {}, { saves: tallySaves(local) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  await score(a, 2);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const broken = t.mock.method(local, "read", async () => {
    throw new Error("Disk offline");
  });
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4013);
  // The other player keeps the match.
  assert.equal(b.socket.readyState, WebSocket.OPEN);
  assert.equal(host.rooms.list().length, 1);
  broken.mock.restore();
  const again = peer<Tally>(url, { type: "create", profile: key });
  assert.equal(await b.closed, 4004);
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [2, 0]);
});

test("the same key creates a room and then cannot join it", bounded, async t => {
  const host = createRoomHost(
    tally,
    {},
    { saves: tallySaves(observed(createLocalSaveStore(directory())).store) },
  );
  const url = await serve(t, host);
  const key = createProfileKey();
  const a = peer<Tally>(url, { type: "create", profile: key });
  await a.until(frame => frame.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  assert.equal(await peer(url, { type: "join", invite, profile: key }).closed, 4009);
  // The invite still admits another player.
  const b = peer<Tally>(url, { type: "join", invite });
  await b.until(frame => frame.phase === "playing");
});

/** A raw admission that never confirms its seat. */
async function unconfirmed(url: string, request: Admission) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  socket.send(JSON.stringify(request));
  const [data] = await once(socket, "message");
  return { socket, seat: JSON.parse(data.toString()) as { roomId: string } };
}

test("an admission that closes before ready releases the profile", bounded, async t => {
  const host = createRoomHost(
    tally,
    {},
    { saves: tallySaves(observed(createLocalSaveStore(directory())).store) },
  );
  const url = await serve(t, host);
  const key = createProfileKey();
  const { socket } = await unconfirmed(url, { type: "create", profile: key });
  socket.close();
  await once(socket, "close");
  const again = peer<Tally>(url, { type: "create", profile: key });
  await again.until(frame => frame.phase === "waiting");
});

test("a late close from an ended room keeps a newer seat's claim and writes", bounded, async t => {
  const disk = observed(createLocalSaveStore(directory()));
  const host = createRoomHost(tally, {}, { saves: tallySaves(disk.store) });
  const url = await serve(t, host);
  const key = createProfileKey();
  const old = await unconfirmed(url, { type: "create", profile: key });
  // Hold the old socket's close handshake until the new seat exists.
  const transport = (old.socket as unknown as { _socket: { pause(): void; resume(): void } })._socket;
  t.after(() => old.socket.terminate());
  transport.pause();
  assert(host.rooms.close(old.seat.roomId));
  const { a } = await pair(url, key);
  transport.resume();
  await once(old.socket, "close");
  await new Promise(resolve => setTimeout(resolve, 50));
  // The newer seat still owns the profile and keeps saving.
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4009);
  await score(a, 2);
  await disk.until(writes => writes.some(w => w.points === 2));
});

test("verification rooms and refused requests never read or write saves", bounded, async t => {
  let calls = 0;
  const broken: SaveStore = {
    async read() {
      calls++;
      throw new Error("Storage must stay untouched");
    },
    async write() {
      calls++;
      throw new Error("Storage must stay untouched");
    },
  };
  const host = createRoomHost(
    tally,
    {},
    {
      maxRooms: 2,
      saves: tallySaves(broken),
      verifyScore: (before, after, slot) => (after.points[slot] ?? 0) > (before.points[slot] ?? 0),
    },
  );
  const url = await serve(t, host);
  const check = host.rooms.verify();
  assert(check.ok);
  const a = peer<Tally>(url, { type: "join", invite: check.invite, profile: createProfileKey() });
  const b = peer<Tally>(url, { type: "join", invite: check.invite, profile: createProfileKey() });
  await Promise.all([a, b].map(p => p.until(frame => frame.phase === "playing")));
  assert.equal(a.seat.profile, undefined);
  await score(a, 2);
  assert(check.progress().players[0]?.scored);
  // An unknown or full invite fails before storage.
  const key = createProfileKey();
  assert.equal(await peer(url, { type: "join", invite: "AAAAAAAAAAAA", profile: key }).closed, 4001);
  assert.equal(await peer(url, { type: "join", invite: check.invite, profile: key }).closed, 4001);
  // A paused host and a full host refuse a create before storage.
  host.rooms.setDraining(true);
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4011);
  host.rooms.setDraining(false);
  const filler = peer<Tally>(url, { type: "create" });
  await filler.until(frame => frame.phase === "waiting");
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4010);
  assert.equal(calls, 0);
  check.close();
});

test("games without a save adapter keep in-memory rooms and ignore profile keys", bounded, async t => {
  const host = createRoomHost(tally, {});
  const url = await serve(t, host);
  const key = createProfileKey();
  const { a, b } = await pair(url, key, createProfileKey());
  assert.equal(a.seat.profile, undefined);
  assert.equal(b.seat.profile, undefined);
  assert.deepEqual(Object.keys(a.seat).sort(), ["invite", "reconnectMs", "roomId", "slot", "token", "type"]);
  assert.deepEqual(a.frame.state.points, [0, 0]);
  await score(a, 1);
  // A second room with the same key is allowed. No profile exists without saves.
  const other = await pair(url, key);
  assert.deepEqual(other.a.frame.state.points, [0, 0]);
  for (const request of [
    { type: "create", profile: "short" },
    { type: "create", profile: null },
    { type: "join", invite: "AAAAAAAAAAAA", profile: key, extra: 1 },
    { type: "resume", token: a.seat.token, profile: key },
  ]) {
    assert.equal(await peer(url, request as Admission).closed, 4008);
  }
});

test("a seat that resumes during a profile read keeps its match", bounded, async t => {
  const { started, finish, read } = heldRead();
  const store: SaveStore = { read, async write() {} };
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile, token, roomId } = a.seat;
  assert(profile);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const replacement = peer(url, { type: "create", profile });
  await started;
  const resumed = peer<Tally>(url, { type: "resume", token });
  await resumed.until(frame => frame.phase === "playing");
  finish();
  assert.equal(await replacement.closed, 4009);
  assert.equal(resumed.seat.roomId, roomId);
  await score(resumed, 1);
  await b.until(frame => frame.state.points[0] === 1);
});

test("a profile read that finds a resumed seat checks its connection", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { started, finish, read } = heldRead();
  const store: SaveStore = { read, async write() {} };
  const host = createRoomHost(tally, {}, { heartbeatMs: 60_000, saves: tallySaves(store) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile, token } = a.seat;
  assert(profile);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const replacement = peer(url, { type: "create", profile });
  await started;
  // The resumed connection answers no ping, like one that failed without a close.
  const resumed = peer<Tally>(url, { type: "resume", token }, { autoPong: false });
  await resumed.until(frame => frame.phase === "playing");
  finish();
  assert.equal(await replacement.closed, 4009);
  t.mock.timers.tick(2000);
  assert.equal(await resumed.closed, 1006);
});

test("a host opens and closes one save store from a lazy option", async () => {
  let opened = 0;
  let closed = 0;
  const host = createRoomHost(
    tally,
    {},
    {
      get saves() {
        opened++;
        return tallySaves({
          async read() {
            return undefined;
          },
          async write() {},
          async close() {
            closed++;
          },
        });
      },
    },
  );
  await host.rooms.stop();
  host.sockets.close();
  assert.equal(opened, 1);
  assert.equal(closed, 1);
});

function heldRead() {
  let start!: () => void;
  const started = new Promise<void>(resolve => {
    start = resolve;
  });
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  return {
    started,
    finish,
    async read() {
      start();
      await pending;
      return undefined;
    },
  };
}

for (const scenario of ["full invite", "paused creation", "failed write"] as const) {
  test("profile transfer keeps the original seat after " + scenario, bounded, async t => {
    const read = heldRead();
    const errors = t.mock.method(console, "error", () => {});
    let writes = 0;
    const host = createRoomHost(
      tally,
      {},
      {
        saves: tallySaves({
          read: read.read,
          async write() {
            if (++writes === 1) throw new Error("Temporary failure");
          },
        }),
      },
    );
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const { profile, roomId } = a.seat;
    assert(profile);
    let token = a.seat.token;
    a.socket.terminate();
    await b.until(frame => frame.phase === "paused");
    const target = peer<Tally>(url, { type: "create" });
    await target.until(frame => frame.phase === "waiting");
    const invite = target.seat.invite;
    assert(invite);
    const replacement = peer(
      url,
      scenario === "full invite" ? { type: "join", invite, profile } : { type: "create", profile },
    );
    await read.started;
    if (scenario === "full invite") {
      const guest = peer<Tally>(url, { type: "join", invite });
      await guest.until(frame => frame.phase === "playing");
    } else if (scenario === "paused creation") host.rooms.setDraining(true);
    else {
      const resumed = peer<Tally>(url, { type: "resume", token });
      await resumed.until(frame => frame.phase === "playing");
      token = resumed.seat.token;
      await score(resumed, 1);
      await poll(() => errors.mock.callCount() > 0);
      resumed.socket.terminate();
      await b.until(frame => frame.phase === "paused" && frame.state.points[0] === 1);
    }
    read.finish();
    assert.equal(
      await replacement.closed,
      scenario === "full invite" ? 4001 : scenario === "paused creation" ? 4011 : 4013,
    );
    assert.deepEqual(
      host.rooms.list().map(room => room.roomId),
      [roomId, target.seat.roomId],
    );
    const again = peer<Tally>(url, { type: "resume", token });
    await again.until(frame => frame.phase === "playing");
    assert.equal(again.seat.roomId, roomId);
    if (scenario === "failed write") {
      assert.equal(again.frame.state.points[0], 1);
      assert.equal(writes, 1);
    }
  });
}

test("a profile transfer cannot create a room after its closed handler stops the host", bounded, async t => {
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves(createLocalSaveStore(directory())),
      onEvent(event) {
        if (event.type === "closed") void host.rooms.stop();
      },
    },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile } = a.seat;
  assert(profile);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const replacement = peer(url, { type: "create", profile });
  assert.equal(await replacement.closed, 1001);
  assert.deepEqual(host.rooms.list(), []);
});

test("a failed game initializer keeps the original profile seat resumable", bounded, async t => {
  let fail = false;
  const host = createRoomHost(
    {
      ...tally,
      initial() {
        if (fail) throw new Error("Game unavailable");
        return tally.initial();
      },
    },
    {},
    { maxRooms: 1, saves: tallySaves(createLocalSaveStore(directory())) },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile, token, roomId } = a.seat;
  assert(profile);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  fail = true;
  assert.equal(await peer(url, { type: "create", profile }).closed, 1011);
  const resumed = peer<Tally>(url, { type: "resume", token });
  await resumed.until(frame => frame.phase === "playing");
  assert.equal(resumed.seat.roomId, roomId);
});

test("a closed callback cannot take the replacement room's capacity", bounded, async t => {
  let verification: string | undefined;
  const host = createRoomHost(
    tally,
    {},
    {
      maxRooms: 1,
      saves: tallySaves(createLocalSaveStore(directory())),
      verifyScore: () => false,
      onEvent(event) {
        if (event.type !== "closed" || verification) return;
        const result = host.rooms.verify();
        verification = result.ok ? "opened" : result.code;
        host.rooms.setDraining(true);
      },
    },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile } = a.seat;
  assert(profile);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const replacement = peer<Tally>(url, { type: "create", profile });
  assert.equal(await b.closed, 4004);
  assert.equal(verification, "full");
  await replacement.until(frame => frame.phase === "waiting");
  assert.equal(host.rooms.list().length, 1);
});

test("a known invite past its deadline expires before a profile read", bounded, async t => {
  const read = t.mock.fn(async () => undefined);
  const host = createRoomHost(
    tally,
    {},
    {
      inviteMs: 30000,
      saves: tallySaves({ read, async write() {} }),
    },
  );
  const url = await serve(t, host);
  const creator = peer<Tally>(url, { type: "create" });
  await creator.until(frame => frame.phase === "waiting");
  const invite = creator.seat.invite;
  assert(invite);
  const late = performance.now() + 31000;
  t.mock.method(performance, "now", () => late);
  const guest = peer(url, { type: "join", invite, profile: createProfileKey() });
  assert.equal(await guest.closed, 4003);
  assert.equal(await creator.closed, 4003);
  assert.equal(read.mock.callCount(), 0);
});

test("a guest transfer reserves before the invite expires during old room cleanup", bounded, async t => {
  const host = createRoomHost(
    tally,
    {},
    { inviteMs: 30000, saves: tallySaves(createLocalSaveStore(directory())) },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile } = a.seat;
  assert(profile);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  const target = peer<Tally>(url, { type: "create" });
  await target.until(frame => frame.phase === "waiting");
  const invite = target.seat.invite;
  assert(invite);
  const now = performance.now.bind(performance);
  let offset = 0;
  t.mock.method(performance, "now", () => now() + offset);
  const close = WebSocket.prototype.close;
  t.mock.method(WebSocket.prototype, "close", function (this: WebSocket, code?: number, reason?: string) {
    if (code === 4004) offset = 31000;
    close.call(this, code, reason);
  });
  const guest = peer(url, { type: "join", invite, profile });
  assert.equal(await b.closed, 4004);
  // The seat offer commits before cleanup. Confirmation still obeys the original deadline.
  assert.equal(await guest.closed, 4003);
  assert.equal(guest.seat.roomId, target.seat.roomId);
});
