import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createRoomHost } from "../src/server/host.ts";
import { createProfiles, storage } from "../src/server/profiles.ts";
import {
  createLocalSaveStore,
  createProfileKey,
  encodeSave,
  profileId,
  SaveError,
  type SaveStore,
} from "../src/server/saves.ts";
import { type Points, type Tally, tally, tallySaves } from "./save-game.ts";
import { peer } from "./room-peer.ts";
import { bounded, delay, directory, poll } from "./save-fixtures.ts";
import { serve, pair, score } from "./save-peers.ts";
import { observed } from "./save-store.ts";

test(
  "a failed write keeps the last valid save and the next change or the seat end retries",
  bounded,
  async t => {
    const path = directory();
    const local = createLocalSaveStore(path);
    const disk = observed(local);
    const errors: string[] = [];
    t.mock.method(console, "error", (message: string) => errors.push(message));
    const host = createRoomHost(tally, {}, { saves: tallySaves(disk.store) });
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const key = a.seat.profile;
    assert(key);
    const id = profileId(key);
    const file = join(path, "tally", id + ".json");
    await score(a, 1);
    await disk.until(writes => writes.some(w => w.points === 1));
    const valid = readFileSync(file, "utf8");

    disk.fail(true);
    await score(a, 3);
    // Play continues while storage fails. The file keeps the last complete save.
    await score(b, 1);
    const logged = () => errors.filter(message => message.includes("previous save remains"));
    await poll(() => logged().length > 0);
    assert.equal(readFileSync(file, "utf8"), valid);
    // Repeated failures within a minute log once.
    assert.equal(logged().length, 1);
    assert(logged()[0]?.includes(id.slice(0, 12)));
    assert(logged()[0]?.includes("Disk full"));
    assert(!logged()[0]?.includes(id));

    // The next change writes the latest progress during play.
    disk.fail(false);
    await score(a, 4);
    await disk.until(writes => writes.some(w => w.points === 4));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).progress, { points: 4 });

    // Hold the five-point write across another game step before the disk rejects it.
    const previous = readFileSync(file, "utf8");
    const start = disk.attempts.length;
    const attempts = () =>
      disk.attempts
        .slice(start)
        .filter(w => w.id === id)
        .map(w => [w.points, w.status]);
    disk.fail(true);
    disk.beforeWrite = async attempt => {
      if (attempt.id !== id || attempt.points !== 5) return;
      const frame = await a.until(f => f.state.points[f.slot] === 5);
      await a.until(f => f.state.steps > frame.state.steps);
    };
    await score(a, 5);
    await disk.until(() => attempts()[0]?.[1] === "disk full");
    assert.equal(readFileSync(file, "utf8"), previous);
    let roomsAtRetry: number | undefined;
    disk.beforeWrite = async attempt => {
      if (attempt.id === id && attempt.points === 5) roomsAtRetry = host.rooms.list().length;
    };
    disk.fail(false);
    assert.deepEqual(attempts(), [[5, "disk full"]]);
    a.socket.send(JSON.stringify({ type: "leave" }));
    const [code] = await once(b.socket, "close", { signal: AbortSignal.timeout(4000) });
    assert.equal(code, 4004);
    await disk.until(writes => writes.some(w => w.points === 5));
    assert.equal(roomsAtRetry, 0);
    assert.deepEqual(attempts(), [
      [5, "disk full"],
      [5, "saved"],
    ]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).progress, { points: 5 });

    // A storage outage refuses new admissions with its own close code instead of a stale profile.
    t.mock.method(local, "read", async () => {
      throw new Error("Disk offline");
    });
    const rejected = peer(url, { type: "create", profile: key });
    assert.equal((await once(rejected.socket, "close", { signal: AbortSignal.timeout(4000) }))[0], 4013);
    assert(
      errors.some(
        message => message.includes("Could not read player saves") && message.includes("Disk offline"),
      ),
    );
  },
);

test("a seat that ends during a failing write still gets one final try", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const local = createLocalSaveStore(directory());
  const attempts: number[] = [];
  let fail: () => void = () => {};
  const failed = new Promise<void>(resolve => {
    fail = resolve;
  });
  const store: SaveStore = {
    read: (game, key) => local.read(game, key),
    async write(game, key, text) {
      if (attempts.push(JSON.parse(text).progress.points) === 1) {
        await failed;
        throw new Error("Disk busy");
      }
      await local.write(game, key, text);
    },
    close: () => local.close(),
  };
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  await score(a, 1);
  // Newer progress waits behind the first write when the seat ends.
  await score(a, 2);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  assert.deepEqual(attempts, [1]);
  fail();
  await poll(() => attempts.length === 2);
  const again = peer<Tally>(url, { type: "create", profile: key });
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [2, 0]);
  assert.deepEqual(attempts, [1, 2]);
});

