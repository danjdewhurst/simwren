import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import files, { type FileHandle, open } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { createRoomHost } from "../src/server/host.ts";
import { storage } from "../src/server/profiles.ts";
import {
  createLocalSaveStore,
  createProfileKey,
  encodeSave,
  profileId,
  publishedSaves,
  SaveError,
} from "../src/server/saves.ts";
import { tally, tallySaves } from "./save-game.ts";
import { bounded, directory, saveFiles } from "./save-fixtures.ts";
import { serve, pair, score } from "./save-peers.ts";

test("the local store writes private files atomically and keeps the last valid save", async t => {
  const path = directory();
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
  const shared = directory();
  const owner = createLocalSaveStore(shared);
  await owner.read("tally", id);
  await owner.close();
  chmodSync(shared, 0o755);
  if (process.getuid) {
    await assert.rejects(createLocalSaveStore(shared).read("tally", id), /private save directory/);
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
    const path = directory();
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

test("the local store accepts new profiles after old saves are removed", async t => {
  const path = directory();
  const ids = Array.from({ length: 5 }, () => profileId(createProfileKey()));
  const store = createLocalSaveStore(path, { maxProfiles: 2 });
  t.after(() => store.close());
  const write = (id: string) => store.write("tally", id, encodeSave("tally", id, { points: 1 }));
  const [first, second, ...others] = ids as [string, string, string, string, string];
  await write(first);
  await write(second);
  await assert.rejects(write(others[0] as string), { code: "limit" });
  rmSync(join(path, "tally", first + ".json"));
  // The store counts the files at most once a second.
  const later = performance.now() + 1000;
  t.mock.method(performance, "now", () => later);
  // Parallel new profiles share one free place.
  const results = await Promise.allSettled(others.map(write));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(saveFiles(join(path, "tally")).length, 2);
  for (const result of results)
    if (result.status === "rejected") assert.equal((result.reason as SaveError).code, "limit");
});

test("a removed save that returns during a write still counts towards the limit", async t => {
  const path = directory();
  const [first, second] = Array.from({ length: 2 }, () => profileId(createProfileKey())) as [string, string];
  const store = createLocalSaveStore(path, { maxProfiles: 1 });
  t.after(() => store.close());
  const write = (id: string, points: number) => store.write("tally", id, encodeSave("tally", id, { points }));
  await write(first, 1);
  // Remove the save after the store checks it and before the new version replaces it.
  const folder = join(path, "tally");
  const slow = await holdSync(t);
  const replaced = write(first, 2);
  await slow.entered;
  rmSync(join(folder, first + ".json"));
  await assert.rejects(write(second, 1), { code: "limit" });
  slow.release();
  await replaced;
  assert.deepEqual(saveFiles(folder), [first + ".json"]);
});

test("a recount during the check for an existing save cannot exceed the limit", async t => {
  const path = directory();
  const [first, second] = Array.from({ length: 2 }, () => profileId(createProfileKey())) as [string, string];
  const store = createLocalSaveStore(path, { maxProfiles: 1 });
  t.after(() => store.close());
  const write = (id: string, points: number) => store.write("tally", id, encodeSave("tally", id, { points }));
  await write(first, 1);
  const file = join(path, "tally", first + ".json");
  // Hold the answer that the first save exists until another profile takes its place.
  const { lstat } = files;
  let checked = () => {};
  const waiting = new Promise<void>(resolve => {
    checked = resolve;
  });
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const mock = t.mock.method(files, "lstat", async (target: string) => {
    const info = await lstat(target);
    if (target === file) {
      checked();
      await gate;
    }
    return info;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  const replaced = write(first, 2);
  await waiting;
  rmSync(file);
  await write(second, 1);
  release();
  await assert.rejects(replaced, { code: "limit" });
  assert.deepEqual(saveFiles(join(path, "tally")), [second + ".json"]);
});

test("the local store refuses new profiles above its limit and keeps existing ones", async t => {
  const path = directory();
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

test("managed startup checks every retained profile against the candidate", async t => {
  const cwd = process.cwd();
  const path = directory();
  mkdirSync(path);
  process.chdir(path);
  t.after(() => process.chdir(cwd));
  const store = createLocalSaveStore("data");
  t.after(() => store.close());
  const options = tallySaves(store);
  assert.equal(publishedSaves(tallySaves(createLocalSaveStore("other"))), undefined);
  const bound = {
    ...options,
    accepts(value: unknown): value is { points: number } {
      return this.gameId === "tally" && options.accepts(value);
    },
  };
  const validate = publishedSaves(bound);
  assert.ok(validate);
  const a = "a".repeat(64),
    b = "b".repeat(64);
  await store.write("tally", a, encodeSave("tally", a, { points: 1 }));
  await store.write("tally", b, encodeSave("tally", b, { points: 2 }, 2));
  await validate();
  const renamed = publishedSaves({ ...options, gameId: "other" });
  assert.ok(renamed);
  await assert.rejects(renamed());
  await store.write("tally", b, encodeSave("tally", b, { points: -1 }));
  await assert.rejects(validate(), SaveError);
  await store.write("tally", b, "{");
  await assert.rejects(validate(), SaveError);
});
