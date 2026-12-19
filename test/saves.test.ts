import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import fs, { type FileHandle, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import test, { after, type TestContext } from "node:test";
import type { Admission } from "../src/room.ts";
import { WebSocket } from "ws";
import { defineProject } from "../src/project.ts";
import { createRoomHost } from "../src/server/host.ts";
import { upgradeSave } from "../src/server/index.ts";
import { storage } from "../src/server/rooms.ts";
import {
  createLocalSaveStore,
  createProfileKey,
  decodeSave,
  encodeSave,
  profileId,
  SaveError,
  type SaveStore,
} from "../src/server/saves.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder, type Trace } from "../src/testing/trace.ts";
import { type Points, type Tally, tally, tallySaves } from "./save-game.ts";
import { peer } from "./room-peer.ts";

const bounded = { timeout: 15_000 };
const accepts = tallySaves(createLocalSaveStore("unused")).accepts;

// Remove directories after every host has stopped and finished its writes.
const temporary: string[] = [];
after(() => {
  for (const path of temporary) rmSync(path, { recursive: true, force: true });
});

function directory(_t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "simwren-saves-"));
  temporary.push(path);
  return join(path, "saves");
}

async function serve(t: TestContext, host: ReturnType<typeof createRoomHost>) {
  const { server, sockets, rooms } = host;
  t.after(async () => {
    const stopped = Promise.all([once(server, "close"), once(sockets, "close")]);
    const saved = rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await stopped;
    await saved;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  return "ws://127.0.0.1:" + address.port + "/play";
}

/** Admit two players to one room. Each request may carry a profile key. */
async function pair(url: string, first?: string, second?: string) {
  const a = peer<Tally>(url, { type: "create", ...(first ? { profile: first } : {}) });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<Tally>(url, { type: "join", invite, ...(second ? { profile: second } : {}) });
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
  return { a, b };
}

/** Score one point per tick until the slot reaches the target. */
async function score(player: ReturnType<typeof peer<Tally>>, target: number) {
  const slot = player.frame.slot;
  while ((player.frame.state.points[slot] ?? 0) < target) {
    const before = player.frame.state.points[slot] ?? 0;
    player.send(1);
    await player.until(f => (f.state.points[slot] ?? 0) > before);
  }
}

/** Observe each attempt separately from completed writes. */
function observed(store: SaveStore) {
  type Attempt = {
    id: string;
    points: number;
    status: "pending" | "disk full" | "saved" | "error";
    error?: unknown;
  };
  const attempts: Attempt[] = [];
  const writes: Points[] = [];
  const changes = new EventTarget();
  let failing = false;
  const disk = {
    attempts,
    writes,
    beforeWrite: undefined as ((attempt: Readonly<Attempt>) => Promise<void>) | undefined,
    fail(value: boolean) {
      failing = value;
    },
    async until(check: (writes: Points[]) => boolean) {
      const signal = AbortSignal.timeout(4000);
      for (;;) {
        const unexpected = attempts.find(attempt => attempt.status === "error");
        if (unexpected) throw unexpected.error;
        if (check(writes)) return;
        await once(changes, "change", { signal });
      }
    },
    store: {
      read: (game, key) => store.read(game, key),
      async write(game, key, text) {
        const progress: Points = JSON.parse(text).progress;
        const attempt: Attempt = { id: key, points: progress.points, status: "pending" };
        attempts.push(attempt);
        try {
          if (disk.beforeWrite) await disk.beforeWrite(attempt);
          if (failing) {
            attempt.status = "disk full";
            throw new Error("Disk full");
          }
          await store.write(game, key, text);
          attempt.status = "saved";
          writes.push(progress);
        } catch (error) {
          if (attempt.status !== "disk full") {
            attempt.status = "error";
            attempt.error = error;
          }
          throw error;
        } finally {
          changes.dispatchEvent(new Event("change"));
        }
      },
    } satisfies SaveStore,
  };
  return disk;
}

function saveFiles(path: string) {
  return readdirSync(path).filter(name => name.endsWith(".json"));
}

test("the save format records the game, owner and progress and rejects other data", () => {
  const key = createProfileKey();
  const id = profileId(key);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(profileId(key), id);
  assert.notEqual(profileId(createProfileKey()), id);
  assert.throws(() => profileId("short"), RangeError);
  const text = encodeSave("tally", id, { points: 3 });
  assert(!text.includes(key));
  assert.deepEqual(JSON.parse(text), {
    format: "simwren-save",
    version: 1,
    gameId: "tally",
    profile: id,
    progress: { points: 3 },
  });
  assert.deepEqual(decodeSave(text, "tally", id, accepts), { points: 3 });

  const rejects = (value: string, code: SaveError["code"], owner = id, game = "tally") =>
    assert.throws(
      () => decodeSave(value, game, owner, accepts),
      (error: unknown) => {
        assert(error instanceof SaveError);
        assert.equal(error.code, code);
        return true;
      },
    );
  const edit = (change: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(text), ...change });
  rejects(text.slice(0, -10), "corrupt");
  rejects("", "corrupt");
  rejects("[]", "corrupt");
  rejects("null", "corrupt");
  rejects(edit({ format: "other" }), "corrupt");
  rejects(edit({ version: 2 }), "corrupt");
  rejects(edit({ version: 3 }), "unsupported");
  rejects(edit({ version: "1" }), "unsupported");
  rejects(edit({ extra: true }), "corrupt");
  rejects(text, "unsupported", id, "other-game");
  rejects(text, "owner", profileId(createProfileKey()));
  rejects(edit({ progress: { points: -1 } }), "progress");
  rejects(edit({ progress: { points: 1, extra: 1 } }), "progress");
  rejects(" ".repeat(1024 * 1024 + 1), "size");
  assert.throws(() => encodeSave("tally", id, { points: Number.NaN }));
  assert.throws(() => encodeSave("tally", id, { blob: "x".repeat(1024 * 1024) }), { code: "size" });
  assert.throws(() => encodeSave("tally", "../escape", { points: 1 }), RangeError);
});

const fixtureId = profileId("A".repeat(43));
const v1 = readFileSync(new URL("./fixtures/save-v1.json", import.meta.url), "utf8");
const v2 = readFileSync(new URL("./fixtures/save-v2.json", import.meta.url), "utf8");

test("an interrupted upgrade preserves v1 and a retry upgrades once", bounded, async t => {
  const path = directory(t);
  const store = createLocalSaveStore(path);
  t.after(() => store.close());
  const saves = tallySaves(store);
  await store.write("tally", fixtureId, v1);
  try {
    t.mock.method(fs, "rename", () => {
      throw new Error("Interrupted before replacement");
    });
    syncBuiltinESMExports();
    await assert.rejects(upgradeSave(saves, fixtureId, 2), /Interrupted/);
    assert.equal(await store.read("tally", fixtureId), v1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(await upgradeSave(saves, fixtureId, 2), "upgraded");
  assert.deepEqual(JSON.parse((await store.read("tally", fixtureId)) ?? ""), JSON.parse(v2));
  const write = t.mock.method(store, "write");
  assert.equal(await upgradeSave(saves, fixtureId, 2), "unchanged");
  // @ts-expect-error JavaScript callers can request a downgrade.
  await assert.rejects(upgradeSave(saves, fixtureId, 1), { code: "unsupported" });
  assert.equal(write.mock.callCount(), 0);
  await store.close();

  const host = await hostProcess(t, path);
  const { a, b } = await pair(host.url, "A".repeat(43));
  assert.deepEqual(a.frame.state.points, [3, 0]);
  await score(a, 4);
  await score(b, 1);
  await host.stop();
  const saved = readFileSync(join(path, "tally", fixtureId + ".json"), "utf8");
  assert.equal(JSON.parse(saved).version, 2);
  assert.deepEqual(decodeSave(saved, "tally", fixtureId, accepts), { points: 4 });
  assert(b.seat.profile);
  assert.equal(
    JSON.parse(readFileSync(join(path, "tally", profileId(b.seat.profile) + ".json"), "utf8")).version,
    1,
  );
});

test("upgrade rejects non-text saves before a custom store can overwrite them", async () => {
  const store: SaveStore = {
    // @ts-expect-error A JavaScript store can return bytes instead of decoded text.
    read: async () => Buffer.from(v1),
    write: async () => assert.fail("unexpected write"),
  };
  await assert.rejects(upgradeSave(tallySaves(store), fixtureId, 2), { code: "corrupt" });
});

test("upgrade refuses invalid sources and oversized results before any write", async () => {
  const old = JSON.parse(v1);
  const current = JSON.parse(v2);
  const large = JSON.stringify({ ...old, progress: "x".repeat(1024 * 1024 - 180) });
  assert(Buffer.byteLength(large) <= 1024 * 1024);
  for (const [source, code] of [
    [undefined, "corrupt"],
    ["{", "corrupt"],
    [JSON.stringify({ ...old, gameId: "other" }), "unsupported"],
    [JSON.stringify({ ...old, profile: "b".repeat(64) }), "owner"],
    [JSON.stringify({ ...old, version: 3 }), "unsupported"],
    [JSON.stringify({ ...old, progress: { points: -1 } }), "progress"],
    [JSON.stringify({ ...current, progress: { points: 5 } }), "corrupt"],
    [JSON.stringify({ ...current, extra: true }), "corrupt"],
    [large, "size"],
  ] as const) {
    const store: SaveStore = { read: async () => source, write: async () => assert.fail("unexpected write") };
    const options = {
      store,
      gameId: "tally",
      accepts: (value: unknown): value is unknown => accepts(value) || typeof value === "string",
    };
    await assert.rejects(upgradeSave(options, fixtureId, 2), { name: "SaveError", code });
  }
});

test("the local store writes private files atomically and keeps the last valid save", async t => {
  const path = directory(t);
  const store = createLocalSaveStore(path);
  t.after(() => store.close());
  const id = profileId(createProfileKey());
  const folder = join(path, "tally");
  assert.equal(await store.read("tally", id), undefined);
  const first = encodeSave("tally", id, { points: 1 });
  await store.write("tally", id, first);
  assert.equal(await store.read("tally", id), first);
  if (process.platform !== "win32") {
    assert.equal(statSync(path).mode & 0o777, 0o700);
    assert.equal(statSync(folder).mode & 0o777, 0o700);
    assert.equal(statSync(join(folder, id + ".json")).mode & 0o777, 0o600);
  }
  await assert.rejects(store.read("tally", "../" + id), RangeError);
  await assert.rejects(store.read("../tally", id), RangeError);
  await assert.rejects(store.write("tally", id.toUpperCase(), first), RangeError);
  await assert.rejects(store.write("tally", id, "x".repeat(1024 * 1024 + 1)), RangeError);

  // Each game has its own folder, so one directory can serve two games.
  await store.write("other-game", id, encodeSave("other-game", id, { points: 4 }));
  assert.equal(await store.read("tally", id), first);
  assert.match((await store.read("other-game", id)) ?? "", /other-game/);

  // A crash before rename leaves only a temporary file. Reads ignore it.
  writeFileSync(join(folder, `.${id}.interrupted.tmp`), '{"format":"simwren-save","vers');
  assert.equal(await store.read("tally", id), first);
  const second = encodeSave("tally", id, { points: 2 });
  await store.write("tally", id, second);
  assert.equal(await store.read("tally", id), second);
  assert.deepEqual(saveFiles(folder), [id + ".json"]);

  // A link cannot redirect a read to another file.
  const other = profileId(createProfileKey());
  symlinkSync(join(folder, id + ".json"), join(folder, other + ".json"));
  await assert.rejects(store.read("tally", other));

  // A failed rename keeps no temporary file. A directory in place of the save fails as root too.
  const blocked = profileId(createProfileKey());
  mkdirSync(join(folder, blocked + ".json"));
  await assert.rejects(store.write("tally", blocked, encodeSave("tally", blocked, { points: 1 })));
  await assert.rejects(store.read("tally", blocked), /not a regular file/);

  if (process.getuid?.() !== 0) {
    // A write that cannot complete leaves the previous save in place.
    chmodSync(folder, 0o500);
    try {
      await assert.rejects(store.write("tally", id, encodeSave("tally", id, { points: 9 })));
      assert.equal(await store.read("tally", id), second);
    } finally {
      chmodSync(folder, 0o700);
    }
  }
  assert.deepEqual(
    readdirSync(folder).filter(name => name.endsWith(".tmp")),
    [`.${id}.interrupted.tmp`],
  );

  // A save over 1 MiB or with invalid UTF-8 fails without a full read.
  const large = profileId(createProfileKey());
  writeFileSync(join(folder, large + ".json"), " ".repeat(1024 * 1024 + 1), { mode: 0o600 });
  await assert.rejects(store.read("tally", large), { name: "SaveError", code: "size" });
  const binary = profileId(createProfileKey());
  writeFileSync(join(folder, binary + ".json"), Buffer.from([0xff, 0xfe]), { mode: 0o600 });
  await assert.rejects(store.read("tally", binary), { name: "SaveError", code: "corrupt" });

  if (process.platform !== "win32") {
    // A FIFO in place of a save must fail at once, not wait for a writer.
    const fifo = profileId(createProfileKey());
    execFileSync("mkfifo", [join(folder, fifo + ".json")]);
    await assert.rejects(store.read("tally", fifo), /not a regular file/);
  }

  // A shared directory could expose saves to other users.
  const shared = directory(t);
  const owner = createLocalSaveStore(shared);
  await owner.read("tally", id);
  await owner.close();
  chmodSync(shared, 0o755);
  if (process.getuid) {
    await assert.rejects(createLocalSaveStore(shared).read("tally", id), /private save directory/);
  }
});

test("a lock keeps a second store out of a save directory until the first closes", async t => {
  const path = directory(t);
  const first = createLocalSaveStore(path);
  const second = createLocalSaveStore(path);
  const id = profileId(createProfileKey());
  await first.write("tally", id, encodeSave("tally", id, { points: 1 }));
  assert.equal(readFileSync(join(path, ".lock"), "utf8"), `${process.pid}\n`);
  await assert.rejects(second.read("tally", id), /Another host process/);
  await first.close();
  assert(!existsSync(join(path, ".lock")));
  await assert.rejects(first.read("tally", id), /closed/);
  assert.match((await second.read("tally", id)) ?? "", /points/);
  await second.close();

  // A lock from a process that has ended does not block a new host.
  const ended = spawn(process.execPath, ["-e", ""]);
  const [code] = await once(ended, "exit");
  assert.equal(code, 0);
  writeFileSync(join(path, ".lock"), `${ended.pid}\n`, { mode: 0o600 });
  const third = createLocalSaveStore(path);
  t.after(() => third.close());
  assert.match((await third.read("tally", id)) ?? "", /points/);
  assert.equal(readFileSync(join(path, ".lock"), "utf8"), `${process.pid}\n`);
});

test("a lock that cannot be read stays, and only one of two stores takes over an ended lock", async t => {
  const id = profileId(createProfileKey());
  if (process.getuid?.() !== 0 && process.platform !== "win32") {
    // A read failure means that a host may still use the lock.
    const path = directory(t);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, ".lock"), `${process.pid}\n`, { mode: 0o000 });
    await assert.rejects(createLocalSaveStore(path).read("tally", id), /Another host process/);
    assert(existsSync(join(path, ".lock")));
  }
  // A FIFO in place of the lock is in use too, and the check does not wait for a writer.
  if (process.platform !== "win32") {
    const path = directory(t);
    mkdirSync(path, { mode: 0o700 });
    execFileSync("mkfifo", [join(path, ".lock")]);
    await assert.rejects(createLocalSaveStore(path).read("tally", id), /Another host process/);
  }

  const ended = spawn(process.execPath, ["-e", ""]);
  await once(ended, "exit");
  for (let round = 0; round < 20; round++) {
    const path = directory(t);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, ".lock"), `${ended.pid}\n`, { mode: 0o600 });
    const stores = [createLocalSaveStore(path), createLocalSaveStore(path)];
    const results = await Promise.allSettled(stores.map(store => store.read("tally", id)));
    assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(readFileSync(join(path, ".lock"), "utf8"), `${process.pid}\n`);
    assert.deepEqual(readdirSync(path), [".lock"]);
    await Promise.all(stores.map(store => store.close()));
    assert(!existsSync(join(path, ".lock")));
  }
});