test("a final write that fails after its time limit drops the unsaved progress", bounded, async t => {
  storage.ms = 200;
  t.after(() => {
    storage.ms = 5000;
  });
  t.mock.method(console, "error", () => {});
  const local = createLocalSaveStore(directory());
  let attempts = 0;
  let fail: () => void = () => {};
  const failed = new Promise<void>(resolve => {
    fail = resolve;
  });
  const store: SaveStore = {
    read: (game, key) => local.read(game, key),
    async write(game, key, text) {
      // The first write hangs past every wait and then fails.
      if (attempts++ === 0) {
        await failed;
        throw new Error("Disk full");
      }
      await local.write(game, key, text);
    },
    close: () => local.close(),
  };
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  await score(a, 2);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  // Let the final wait time out while the write still runs, then fail that write.
  await new Promise(resolve => setTimeout(resolve, 250));
  fail();
  await new Promise(resolve => setTimeout(resolve, 50));
  // The host dropped the text, so the next load neither writes it nor restores it.
  const again = peer<Tally>(url, { type: "create", profile: key });
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [0, 0]);
  assert.equal(attempts, 1);
});

test("storage waits stop at the limit, even when a write never finishes", bounded, async t => {
  storage.ms = 200;
  t.after(() => {
    storage.ms = 5000;
  });
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  let writes = 0;
  const local = createLocalSaveStore(directory());
  const stuck: SaveStore = {
    close: () => local.close(),
    read: (game, key) => local.read(game, key),
    write() {
      writes++;
      return new Promise(() => {});
    },
  };
  const host = createRoomHost(tally, {}, { saves: tallySaves(stuck) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  await score(a, 3);
  // Writes for one profile never overlap, so only the first write started.
  assert.equal(writes, 1);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  const started = performance.now();
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4013);
  assert(performance.now() - started < 2000);
  // The hung load still holds the profile, so the next attempt fails at once.
  assert.equal(await peer(url, { type: "create", profile: key }).closed, 4013);
  assert(errors.some(message => message.includes("took more than 200 ms")));
  // A read that never finishes also stops at the limit.
  t.mock.method(local, "read", () => new Promise(() => {}));
  assert.equal(await peer(url, { type: "create", profile: createProfileKey() }).closed, 4013);
  // stop() resolves after the final writes time out.
  const stopping = performance.now();
  await host.rooms.stop();
  assert(performance.now() - stopping < 2000);
  assert.equal(writes, 1);
});

test("a store SaveError on read admits without progress and never writes", bounded, async t => {
  const written: string[] = [];
  const store: SaveStore = {
    async read() {
      throw new SaveError("size", "Save exceeds 1 MiB.");
    },
    async write(_game, key) {
      written.push(key);
    },
  };
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const url = await serve(t, host);
  const key = createProfileKey();
  const { a, b } = await pair(url, key);
  assert.deepEqual(a.frame.state.points, [0, 0]);
  await score(a, 2);
  await score(b, 1);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  await new Promise(resolve => setTimeout(resolve, 50));
  assert(!written.includes(profileId(key)));
  // The guest's new profile still saves.
  assert(written.length > 0);
  assert(errors.some(message => message.includes("(size)")));
});

test("faulty progress or restore functions stop saves for that profile, not the match", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const faults: [string, (points: number) => unknown][] = [
    ["non-JSON", () => ({ points: Number.NaN })],
    ["over 1 MiB", points => ({ points, blob: "x".repeat(1024 * 1024) })],
    [
      "throwing",
      () => {
        throw new Error("Progress failed");
      },
    ],
  ];
  for (const [name, fault] of faults) {
    const disk = observed(createLocalSaveStore(directory()));
    const base = tallySaves(disk.store);
    const host = createRoomHost(
      tally,
      {},
      {
        saves: {
          ...base,
          progress: (state, slot) =>
            (slot === 0 && (state.points[0] ?? 0) >= 2
              ? fault(state.points[0] ?? 0)
              : base.progress(state, slot)) as Points,
        },
      },
    );
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    await score(a, 1);
    await disk.until(writes => writes.some(w => w.points === 1));
    await score(a, 4);
    await score(b, 1);
    await disk.until(writes => writes.some(w => w.points === 1 && writes.length >= 2));
    assert(!disk.writes.some(w => w.points >= 2), name);
    assert.equal(host.rooms.list()[0]?.phase, "playing", name);
  }
  assert(errors.filter(message => message.includes("Stopped saving profile")).length >= 3);

  // A restore that throws admits the player without progress and keeps the save.
  const path = directory();
  const local = createLocalSaveStore(path);
  const key = createProfileKey();
  const text = encodeSave("tally", profileId(key), { points: 5 });
  await local.write("tally", profileId(key), text);
  const disk = observed(local);
  const host = createRoomHost(
    tally,
    {},
    {
      saves: {
        ...tallySaves(disk.store),
        restore: () => {
          throw new Error("Restore failed");
        },
      },
    },
  );
  const url = await serve(t, host);
  const { a } = await pair(url, key);
  assert.deepEqual(a.frame.state.points, [0, 0]);
  await score(a, 2);
  assert.equal(readFileSync(join(path, "tally", profileId(key) + ".json"), "utf8"), text);
  assert(errors.some(message => message.includes("Restore failed")));
  assert.equal(host.rooms.list()[0]?.phase, "playing");
  await host.rooms.stop();
  assert(!disk.attempts.some(attempt => attempt.id === profileId(key)));
});

