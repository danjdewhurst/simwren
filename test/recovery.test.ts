import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { Game } from "../src/game.ts";
import { openRecovery, fingerprint } from "../src/server/recovery.ts";
import { encodeSave, maxSaveBytes } from "../src/server/saves.ts";
import { randomUUID } from "node:crypto";
import type { RoomOptions } from "../src/server/rooms.ts";
import { WebSocket } from "ws";
import { createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";
import { closePeers, peer } from "./room-peer.ts";
import { game, recovery } from "./recovery-host.ts";
import { bounded, directory, poll } from "./save-fixtures.ts";

async function serve(
  t: TestContext,
  path: string,
  options: RoomOptions<number, number> = {},
  rules: Game<number, number> = game,
) {
  const host = createRoomHost(rules, {}, { recovery: recovery(path), verifyScore: () => false, ...options });
  const listener = await listenHost(host, 0, "127.0.0.1");
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= listener.close());
  t.after(() => Promise.all([stop(), closePeers()]));
  return { rooms: host.rooms, url: "ws://127.0.0.1:" + listener.port + "/play", stop };
}

async function pair(url: string) {
  const a = peer<number>(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  assert(a.seat.invite);
  const b = peer<number>(url, { type: "join", invite: a.seat.invite });
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
  a.send(1);
  await b.until(f => f.state === 1);
  return { a, b };
}

test("a killed host restores the published state and rotates both seat keys", bounded, async t => {
  const path = directory();
  const { url, kill } = await separateHost(t, path);
  const { a, b } = await pair(url);
  const before = b.frame;
  await kill();
  const bytes = readFileSync(path);
  for (const p of [a, b]) assert(!bytes.includes(p.seat.token));
  const host = await serve(t, path);
  assert.throws(() => createRoomHost(game, {}, { recovery: recovery(path) }), /locked/);
  assert.equal(host.rooms.list()[0]?.phase, "paused");
  const resume = (token: string) => peer<number>(host.url, { type: "resume", token });
  const first = resume(a.seat.token);
  const paused = await first.until(f => f.phase === "paused");
  assert.equal(paused.roomId, before.roomId);
  assert.equal(paused.slot, 0);
  assert.equal(paused.state, 1);
  assert(paused.tick >= before.tick && paused.epoch > before.epoch);
  assert.equal(await resume(a.seat.token).closed, 4003);
  const second = resume(b.seat.token);
  await first.until(f => f.phase === "playing");
  first.send(1);
  await second.until(f => f.state === 2);
  await host.stop();
  const next = await serve(t, path);
  assert.equal(await peer(next.url, { type: "resume", token: b.seat.token }).closed, 4003);
  const back = peer<number>(next.url, { type: "resume", token: second.seat.token });
  assert.equal((await back.until(f => f.phase === "paused")).state, 2);
  back.socket.send(JSON.stringify({ type: "leave" }));
  assert.equal(await back.closed, 4004);
  await next.stop();
  assert.deepEqual((await serve(t, path)).rooms.list(), []);
});

test("a returning player replaces a silent connection on a recovered host", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const path = directory();
  const host = await serve(t, path, { heartbeatMs: 60_000 });
  const { a, b } = await pair(host.url);
  await host.stop();
  const next = await serve(t, path, { heartbeatMs: 60_000 });
  const resume = (token: string, autoPong = true) =>
    peer<number>(next.url, { type: "resume", token }, { autoPong });
  const live = resume(a.seat.token);
  await live.until(f => f.phase === "paused");
  const silent = resume(b.seat.token, false);
  await live.until(f => f.phase === "playing");
  assert.equal(await resume(silent.seat.token).closed, 4009);
  t.mock.timers.tick(2000);
  await live.until(f => f.phase === "paused");
  const back = resume(silent.seat.token);
  await live.until(f => f.phase === "playing");
  live.send(1);
  await back.until(f => f.state === 2);
  assert.equal(back.frame.slot, 1);
});

