import assert from "node:assert/strict";
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { encodeSave, maxSaveBytes, profileId, SaveError } from "../src/server/saves.ts";
import { createSqliteSaveStore } from "../src/server/sqlite.ts";
import { createRoomHost } from "../src/server/index.ts";
import { tally, tallySaves } from "./save-game.ts";
import { serve, pair, score } from "./save-peers.ts";
import { bounded, delay, directory } from "./save-fixtures.ts";

const id = "a".repeat(64);
const other = "b".repeat(64);

test("SQLite preserves separate games and profiles across replacement and restart", async t => {
  const path = directory();
  const store = createSqliteSaveStore(path);
  t.after(() => store.close());
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(await store.read("tally", id), undefined);
  await store.write("tally", id, "");
  assert.equal(await store.read("tally", id), "");
  const latest = encodeSave("tally", id, { points: 2 }, 2);
  await store.write("tally", id, encodeSave("tally", id, { points: 1 }));
  await store.write("tally", other, "two 🦜");
  await store.write("other", id, "three");
  await store.write("tally", id, latest);
  await store.close();
  await assert.rejects(store.write("tally", id, "late"), /closed/);
  await assert.rejects(store.read("tally", id), /closed/);
  const next = createSqliteSaveStore(path);
  t.after(() => next.close());
  assert.equal(await next.read("tally", id), latest);
  assert.equal(await next.read("tally", other), "two 🦜");
  assert.equal(await next.read("other", id), "three");
});

test("SQLite rejects bad keys and preserves the previous save after oversized or blocked writes", async t => {
  const path = directory();
  const store = createSqliteSaveStore(path);
  t.after(() => store.close());
  await assert.rejects(store.read("../game", id), RangeError);
  await assert.rejects(store.write("tally", "secret", "text"), RangeError);
  const full = "é".repeat(maxSaveBytes / 2);
  await store.write("tally", id, full);
  await assert.rejects(store.write("tally", id, `${full}x`), { code: "size" });
  const lock = new DatabaseSync(path);
  try {
    lock.exec("BEGIN IMMEDIATE");
    await assert.rejects(store.write("tally", id, "busy"), /locked/);
  } finally {
    lock.close();
  }
  assert.equal(await store.read("tally", id), full);
});

test("SQLite refuses oversized and malformed stored bytes", async t => {
  const path = directory();
  const store = createSqliteSaveStore(path);
  t.after(() => store.close());
  const db = new DatabaseSync(path);
  try {
    const insert = db.prepare("INSERT INTO simwren_saves VALUES ('tally', ?, ?)");
    insert.run(id, Buffer.alloc(maxSaveBytes + 1));
    insert.run(other, Buffer.from([0xff]));
  } finally {
    db.close();
  }
  await assert.rejects(store.read("tally", id), { code: "size" });
  await assert.rejects(store.read("tally", other), SaveError);
});

test("SQLite refuses a shared file", { skip: process.platform === "win32" }, () => {
  const path = directory();
  writeFileSync(path, "");
  chmodSync(path, 0o644);
  assert.throws(() => createSqliteSaveStore(path), /private/);
});

test("SQLite waits for another process to finish a read or a write", bounded, async t => {
  const path = directory();
  const store = createSqliteSaveStore(path);
  t.after(() => store.close());
  await store.write("tally", id, "old");
  const other = new DatabaseSync(path);
  t.after(() => other.close());
  const rows = "SELECT count(*) AS n FROM simwren_saves";
  for (const [lock, work, result] of [
    [`BEGIN; ${rows}`, () => store.write("tally", id, "new"), undefined],
    ["BEGIN EXCLUSIVE", () => store.read("tally", id), "new"],
  ] as const) {
    other.exec(lock);
    if (lock.startsWith("BEGIN;")) other.prepare(rows).get();
    let done = false;
    const pending = work().finally(() => {
      done = true;
    });
    // The store shares this thread, so a blocked event loop would never reach the commit.
    await delay(150);
    assert(!done);
    other.exec("COMMIT");
    assert.equal(await pending, result);
  }
  // A write that still waits cannot land after close.
  other.exec("BEGIN EXCLUSIVE");
  const late = assert.rejects(store.write("tally", id, "late"), /closed/);
  await store.close();
  other.exec("COMMIT");
  await late;
  const next = createSqliteSaveStore(path);
  t.after(() => next.close());
  assert.equal(await next.read("tally", id), "new");
});

test("a short read by another process does not cost a player the last progress", bounded, async t => {
  const path = directory();
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const host = createRoomHost(tally, {}, { saves: tallySaves(createSqliteSaveStore(path)) });
  const { a } = await pair(await serve(t, host));
  const profile = a.seat.profile;
  assert(profile);
  await score(a, 1);
  const reader = new DatabaseSync(path);
  reader.exec("BEGIN");
  reader.prepare("SELECT count(*) FROM simwren_saves").get();
  await score(a, 2);
  const stopped = host.rooms.stop();
  await delay(300);
  reader.close();
  await stopped;
  assert.deepEqual(errors, []);
  const store = createSqliteSaveStore(path);
  t.after(() => store.close());
  assert.equal(JSON.parse((await store.read("tally", profileId(profile))) ?? "").progress.points, 2);
});

test("SQLite refuses a save file that it cannot write", {
  // Windows ignores these modes and root can write anyway.
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, async t => {
  const folder = directory();
  mkdirSync(folder);
  const path = join(folder, "players.sqlite");
  const text = encodeSave("tally", id, { points: 1 });
  const first = createSqliteSaveStore(path);
  await first.write("tally", id, text);
  await first.close();
  t.after(() => chmodSync(folder, 0o700));
  for (const [target, denied, allowed] of [
    [path, 0o400, 0o600],
    [folder, 0o500, 0o700],
  ] as const) {
    chmodSync(target, denied);
    assert.throws(() => createSqliteSaveStore(path), {
      message: /Cannot write player saves to SQLite: .*readonly.*the file and its folder/,
      code: "EACCES",
    });
    chmodSync(target, allowed);
  }
  // The check needs no exclusive lock and leaves nothing behind.
  const reader = new DatabaseSync(path);
  t.after(() => reader.close());
  reader.exec("BEGIN");
  reader.prepare("SELECT count(*) FROM simwren_saves").get();
  const next = createSqliteSaveStore(path);
  t.after(() => next.close());
  assert.equal(await next.read("tally", id), text);
  assert.deepEqual(
    reader
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .all()
      .map(row => row.name),
    ["simwren_saves"],
  );
});

test("a fresh host restores the player's SQLite progress in a different seat", bounded, async t => {
  const path = directory();
  const host = () => createRoomHost(tally, {}, { saves: tallySaves(createSqliteSaveStore(path)) });
  const first = host();
  const { a } = await pair(await serve(t, first));
  const profile = a.seat.profile;
  assert(profile);
  await score(a, 2);
  await first.rooms.stop();
  const { b } = await pair(await serve(t, host()), undefined, profile);
  assert.deepEqual(b.frame.state.points, [0, 2]);
});