test("stop from a closed event waits for that room's write and shares nested shutdown", bounded, async t => {
  const stops: Promise<void>[] = [];
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves({
        async read() {
          return undefined;
        },
        async write() {
          events.push("started");
          await gate;
          events.push("saved");
        },
        async close() {
          events.push("closed");
        },
      }),
      onEvent(event) {
        if (event.type === "closed") stops.push(host.rooms.stop());
      },
    },
  );
  const url = await serve(t, host);
  const { a } = await pair(url);
  // Stopping from the first room closes the second and calls stop again on the same stack.
  await pair(url);
  try {
    await score(a, 1);
    assert.deepEqual(events, ["started"]);
    assert(host.rooms.close(a.seat.roomId));
    const stopped = host.rooms.stop();
    void stopped.then(() => events.push("stopped"));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(events, ["started"]);
    assert.equal(stops.length, 2);
    for (const completion of stops) assert.equal(completion, stopped);
  } finally {
    release();
  }
  await host.rooms.stop();
  assert.deepEqual(events, ["started", "saved", "closed", "stopped"]);
});

test(
  "each host bounds profile loads until storage settles, even after disconnect and timeout",
  bounded,
  async t => {
    const pending: Array<{ id: string; finish(): void; fail(): void }> = [];
    let closes = 0;
    const store: SaveStore = {
      read: (_, id) =>
        new Promise((resolve, reject) => {
          pending.push({ id, finish: () => resolve(undefined), fail: () => reject(new Error("Offline")) });
        }),
      async write() {},
      async close() {
        closes++;
      },
    };
    const original = storage.ms;
    t.after(() => {
      storage.ms = original;
      for (const read of pending) read.finish();
    });
    t.mock.method(console, "error", () => {});
    const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const { token } = a.seat;
    a.socket.terminate();
    await b.until(frame => frame.phase === "paused");
    const first = createProfileKey();
    const load = (profile = createProfileKey()) => peer<Tally>(url, { type: "create", profile });
    const abandoned = load(first);
    await poll(() => pending.length === 1);
    abandoned.socket.terminate();
    await abandoned.closed;
    storage.ms = 100;
    const keys = Array.from({ length: 15 }, () => createProfileKey());
    const timeouts = keys.map(key => load(key).closed);
    for (const code of await Promise.all(timeouts)) assert.equal(code, 4013);
    assert.equal(pending.length, 16);
    assert.equal(await load(first).closed, 4009);
    assert.equal(await load().closed, 4013);
    assert.equal(pending.length, 16);
    storage.ms = original;
    const resumed = peer<Tally>(url, { type: "resume", token });
    await resumed.until(frame => frame.phase === "playing");
    const other = createRoomHost(tally, {}, { saves: tallySaves(createLocalSaveStore(directory())) });
    const independent = peer(await serve(t, other), { type: "create", profile: first });
    await independent.until(frame => frame.phase === "waiting");

    // Late success and failure each free one slot. Neither admits the expired request.
    const retry = (index: number) => {
      const key = keys.find(key => profileId(key) === pending[index]?.id);
      assert(key);
      return load(key);
    };
    pending[1]?.finish();
    const next = retry(1);
    await poll(() => pending.length === 17);
    pending[2]?.fail();
    const last = retry(2);
    await poll(() => pending.length === 18);
    pending[16]?.finish();
    await next.until(frame => frame.phase === "waiting");
    assert.equal(host.rooms.list().length, 2);
    await host.rooms.stop();
    assert.equal(await last.closed, 1001);
    assert.equal(closes, 1);
    for (const read of pending) read.finish();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(host.rooms.list(), []);
    assert.equal(closes, 1);
  },
);

