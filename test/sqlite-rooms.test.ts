import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { maxSaveBytes } from "../src/server/saves.ts";
import { createSqliteSaveStore } from "../src/server/sqlite.ts";
import { openSqliteRooms } from "../src/server/sqlite-rooms.ts";
import { directory } from "./save-fixtures.ts";

const key = "a".repeat(64);
const other = "b".repeat(64);

test("SQLite room ownership excludes a second host until close", async t => {
  const path = directory();
  const rooms = openSqliteRooms(path);
  t.after(() => rooms.close());
  assert.throws(() => openSqliteRooms(path), /locked/);
  assert.throws(() => createSqliteSaveStore(path), /locked/);
  await rooms.commit("one", "checkpoint", "game", []);
  await assert.rejects(rooms.load(0), /maxRooms/);
  await rooms.close();
  const next = openSqliteRooms(path);
  t.after(() => next.close());
  assert.deepEqual(await next.load(), [{ id: "one", data: "checkpoint" }]);
  assert.throws(() => openSqliteRooms(path), /locked/);
});

test("SQLite room removal preserves progress for the standalone save store", async t => {
  const path = directory();
  const saves = createSqliteSaveStore(path);
  t.after(() => saves.close());
  await saves.write("game", key, "old");
  await saves.close();
  const rooms = openSqliteRooms(path);
  t.after(() => rooms.close());
  assert.equal(await rooms.read("game", key), "old");
  assert.equal(await rooms.read("another", key), undefined);
  await rooms.commit("one", "checkpoint", "game", [{ key, text: "new 🦜" }]);
  await rooms.remove("one");
  assert.deepEqual(await rooms.load(), []);
  await rooms.close();
  const next = createSqliteSaveStore(path);
  t.after(() => next.close());
  assert.equal(await next.read("game", key), "new 🦜");
});

test("a rejected second save rolls back the checkpoint and first save together", async t => {
  const path = directory();
  const first = openSqliteRooms(path);
  t.after(() => first.close());
  await first.commit("one", "old", "game", [{ key, text: "before" }]);
  await first.close();
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON simwren_saves
      WHEN NEW.profile = '${other}' BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
  } finally {
    db.close();
  }
  const rooms = openSqliteRooms(path);
  t.after(() => rooms.close());
  await assert.rejects(
    rooms.commit("one", "new", "game", [
      { key, text: "after" },
      { key: other, text: "second" },
    ]),
    /refused/,
  );
  assert.deepEqual(await rooms.load(), [{ id: "one", data: "old" }]);
  assert.equal(await rooms.read("game", key), "before");
  assert.equal(await rooms.read("game", other), undefined);
  await rooms.commit("one", "retry", "game", [{ key, text: "after" }]);
  assert.deepEqual(await rooms.load(), [{ id: "one", data: "retry" }]);
  assert.equal(await rooms.read("game", key), "after");
});

test("SQLite bounds checkpoint bytes on write and load", async t => {
  const path = directory();
  const rooms = openSqliteRooms(path);
  t.after(() => rooms.close());
  const large = "é".repeat(maxSaveBytes / 2 + 1);
  await assert.rejects(rooms.commit("one", large, "game", []), { code: "size" });
  await rooms.close();
  const db = new DatabaseSync(path);
  try {
    db.prepare("INSERT INTO simwren_rooms VALUES ('one', ?)").run(large);
  } finally {
    db.close();
  }
  const next = openSqliteRooms(path);
  t.after(() => next.close());
  await assert.rejects(next.load(), /Invalid room record/);
});

test("SQLite rejects a malformed oversized room ID before recovery", async t => {
  const path = directory();
  const db = await openSqliteRooms(path);
  await db.close();
  const connection = new DatabaseSync(path);
  connection.prepare("INSERT INTO simwren_rooms VALUES (?,?)").run("x".repeat(37), "record");
  connection.close();
  const next = openSqliteRooms(path);
  t.after(() => next.close());
  await assert.rejects(next.load(), /Invalid room record/);
});
