import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createRoomHost } from "../src/server/host.ts";
import { storage } from "../src/server/profiles.ts";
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
import { bounded, directory, poll } from "./save-fixtures.ts";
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
  await new Promise(resolve => setTimeout(resolve, 400));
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