for (const result of ["success", "SaveError"])
  test("a late profile read cannot retry against a closed store: " + result, bounded, async t => {
    t.mock.method(console, "error", () => {});
    let writes = 0;
    let finish!: () => void;
    const gate = new Promise<void>(resolve => {
      finish = resolve;
    });
    const events: string[] = [];
    const host = createRoomHost(
      tally,
      {},
      {
        saves: tallySaves({
          async read() {
            events.push("read");
            await gate;
            if (result === "SaveError") throw new SaveError("size", "Save too large");
            return undefined;
          },
          async write() {
            events.push("write");
            if (++writes > 1) throw new Error("Offline");
          },
          async close() {
            events.push("close");
          },
        }),
      },
    );
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const { profile, token } = a.seat;
    assert(profile);
    a.socket.terminate();
    await b.until(frame => frame.phase === "paused");
    const replacement = peer(url, { type: "create", profile });
    try {
      await poll(() => events.includes("read"));
      // A write during the read normally triggers a second read of the new generation.
      const resumed = peer<Tally>(url, { type: "resume", token });
      await resumed.until(frame => frame.phase === "playing");
      await score(resumed, 1);
      // Leave unsaved progress after both the next change and the final retry fail.
      await score(resumed, 2);
      await poll(() => writes === 2);
      await host.rooms.stop();
      assert.equal(await replacement.closed, 1001);
    } finally {
      finish();
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(events, ["read", "write", "write", "write", "close"]);
  });

/** Keep saves in memory. Tests replace write() to fail or to wait. */
function memory(saves = new Map<string, string>()) {
  return {
    saves,
    store: {
      read: async (_, key) => saves.get(key),
      async write(_, key, text) {
        saves.set(key, text);
      },
    } satisfies SaveStore,
  };
}
const points = (text: string | undefined) => text && JSON.parse(text).progress.points;

test("an accepts function that throws admits the player and keeps the save", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const key = createProfileKey();
  const text = encodeSave("tally", profileId(key), { points: 5 });
  const { store, saves } = memory(new Map([[profileId(key), text]]));
  const accepts = (value: unknown): value is Points => {
    const { items } = value as { items: unknown[] };
    return items.length >= 0;
  };
  const host = createRoomHost(tally, {}, { saves: { ...tallySaves(store), accepts } });
  const { a } = await pair(await serve(t, host), key);
  assert.deepEqual(a.frame.state.points, [0, 0]);
  await score(a, 2);
  await host.rooms.stop();
  assert.equal(saves.get(profileId(key)), text);
  assert.match(errors[0] ?? "", /Could not restore saved profile .*accepts\(\) failed.*TypeError/);
  assert(!errors.some(message => message.includes("Check the save storage")));
});

test("the host skips a value that accepts refuses and saves the next good one", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const written: number[] = [];
  const { store, saves } = memory();
  const base = tallySaves({
    ...store,
    async write(game, key, text) {
      written.push(points(text));
      await store.write(game, key, text);
    },
  });
  // Points 2 and 3 are temporary values, like the score on a win screen.
  const accepts = (value: unknown): value is Points =>
    base.accepts(value) && value.points !== 2 && value.points !== 3;
  const host = createRoomHost(tally, {}, { saves: { ...base, accepts } });
  const url = await serve(t, host);
  const { a } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  await score(a, 3);
  assert.deepEqual(written, [1]);
  assert.equal(points(saves.get(profileId(key))), 1);
  // One line for the seat, however many steps keep the value.
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /Skipped a save for profile .*Make accepts\(\) take every value/);
  await score(a, 4);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await a.closed;
  assert.deepEqual(written, [1, 4]);
  const again = peer<Tally>(url, { type: "create", profile: key });
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [4, 0]);
});

