import assert from "node:assert/strict";
import { chmodSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { encodeSave, maxSaveBytes, SaveError } from "../src/server/saves.ts";
import { createSqliteSaveStore } from "../src/server/sqlite.ts";
import { createRoomHost } from "../src/server/index.ts";
import { tally, tallySaves } from "./save-game.ts";
import { serve, pair, score } from "./save-peers.ts";
import { bounded, directory } from "./save-fixtures.ts";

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