test("a contender retries when the previous owner closes between link and open", bounded, async t => {
  const path = directory(t);
  const id = profileId(createProfileKey());
  const owner = createLocalSaveStore(path);
  const next = createLocalSaveStore(path);
  const originalOpen = fs.open;
  try {
    await owner.read("tally", id);
    t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
      if (args[0] === join(path, ".lock")) await owner.close();
      return originalOpen(...args);
    });
    syncBuiltinESMExports();
    await next.read("tally", id);
    assert.equal(readFileSync(join(path, ".lock"), "utf8"), process.pid + "\n");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await Promise.all([owner.close(), next.close()]);
  }
});

test("uncertain owner checks and excessive guard depth preserve every lock", bounded, async t => {
  const path = directory(t);
  const id = profileId(createProfileKey());
  mkdirSync(path, { mode: 0o700 });
  const store = createLocalSaveStore(path);
  const files = Array.from({ length: 17 }, (_, i) => join(path, i ? ".lock." + i : ".lock"));
  for (const file of files) writeFileSync(file, "1234\n", { mode: 0o600 });
  let reason = "EACCES";
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error(reason), { code: reason });
  });
  try {
    await assert.rejects(store.read("tally", id), /Another host process/);
    reason = "ESRCH";
    await assert.rejects(store.read("tally", id), /Too many stale save guards/);
    assert.equal(readdirSync(path).length, files.length);
    for (const file of files) assert.equal(readFileSync(file, "utf8"), "1234\n");
  } finally {
    t.mock.restoreAll();
    await store.close();
  }
});

