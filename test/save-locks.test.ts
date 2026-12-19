import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import fs, { type FileHandle, type open } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createLocalSaveStore, createProfileKey, encodeSave, profileId } from "../src/server/saves.ts";
import { bounded, directory } from "./save-fixtures.ts";

test("a lock keeps a second store out of a save directory until the first closes", async t => {
  const path = directory();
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

test("a lock that cannot be read stays, and only one of two stores takes over an ended lock", async () => {
  const id = profileId(createProfileKey());
  if (process.getuid?.() !== 0 && process.platform !== "win32") {
    // A read failure means that a host may still use the lock.
    const path = directory();
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, ".lock"), `${process.pid}\n`, { mode: 0o000 });
    await assert.rejects(createLocalSaveStore(path).read("tally", id), /Another host process/);
    assert(existsSync(join(path, ".lock")));
  }
  // A FIFO in place of the lock is in use too, and the check does not wait for a writer.
  if (process.platform !== "win32") {
    const path = directory();
    mkdirSync(path, { mode: 0o700 });
    execFileSync("mkfifo", [join(path, ".lock")]);
    await assert.rejects(createLocalSaveStore(path).read("tally", id), /Another host process/);
  }

  const ended = spawn(process.execPath, ["-e", ""]);
  await once(ended, "exit");
  for (let round = 0; round < 20; round++) {
    const path = directory();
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
  const path = directory();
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
  const path = directory();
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
  const path = directory();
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

test("only one store recovers after a crash during lock takeover", bounded, async () => {
  const id = profileId(createProfileKey());
  const ended = spawn(process.execPath, ["-e", ""]);
  await once(ended, "exit");
  const path = directory();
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