test("the host keeps the last save if accepts refuses the value that a load would read", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const { store, saves } = memory();
  const base = tallySaves(store);
  const host = createRoomHost(
    tally,
    {},
    {
      saves: {
        ...base,
        // JSON does not keep the missing prototype.
        progress: (state, slot) => Object.assign(Object.create(null), base.progress(state, slot)) as Points,
        accepts: (value): value is Points =>
          base.accepts(value) && (value.points <= 1 || Object.getPrototypeOf(value) === null),
      },
    },
  );
  const url = await serve(t, host);
  const { a } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  await score(a, 3);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await a.closed;
  assert.equal(points(saves.get(profileId(key))), 1);
  const again = peer<Tally>(url, { type: "create", profile: key });
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [1, 0]);
});

test("a step checks changed progress once and does not validate or hash the save again", async t => {
  const { store, saves } = memory();
  let checks = 0;
  const base = tallySaves(store);
  const profiles = createProfiles({
    ...base,
    accepts: (value): value is Points => {
      checks++;
      return base.accepts(value);
    },
  });
  for (const version of [1, 2] as const) {
    const profile = { ...profiles.issue(), version };
    profiles.claimSeat({ profile, roomId: "room", live: () => true, check() {}, end() {} });
    checks = 0;
    const parse = t.mock.method(JSON, "parse");
    const stringify = t.mock.method(JSON, "stringify");
    const state = (value: number) => ({ points: [value, 0], steps: value });
    for (let step = 0; step < 100; step++) profiles.save([{ profile }], state(step), state(step + 1));
    const parses = parse.mock.callCount();
    const texts = stringify.mock.callCount();
    parse.mock.restore();
    stringify.mock.restore();
    assert.equal(parses, 100);
    // The first step also encodes the state before it. Version 2 encodes the progress once more for its checksum.
    assert.equal(texts, 101 * version);
    assert.equal(checks, 100);
    profiles.release(profile);
    await poll(() => points(saves.get(profile.id)) === 100);
  }
  await profiles.stop();
});

test("a store that refuses a save for good gets no more writes from that seat", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  let writes = 0;
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves({
        ...memory().store,
        async write() {
          writes++;
          throw new SaveError("limit", "The save directory is full.");
        },
      }),
    },
  );
  const { a } = await pair(await serve(t, host));
  await score(a, 6);
  await host.rooms.stop();
  assert.equal(writes, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /Stopped saving profile .*\(limit\)/);
});

test("a rejected write from any store clears the cached value", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const written: number[] = [];
  const { store, saves } = memory();
  const base = tallySaves({
    ...store,
    async write(game, key, text) {
      // The second write commits, but its reply is lost.
      await store.write(game, key, text);
      if (written.push(points(text)) === 2) throw new Error("Connection reset");
    },
  });
  const host = createRoomHost(
    tally,
    {},
    { saves: { ...base, progress: (state, slot) => ({ points: (state.points[slot] ?? 0) % 2 }) } },
  );
  const { a } = await pair(await serve(t, host));
  await score(a, 3);
  await host.rooms.stop();
  assert.deepEqual(written, [1, 0, 1]);
  assert.deepEqual([...saves.values()].map(points), [1]);
});

test("a load reads again when the store refused a write after an unconfirmed one", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const { store, saves } = memory();
  const attempts: number[] = [];
  let reads = 0;
  let finish: () => void = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  t.after(() => finish());
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves({
        async read(_, key) {
          const text = saves.get(key);
          if (++reads === 1) await gate;
          return text;
        },
        async write(game, key, text) {
          attempts.push(points(text));
          if (points(text) === 3) throw new SaveError("limit", "The save directory is full.");
          await store.write(game, key, text);
          // This write commits, but its reply is lost.
          if (points(text) === 2) throw new Error("Connection reset");
        },
      }),
    },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const { profile, token } = a.seat;
  assert(profile);
  await score(a, 1);
  a.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  // This load holds the one-point save while the owner returns and scores.
  const again = peer<Tally>(url, { type: "create", profile });
  await poll(() => reads === 1);
  const resumed = peer<Tally>(url, { type: "resume", token });
  await resumed.until(frame => frame.phase === "playing");
  await score(resumed, 3);
  assert.deepEqual(attempts, [1, 2, 3]);
  await b.until(frame => frame.phase === "playing" && frame.state.points[0] === 3);
  resumed.socket.terminate();
  await b.until(frame => frame.phase === "paused");
  finish();
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [2, 0]);
  assert.equal(reads, 2);
});