test("recovery rejects incompatible records and counts downtime toward expiry", bounded, async t => {
  const path = directory();
  const host = await serve(t, path);
  await pair(host.url);
  await host.stop();
  assert.throws(
    () => createRoomHost(game, {}, { recovery: { ...recovery(path), gameId: "different" } }),
    /another game or rules revision, counter-v1\. Start the previous build .* delete row [a-f0-9-]{36} from simwren_rooms/,
  );
  assert.throws(() => createRoomHost({ ...game, slots: 3 }, {}, { recovery: recovery(path) }), /slot count/);
  assert.throws(
    () =>
      createRoomHost(game, {}, { recovery: { ...recovery(path), acceptsState: (_): _ is number => false } }),
    /rejected/,
  );
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 61000);
  const next = await serve(t, path);
  assert.deepEqual(next.rooms.list(), []);
  await next.stop();
  clock.mock.restore();
  assert.deepEqual((await serve(t, path)).rooms.list(), []);
});

for (const change of ["gameId", "acceptsState", "slots"])
  test(`an expired match from old rules does not block a new ${change}`, bounded, async t => {
    const path = directory();
    const host = await serve(t, path);
    await pair(host.url);
    await host.stop();
    const now = Date.now();
    const clock = t.mock.method(Date, "now", () => now + 61000);
    const next = createRoomHost(
      { ...game, slots: change === "slots" ? 3 : 2 },
      {},
      {
        recovery: {
          ...recovery(path),
          ...(change === "gameId" ? { gameId: "counter-v2" } : {}),
          ...(change === "acceptsState" ? { acceptsState: (_): _ is number => false } : {}),
        },
      },
    );
    assert.deepEqual(next.rooms.list(), []);
    await next.rooms.stop();
    clock.mock.restore();
    const db = new DatabaseSync(path);
    assert.deepEqual(db.prepare("SELECT id FROM simwren_rooms").all(), []);
    db.close();
  });

test("a damaged expired record still prevents startup", bounded, async t => {
  const path = directory();
  const host = await serve(t, path);
  await pair(host.url);
  await host.stop();
  const db = new DatabaseSync(path);
  db.exec(`UPDATE simwren_rooms SET data = replace(data, '"expires":', '"expires":0,"old":')`);
  db.close();
  assert.throws(() => createRoomHost(game, {}, { recovery: recovery(path) }), /checksum/);
});

test("a restored seat keeps only the rest of its reconnect time", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = Math.ceil(performance.now());
  let wall = Date.now();
  t.mock.method(performance, "now", () => now);
  t.mock.method(Date, "now", () => wall);
  const path = directory();
  const host = await serve(t, path);
  await pair(host.url);
  await host.stop();
  wall += 59_000;
  const next = await serve(t, path);
  assert.equal(next.rooms.list()[0]?.phase, "paused");
  for (const [ms, count] of [
    [999, 1],
    [1, 0],
  ] as const) {
    now += ms;
    t.mock.timers.tick(ms);
    assert.equal(next.rooms.list().length, count);
  }
});

test("a game failure removes the record, so a restart cannot repeat it", bounded, async t => {
  const path = directory();
  const rules = {
    ...game,
    step(value: number, frame: readonly (number | null)[]) {
      if (value === 1 && frame[0]) throw new Error("rule bug");
      return game.step(value, frame);
    },
  };
  const host = await serve(t, path, {}, rules);
  const { a } = await pair(host.url);
  const records = () => {
    const db = new DatabaseSync(path);
    try {
      return db.prepare("SELECT id FROM simwren_rooms").all().length;
    } finally {
      db.close();
    }
  };
  a.send(1);
  assert.equal(await a.closed, 1011);
  assert(!host.rooms.draining);
  await host.stop();
  assert.equal(records(), 0);
});