test("a late contender cannot move a live lock out of another store's way", bounded, async t => {
  const path = directory(t);
  const lock = join(path, ".lock");
  const id = profileId(createProfileKey());
  const ended = spawn(process.execPath, ["-e", ""]);
  await once(ended, "exit");
  mkdirSync(path, { mode: 0o700 });
  writeFileSync(lock, `${ended.pid}\n`, { mode: 0o600 });
  const late = createLocalSaveStore(path);
  const winner = createLocalSaveStore(path);
  const third = createLocalSaveStore(path);
  const originalOpen = fs.open;
  const originalRename = fs.rename;
  const originalLstat = fs.lstat;
  let winnerReady = false;
  let pinned = false;
  let inspected: FileHandle | undefined;
  let admitted = false;
  try {
    // Let another store finish takeover after the first reader has the dead PID.
    t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
      const handle = await originalOpen(...args);
      if (args[0] === lock && !inspected) {
        inspected = handle;
        const read = handle.read.bind(handle);
        t.mock.method(
          handle,
          "read",
          async (buffer: Buffer, offset: number, length: number, position: number) => {
            const result = await read(buffer, offset, length, position);
            await winner.read("tally", id);
            winnerReady = true;
            return result;
          },
        );
      }
      return handle;
    });
    // A closed descriptor would let the filesystem recycle the old inode.
    t.mock.method(fs, "lstat", async (...args: Parameters<typeof originalLstat>) => {
      if (args[0] === lock && winnerReady && inspected) pinned = inspected.fd >= 0;
      return originalLstat(...args);
    });
    // Probe the exact gap if the late reader moves the winner's lock aside.
    t.mock.method(fs, "rename", async (...args: Parameters<typeof originalRename>) => {
      await originalRename(...args);
      if (args[0] === lock) {
        await third.read("tally", id);
        admitted = true;
      }
    });
    syncBuiltinESMExports();
    await assert.rejects(late.read("tally", id), /Another host process/);
    assert.equal(admitted, false);
    assert(pinned);
    await late.close();
    await assert.rejects(third.read("tally", id), /Another host process/);
    await winner.close();
    await third.read("tally", id);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await Promise.all([late.close(), winner.close(), third.close()]);
  }
});