test("progress that changes during a failing write gets its own try", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const attempts: number[] = [];
  let fail: () => void = () => {};
  const failed = new Promise<void>(resolve => {
    fail = resolve;
  });
  const { store, saves } = memory();
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves({
        ...store,
        async write(game, key, text) {
          if (attempts.push(points(text)) === 1) {
            await failed;
            throw new Error("Disk busy");
          }
          await store.write(game, key, text);
        },
      }),
    },
  );
  const { a } = await pair(await serve(t, host));
  await score(a, 3);
  fail();
  // The match stays open and progress never changes again.
  await poll(() => attempts.length === 2);
  assert.deepEqual(attempts, [1, 3]);
  assert.deepEqual([...saves.values()].map(points), [3]);
  assert.equal(host.rooms.list()[0]?.phase, "playing");
});

/** Six matches with unsaved progress for both seats, on a store that completes one write at a time. */
async function busyHost(t: TestContext, writeMs: number) {
  const { ms, finalMs } = storage;
  t.after(() => Object.assign(storage, { ms, finalMs }));
  const { store, saves } = memory();
  let queue = Promise.resolve();
  let open = true;
  let running = false;
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves({
        ...store,
        write(game, key, text) {
          queue = queue.then(async () => {
            if (running) await delay(writeMs);
            if (!open) return;
            await store.write(game, key, text);
          });
          return queue.then(() => {
            if (!open) throw new Error("The save store closed before the write finished.");
          });
        },
        async close() {
          open = false;
        },
      }),
    },
  );
  const url = await serve(t, host);
  const pairs = [];
  for (let i = 0; i < 6; i++) pairs.push(await pair(url));
  running = true;
  await Promise.all(pairs.flatMap(({ a, b }) => [score(a, 1), score(b, 1)]));
  return { host, saves };
}

test("shutdown waits for every final write while the store still completes them", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const { host, saves } = await busyHost(t, 60);
  // Twelve writes need much longer than one storage wait.
  storage.ms = 300;
  await host.rooms.stop();
  assert.equal(saves.size, 12);
});

test("shutdown stops at its overall limit and counts the lost progress", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const { host, saves } = await busyHost(t, 100);
  storage.ms = 400;
  storage.finalMs = 700;
  const started = performance.now();
  await host.rooms.stop();
  const elapsed = performance.now() - started;
  assert(elapsed >= 650, `The shutdown took ${elapsed} ms.`);
  assert(saves.size > 0 && saves.size < 12);
  // One line names a profile. The summary counts every seat.
  assert.equal(errors.length, 2);
  assert.match(errors[1] ?? "", new RegExp(`lost their latest progress: ${12 - saves.size}\\.`));
});

test("shutdown does not count a final write that finishes while the store closes", bounded, async t => {
  const { ms, finalMs } = storage;
  t.after(() => Object.assign(storage, { ms, finalMs }));
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const { store, saves } = memory();
  let finish: () => void = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  t.after(() => finish());
  const writes: Promise<void>[] = [];
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves({
        ...store,
        write(game, key, text) {
          const write = gate.then(() => store.write(game, key, text));
          writes.push(write);
          return write;
        },
        async close() {
          finish();
          await Promise.all(writes);
        },
      }),
    },
  );
  const { a, b } = await pair(await serve(t, host));
  await score(a, 1);
  await score(b, 1);
  Object.assign(storage, { ms: 100, finalMs: 200 });
  await host.rooms.stop();
  assert.equal(saves.size, 2);
  // Both final waits ended first. The second one has no line of its own.
  assert.equal(errors.length, 2);
  assert.match(errors[1] ?? "", /lost their latest progress: 0\. Write failures without a log line: 1\./);
});

test("shutdown reports lost progress after an earlier failure in the same minute", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const disk = observed(memory().store);
  const host = createRoomHost(tally, {}, { saves: tallySaves(disk.store) });
  const { a, b } = await pair(await serve(t, host));
  disk.fail(true);
  await score(a, 1);
  await poll(() => errors.length === 1);
  disk.fail(false);
  await score(a, 2);
  await disk.until(writes => writes.length === 1);
  disk.fail(true);
  await score(a, 3);
  await score(b, 1);
  await host.rooms.stop();
  assert.equal(errors.length, 2);
  // Both changes during play and both final writes failed without a line.
  assert.match(errors[1] ?? "", /lost their latest progress: 2\. Write failures without a log line: 4\./);
});