test("incomplete invitations and verification sessions stay ephemeral", bounded, async t => {
  const path = directory();
  const host = await serve(t, path);
  const a = peer(host.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const check = host.rooms.verify();
  assert(check.ok);
  const b = peer(host.url, { type: "join", invite: check.invite });
  await b.until(f => f.phase === "waiting");
  const c = peer(host.url, { type: "join", invite: check.invite });
  await c.until(f => f.phase === "playing");
  // Every seat has an owner, but the players have never been connected together.
  a.socket.terminate();
  assert(a.seat.invite);
  await poll(() => host.rooms.list()[0]?.connected[0] === false);
  const d = peer(host.url, { type: "join", invite: a.seat.invite });
  assert.deepEqual((await d.until(f => f.phase === "waiting")).connected, [false, true]);
  await host.stop();
  assert.deepEqual((await serve(t, path)).rooms.list(), []);
});

async function separateHost(t: TestContext, path: string) {
  const child = fork(new URL("./recovery-host.ts", import.meta.url), [path]);
  t.after(() => {
    child.kill("SIGKILL");
  });
  const [port] = await once(child, "message", { signal: t.signal });
  return {
    url: "ws://127.0.0.1:" + port + "/play",
    async kill() {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    },
  };
}

for (const original of [true, false])
  test(
    "a crash before confirmation preserves the " + (original ? "original" : "offered") + " key",
    bounded,
    async t => {
      const path = directory();
      const host = await separateHost(t, path);
      const { a, b } = await pair(host.url);
      a.socket.terminate();
      await b.until(f => f.phase === "paused");
      const pending = new WebSocket(host.url);
      await once(pending, "open");
      pending.send(JSON.stringify({ type: "resume", token: a.seat.token }));
      const [response] = await once(pending, "message");
      const offered = JSON.parse(response.toString()).token;
      assert.equal(typeof offered, "string");
      await host.kill();
      const next = await serve(t, path);
      const back = peer(next.url, { type: "resume", token: original ? a.seat.token : offered });
      await back.until(f => f.phase === "paused");
      assert.equal(await peer(next.url, { type: "resume", token: a.seat.token }).closed, 4003);
      assert.equal(await peer(next.url, { type: "resume", token: offered }).closed, 4003);
      assert(next.rooms.close(back.frame.roomId));
      await next.stop();
      assert.deepEqual((await serve(t, path)).rooms.list(), []);
    },
  );

test("a capture that closes a room cannot resurrect it after the step", bounded, async t => {
  const path = directory();
  const host = await serve(t, path, {
    capture: (_, id) => ({
      record(_inputs, state) {
        if (state === 2) host.rooms.close(id);
      },
      finish() {},
    }),
  });
  const { a } = await pair(host.url);
  a.send(1);
  assert.equal(await a.closed, 4004);
  await host.stop();
  assert.deepEqual((await serve(t, path)).rooms.list(), []);
});

test("the last join commits before a shutdown callback", bounded, async t => {
  const path = directory();
  const host = await serve(t, path, {
    onEvent(event) {
      if (event.type === "joined" && event.phase === "playing") void host.rooms.stop();
    },
  });
  const a = peer(host.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  assert(a.seat.invite);
  const b = peer(host.url, { type: "join", invite: a.seat.invite });
  assert.equal(await b.closed, 1001);
  await host.stop();
  const next = await serve(t, path);
  assert.equal(next.rooms.list()[0]?.roomId, a.frame.roomId);
});

test("a failed checkpoint keeps the previous tick and pauses new rooms", bounded, async t => {
  const path = directory();
  const host = await serve(t, path);
  const { a } = await pair(host.url);
  await host.stop();
  const db = new DatabaseSync(path);
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON simwren_rooms BEGIN SELECT RAISE(ABORT,'failed'); END");
  db.close();
  const next = await serve(t, path);
  const errors = t.mock.method(console, "error", () => {});
  const tick = next.rooms.list()[0]?.tick;
  assert.equal(await peer(next.url, { type: "resume", token: a.seat.token }).closed, 1012);
  assert.deepEqual(
    errors.mock.calls.map(call => String(call.arguments[0]).split(". ")[0]),
    [`Room storage failed to write tick ${tick} of room ${a.frame.roomId}: failed (ERR_SQLITE_ERROR)`],
  );
  assert(next.rooms.draining);
  // An operator cannot open the host again before a restart.
  next.rooms.setDraining(false);
  assert(next.rooms.draining);
  assert.equal(await peer(next.url, { type: "create" }).closed, 4011);
  assert.equal(await peer(next.url, { type: "resume", token: a.seat.token }).closed, 1012);
  assert.equal(await peer(next.url, { type: "resume", token: "invalid" }).closed, 4003);
  await next.stop();
  const repair = new DatabaseSync(path);
  repair.exec("DROP TRIGGER refuse");
  repair.close();
  const back = await serve(t, path);
  assert.equal(back.rooms.list()[0]?.roomId, a.frame.roomId);
});

test("a checkpoint reserves space for every provisional credential before publication", () => {
  const path = directory();
  const gameId = "counter-v1";
  const roomId = randomUUID();
  const store = openRecovery(
    { path, gameId, acceptsState: (value): value is string => typeof value === "string" },
    2,
    1,
  );
  try {
    const record = {
      roomId,
      state: "",
      tick: 1,
      epoch: 1,
      seats: [0, 1].map(slot => ({ token: fingerprint(String(slot)), expires: Date.now() + 60000 })),
    };
    const overhead = Buffer.byteLength(encodeSave(gameId, fingerprint(roomId), record, 2));
    record.state = "x".repeat(maxSaveBytes);
    // The host logs this text, so it must name the room and not a player save.
    assert.throws(() => store.write(record), {
      message: "Room record exceeds 1 MiB. Reduce the room state.",
    });
    record.state = "x".repeat(maxSaveBytes - overhead - 40);
    assert.throws(() => store.write(record), /seat rotation/);
    record.state = record.state.slice(200);
    store.write(record);
    store.write({
      ...record,
      epoch: 10,
      seats: record.seats.map(seat => ({ ...seat, replacement: fingerprint(seat.token) })),
    });
  } finally {
    store.close();
  }
});

test("recovered captures use a unique segment and the committed tick", bounded, async t => {
  const path = directory();
  const first = await serve(t, path);
  const { a } = await pair(first.url);
  await first.stop();
  const ids = new Set<string>();
  for (let i = 0; i < 2; i++) {
    let tick: number | undefined;
    const host = await serve(t, path, {
      capture(initial, id, start) {
        assert.equal(initial, 1);
        assert.equal(id, a.frame.roomId);
        assert(start.restored && start.recovery);
        tick = start.recovery.tick;
        ids.add(start.recovery.segmentId);
        return { record() {}, finish() {} };
      },
    });
    assert.equal(tick, host.rooms.list()[0]?.tick);
    await host.stop();
  }
  assert.equal(ids.size, 2);
});

test("capture and the close event stop at the last committed tick", bounded, async t => {
  const path = directory();
  let recorded = 0;
  let closedTick = -1;
  const host = await serve(t, path, {
    recovery: { ...recovery(path), acceptsState: (value): value is number => value === 0 || value === 1 },
    capture: () => ({
      record() {
        recorded++;
      },
      finish() {},
    }),
    onEvent(event) {
      if (event.type === "closed") closedTick = event.tick;
    },
  });
  const errors = t.mock.method(console, "error", () => {});
  const { a } = await pair(host.url);
  a.send(1);
  assert.equal(await a.closed, 1012);
  assert.equal(closedTick, recorded);
  // The refused step is the one after the last committed tick.
  assert.equal(errors.mock.callCount(), 1);
  assert.match(
    String(errors.mock.calls[0]?.arguments[0]),
    new RegExp(`write tick ${recorded + 1} of room ${a.frame.roomId}: Game rejected room checkpoint\\. `),
  );
  await host.stop();
  assert.equal((await serve(t, path)).rooms.list()[0]?.tick, recorded);
});