test("only one store recovers after a crash during lock takeover", bounded, async t => {
  const id = profileId(createProfileKey());
  const ended = spawn(process.execPath, ["-e", ""]);
  await once(ended, "exit");
  const path = directory(t);
  mkdirSync(path, { mode: 0o700 });
  const lock = join(path, ".lock");
  const guard = join(path, ".lock.1");
  writeFileSync(lock, `${ended.pid}\n`, { mode: 0o600 });
  const probe = createLocalSaveStore(path);
  for (const owner of [`${process.pid}\n`, "", "invalid", `${ended.pid}x`]) {
    writeFileSync(guard, owner, { mode: 0o600 });
    await assert.rejects(probe.read("tally", id), /Another host process/);
    assert.equal(readFileSync(guard, "utf8"), owner);
    assert.equal(readFileSync(lock, "utf8"), `${ended.pid}\n`);
  }
  await probe.close();

  for (let round = 0; round < 10; round++) {
    // Simulate successive crashes with both the lock and its guards abandoned.
    for (const file of [lock, guard, join(path, ".lock.2")]) {
      writeFileSync(file, `${ended.pid}\n`, { mode: 0o600 });
    }
    const stores = Array.from({ length: 8 }, () => createLocalSaveStore(path));
    try {
      const results = await Promise.allSettled(stores.map(store => store.read("tally", id)));
      assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
      for (const result of results) {
        if (result.status === "rejected") assert.match(result.reason.message, /Another host process/);
      }
      assert.deepEqual(readdirSync(path), [".lock"]);
      assert.equal(readFileSync(lock, "utf8"), `${process.pid}\n`);
    } finally {
      await Promise.all(stores.map(store => store.close()));
    }
    assert.deepEqual(readdirSync(path), []);
  }
});

/** Hold the next file sync, as a slow disk would. */
async function holdSync(t: TestContext) {
  const probe = await open(fileURLToPath(import.meta.url), "r");
  const prototype = Object.getPrototypeOf(probe) as FileHandle;
  await probe.close();
  const sync = prototype.sync;
  let release: () => void = () => {};
  let enter: () => void = () => {};
  const entered = new Promise<void>(resolve => {
    enter = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let held = false;
  t.mock.method(prototype, "sync", async function (this: FileHandle) {
    if (!held) {
      held = true;
      enter();
      await gate;
    }
    return sync.call(this);
  });
  return { entered, release };
}

test(
  "a store that stops during a slow write keeps its lock and never replaces newer progress",
  bounded,
  async t => {
    storage.ms = 200;
    t.after(() => {
      storage.ms = 5000;
    });
    t.mock.method(console, "error", () => {});
    const path = directory(t);
    const local = createLocalSaveStore(path);
    const host = createRoomHost(tally, {}, { saves: tallySaves(local) });
    const url = await serve(t, host);
    const { a } = await pair(url);
    const key = a.seat.profile;
    assert(key);
    const id = profileId(key);
    const slow = await holdSync(t);
    await score(a, 1);
    await slow.entered;
    // stop() returns after the storage limit while the write still runs.
    const started = performance.now();
    await host.rooms.stop();
    assert(performance.now() - started < 2000);
    // The next host cannot write before the old write ends.
    const next = createLocalSaveStore(path);
    t.after(() => next.close());
    const newer = encodeSave("tally", id, { points: 5 });
    await assert.rejects(next.write("tally", id, newer), /Another host process/);
    slow.release();
    await local.close();
    assert(!existsSync(join(path, ".lock")));
    // The old write stopped before its rename, so the newer save remains.
    await next.write("tally", id, newer);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await next.read("tally", id), newer);
    assert.deepEqual(
      readdirSync(join(path, "tally")).filter(name => name.endsWith(".tmp")),
      [],
    );
  },
);

test("the local store refuses new profiles above its limit and keeps existing ones", async t => {
  const path = directory(t);
  const ids = Array.from({ length: 3 }, () => profileId(createProfileKey()));
  const store = createLocalSaveStore(path, { maxProfiles: 2 });
  for (const id of ids.slice(0, 2)) await store.write("tally", id, encodeSave("tally", id, { points: 1 }));
  const [first, second, third] = ids as [string, string, string];
  await assert.rejects(
    store.write("tally", third, encodeSave("tally", third, { points: 1 })),
    (error: unknown) => error instanceof SaveError && error.code === "limit",
  );
  // An existing profile can still change.
  await store.write("tally", first, encodeSave("tally", first, { points: 2 }));
  await store.close();
  // A new store counts the files that exist.
  const again = createLocalSaveStore(path, { maxProfiles: 2 });
  t.after(() => again.close());
  await assert.rejects(again.write("tally", third, encodeSave("tally", third, { points: 1 })), {
    code: "limit",
  });
  await again.write("tally", second, encodeSave("tally", second, { points: 3 }));
  assert.deepEqual(saveFiles(join(path, "tally")).sort(), [first + ".json", second + ".json"].sort());
  assert.throws(() => createLocalSaveStore(path, { maxProfiles: 0 }), RangeError);
});

/** Start a separate host process. A delay holds each save write for that many milliseconds. */
async function hostProcess(t: TestContext, path: string, delay = 0) {
  const script = fileURLToPath(new URL("./save-host.ts", import.meta.url));
  const child = spawn(process.execPath, [script, path, String(delay)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  const lines = createInterface({ input: child.stdout });
  const saved: Points[] = [];
  const changes = new EventTarget();
  let port = 0;
  let stopped = false;
  lines.on("line", line => {
    const message = JSON.parse(line);
    if (message.ready) port = message.port;
    if (message.saved) saved.push(message.saved);
    if (message.stopped) stopped = true;
    changes.dispatchEvent(new Event("change"));
  });
  const signal = AbortSignal.timeout(5000);
  while (!port) await once(changes, "change", { signal });
  return {
    child,
    saved,
    url: `ws://127.0.0.1:${port}/play`,
    async saves(check: (saved: Points[]) => boolean) {
      const deadline = AbortSignal.timeout(4000);
      while (!check(saved)) await once(changes, "change", { signal: deadline });
    },
    async stop() {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const [code] = await exited;
      assert.equal(code, 0);
      assert(stopped);
    },
  };
}

test("a player restores the same profile and progress in a new host process", bounded, async t => {
  const path = directory(t);
  const folder = join(path, "tally");
  const first = await hostProcess(t, path);
  const { a, b } = await pair(first.url);
  const alice = a.seat.profile;
  const bob = b.seat.profile;
  assert(alice && bob && alice !== bob);
  assert.notEqual(alice, a.seat.token);
  await score(a, 2);
  await score(b, 1);
  await first.saves(saved => saved.some(s => s.points === 2) && saved.some(s => s.points === 1));
  await first.stop();
  // The host releases its lock on a clean stop.
  assert(!existsSync(join(path, ".lock")));

  const files = saveFiles(folder);
  assert.deepEqual(files.sort(), [profileId(alice) + ".json", profileId(bob) + ".json"].sort());
  for (const file of files) {
    const text = readFileSync(join(folder, file), "utf8");
    // A file holds neither the profile key nor a seat token.
    for (const secret of [alice, bob, a.seat.token, b.seat.token]) assert(!text.includes(secret));
  }

  const second = await hostProcess(t, path);
  // The same profiles restore their own progress, even in swapped seats.
  const restored = await pair(second.url, bob, alice);
  assert.equal(restored.a.seat.profile, undefined);
  assert.equal(restored.b.seat.profile, undefined);
  assert.deepEqual(restored.a.frame.state.points, [1, 2]);
  assert.deepEqual(restored.b.frame.state.points, [1, 2]);

  // A profile with a live seat cannot enter a second room on this host.
  assert.equal(await peer(second.url, { type: "create", profile: alice }).closed, 4009);

  // A third identity starts fresh. A public profile ID is not a key.
  const intruder = createProfileKey();
  const guests = await pair(second.url, undefined, intruder);
  assert(guests.a.seat.profile);
  assert.notEqual(guests.a.seat.profile, alice);
  assert.deepEqual(guests.a.frame.state.points, [0, 0]);
  assert.equal(
    await peer(second.url, { type: "create", profile: profileId(alice) } as Admission).closed,
    4008,
  );

  // Progress continues from the restored value and survives a second restart.
  await score(restored.b, 3);
  await second.saves(saved => saved.some(s => s.points === 3));
  await second.stop();
  const third = await hostProcess(t, path);
  const again = await pair(third.url, alice, bob);
  assert.deepEqual(again.a.frame.state.points, [3, 1]);
  await third.stop();
});

test("SIGTERM with a save write still queued keeps the newest progress and exits 0", bounded, async t => {
  const path = directory(t);
  const host = await hostProcess(t, path, 300);
  const { a } = await pair(host.url);
  const key = a.seat.profile;
  assert(key);
  // Each write takes 300 ms, so later changes wait in the queue.
  await score(a, 4);
  assert(!host.saved.some(s => s.points === 4));
  await host.stop();
  const text = readFileSync(join(path, "tally", profileId(key) + ".json"), "utf8");
  assert.deepEqual(JSON.parse(text).progress, { points: 4 });
});

test("rejected saves stay untouched and other profiles cannot load them", bounded, async t => {
  const path = directory(t);
  const folder = join(path, "tally");
  const local = createLocalSaveStore(path);
  const owner = createProfileKey();
  const thief = createProfileKey();
  const broken = createProfileKey();
  const future = createProfileKey();
  const ownerText = encodeSave("tally", profileId(owner), { points: 7 });
  await local.write("tally", profileId(owner), ownerText);
  // Copy the owner's file under another profile ID. The recorded owner must match.
  copyFileSync(join(folder, profileId(owner) + ".json"), join(folder, profileId(thief) + ".json"));
  writeFileSync(join(folder, profileId(broken) + ".json"), "{not json", { mode: 0o600 });
  const futureText = JSON.stringify({ ...JSON.parse(ownerText), version: 3, profile: profileId(future) });
  writeFileSync(join(folder, profileId(future) + ".json"), futureText, { mode: 0o600 });

  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const host = createRoomHost(tally, {}, { saves: tallySaves(local) });
  const url = await serve(t, host);
  for (const [first, second] of [
    [thief, broken],
    [future, thief],
  ]) {
    const { a, b } = await pair(url, first, second);
    assert.deepEqual(a.frame.state.points, [0, 0]);
    assert.equal(a.seat.profile, undefined);
    await score(a, 2);
    await score(b, 1);
    a.socket.send(JSON.stringify({ type: "leave" }));
    await b.closed;
  }
  assert.equal(readFileSync(join(folder, profileId(thief) + ".json"), "utf8"), ownerText);
  assert.equal(readFileSync(join(folder, profileId(broken) + ".json"), "utf8"), "{not json");
  assert.equal(readFileSync(join(folder, profileId(future) + ".json"), "utf8"), futureText);
  assert(errors.length >= 4);
  for (const message of errors) {
    for (const secret of [owner, thief, broken, future, profileId(owner), profileId(thief)]) {
      assert(!message.includes(secret));
    }
  }
  // Each diagnostic names the reason, the SaveError code and a short profile ID.
  const prefix = profileId(thief).slice(0, 12);
  assert(errors.some(m => m.includes(prefix) && m.includes("another profile") && m.includes("(owner)")));
  assert(errors.some(m => m.includes(profileId(future).slice(0, 12)) && m.includes("(unsupported)")));
  assert(errors.some(m => m.includes(profileId(broken).slice(0, 12)) && m.includes("(corrupt)")));
  // The real owner still restores the original progress.
  const restored = await pair(url, owner);
  assert.deepEqual(restored.a.frame.state.points, [7, 0]);
});

test(
  "a failed write keeps the last valid save and the next change or the seat end retries",
  bounded,
  async t => {
    const path = directory(t);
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

test("a new seat waits for the previous seat's last write before it reads the save", bounded, async t => {
  const path = directory(t);
  const local = createLocalSaveStore(path);
  let open: () => void = () => {};
  let gate: Promise<void> | undefined;
  const written: Points[] = [];
  let reads = 0;
  const store: SaveStore = {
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

test("a profile whose seat lost its connection can start again and ends the old match", bounded, async t => {
  const path = directory(t);
  const disk = observed(createLocalSaveStore(path));
  const host = createRoomHost(tally, {}, { saves: tallySaves(disk.store) });
  const url = await serve(t, host);
  const { a, b } = await pair(url);
  const key = a.seat.profile;
  assert(key);
  // The same key cannot join its own room while that seat is live.
  assert.equal(await peer(url, { type: "join", invite: "AAAAAAAAAAAA", profile: key }).closed, 4001);
  const own = peer(url, { type: "create", profile: key });
  assert.equal(await own.closed, 4009);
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

/** Wait for a host state that has no event. */
async function poll(check: () => boolean) {
  const deadline = performance.now() + 4000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("The host did not reach the expected state.");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("an absent seat's key cannot join its own room and keeps that room", bounded, async t => {
  const reads: string[] = [];
  const local = createLocalSaveStore(directory(t));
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
  await poll(() => host.rooms.list()[0]?.phase === "paused");
  // That player must resume the seat. The host neither reads the save nor ends the room.
  assert.equal(await peer(url, { type: "join", invite, profile: key }).closed, 4009);
  assert.equal(reads.length, 1);
  assert.equal(host.rooms.list().length, 1);
  const b = peer<Tally>(url, { type: "join", invite });
  await b.until(frame => frame.phase === "paused");
});

test("a failed load keeps the absent seat's match, and a later load ends it", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const local = createLocalSaveStore(directory(t));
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

test("a final write that fails after its time limit drops the unsaved progress", bounded, async t => {
  storage.ms = 200;
  t.after(() => {
    storage.ms = 5000;
  });
  t.mock.method(console, "error", () => {});
  const local = createLocalSaveStore(directory(t));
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

test("the same key creates a room and then cannot join it", bounded, async t => {
  const host = createRoomHost(
    tally,
    {},
    { saves: tallySaves(observed(createLocalSaveStore(directory(t))).store) },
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
    { saves: tallySaves(observed(createLocalSaveStore(directory(t))).store) },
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
  const disk = observed(createLocalSaveStore(directory(t)));
  const host = createRoomHost(tally, {}, { saves: tallySaves(disk.store) });
  const url = await serve(t, host);
  const key = createProfileKey();
  const old = await unconfirmed(url, { type: "create", profile: key });
  // Hold the old socket's close handshake until the new seat exists.
  const transport = (old.socket as unknown as { _socket: { pause(): void; resume(): void } })._socket;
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

test("storage waits stop at the limit, even when a write never finishes", bounded, async t => {
  storage.ms = 200;
  t.after(() => {
    storage.ms = 5000;
  });
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  let writes = 0;
  const local = createLocalSaveStore(directory(t));
  const stuck: SaveStore = {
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
    const disk = observed(createLocalSaveStore(directory(t)));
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
  const path = directory(t);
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
  assert(!disk.writes.some(w => w.points === 2 && disk.writes.length === 1));
  assert(errors.some(message => message.includes("Restore failed")));
  assert.equal(host.rooms.list()[0]?.phase, "playing");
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

test("a trace from a restored room says so and replays from its recorded state", bounded, async t => {
  const path = directory(t);
  const local = createLocalSaveStore(path);
  const key = createProfileKey();
  await local.write("tally", profileId(key), encodeSave("tally", profileId(key), { points: 5 }));
  const traces: Trace<Tally, number>[] = [];
  const disk = observed(local);
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves(disk.store),
      capture(initial, _roomId, start) {
        const recorder = createTraceRecorder<Tally, number>("tally", "1", initial, start);
        return { record: recorder.record, finish: () => traces.push(recorder.snapshot()) };
      },
    },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url, undefined, key);
  assert.deepEqual(a.frame.state.points, [0, 5]);
  await score(b, 7);
  await score(a, 2);
  const final = a.frame.state;
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  await disk.until(writes => writes.some(w => w.points === 7) && writes.some(w => w.points === 2));
  const [trace] = traces;
  assert(trace);
  assert.equal(trace.restored, true);
  assert.deepEqual(trace.initialState, { points: [0, 5], steps: 0 });
  assert.deepEqual(trace.steps.at(-1)?.expectedState.points, final.points);

  // Replay starts from the recorded state and reports the restore.
  const first = replayTrace(tally, trace, "1");
  const twice = replayTrace(tally, structuredClone(trace), "1");
  assert(first.ok && twice.ok);
  assert.equal(first.restored, true);
  assert.equal(first.ticks, trace.steps.length);
  assert.deepEqual(first, twice);
  // An explicit initial state still checks tick 0.
  const restored = tallySaves(local).restore(tally.initial(), 1, { points: 5 });
  assert(replayTrace(tally, trace, "1", restored).ok);
  assert.equal(replayTrace(tally, trace, "1", tally.initial()).ok, false);
  const project = defineProject(tally, {
    gameId: "tally",
    rulesRevision: "1",
    bots: [() => 1, () => null],
    maxTicks: 1,
    done: () => true,
  });
  assert.deepEqual(project.replay(trace), first);
  // Only true marks a trace.
  assert.throws(() => replayTrace(tally, { ...trace, restored: false }, "1"), /restored/);

  // A room without restored progress records no flag.
  const fresh = await pair(url);
  await score(fresh.a, 1);
  fresh.a.socket.send(JSON.stringify({ type: "leave" }));
  await fresh.b.closed;
  assert.equal(traces[1]?.restored, undefined);
  assert.equal(replayTrace(tally, traces[1], "1").restored, undefined);
});
