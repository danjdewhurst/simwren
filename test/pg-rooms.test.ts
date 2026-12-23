import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { openPgRooms } from "../src/server/pg-rooms.ts";
import { createPostgresSaveStore } from "../src/server/postgres.ts";

for (const lost of ["COMMIT", "ROLLBACK"]) {
  test(`a lost ${lost} reply stops queued PostgreSQL room operations`, async () => {
    const queries: string[] = [];
    const db = await openPgRooms({
      async query(sql) {
        queries.push(sql);
        if (
          (sql === lost && queries.indexOf(sql) === queries.length - 1) ||
          (lost === "ROLLBACK" && sql.startsWith("INSERT"))
        )
          throw new Error(sql);
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    });
    const first = db.commit("a", "one", "game", []);
    const second = db.remove("b");
    await assert.rejects(first, new RegExp(lost));
    await assert.rejects(second, /outcome unknown/);
    assert.equal(queries.at(-1), lost);
    await db.close();
    await assert.rejects(db.load(), /closed/);
  });
}

for (const lost of ["BEGIN", "COMMIT", "ROLLBACK"]) {
  test(`a lost ${lost} reply to a room removal stops queued PostgreSQL room operations`, async () => {
    const queries: string[] = [];
    const db = await openPgRooms({
      async query(sql) {
        queries.push(sql);
        if (
          (sql === lost && queries.indexOf(sql) === queries.length - 1) ||
          (lost === "ROLLBACK" && sql.startsWith("DELETE"))
        )
          throw new Error(sql);
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    });
    const first = db.remove("a");
    const second = db.remove("b");
    await assert.rejects(first, new RegExp(lost));
    await assert.rejects(second, /outcome unknown/);
    assert.equal(queries.at(-1), lost);
    await db.close();
  });
}

test("a confirmed rollback of a room removal keeps the PostgreSQL room database open", async () => {
  const queries: string[] = [];
  const db = await openPgRooms({
    async query(sql) {
      queries.push(sql);
      if (sql.startsWith("DELETE") && queries.filter(query => query === sql).length === 1)
        throw new Error("statement timeout");
      return { rows: [{ ok: true }], rowCount: 1 };
    },
  });
  const from = queries.length;
  await assert.rejects(db.remove("a"), /statement timeout/);
  await db.remove("a");
  const remove = "DELETE FROM simwren_rooms WHERE id = $1";
  assert.deepEqual(queries.slice(from), ["BEGIN", remove, "ROLLBACK", "BEGIN", remove, "COMMIT"]);
  await db.close();
});

const connectionString = process.env.SIMWREN_TEST_POSTGRES_URL;
test("PostgreSQL reserves the schema and commits the room and all profiles together", {
  skip: !connectionString,
}, async () => {
  const { Client } = createRequire(import.meta.url)("pg");
  const schema = `simwren_rooms_test_${process.pid}`;
  const first = new Client({ connectionString });
  const second = new Client({ connectionString, options: `-c search_path=${schema}` });
  await first.connect();
  try {
    await first.query(`CREATE SCHEMA ${schema}`);
    try {
      await first.query(`SET search_path TO ${schema}`);
      const game = "orchard";
      const a = "a".repeat(64);
      const b = "b".repeat(64);
      const legacy = await createPostgresSaveStore(first);
      await legacy.write(game, a, "old");
      await first.query("ALTER TABLE simwren_saves ADD CHECK (save_text <> 'blocked')");
      await second.connect();
      const db = await openPgRooms(first);
      await assert.rejects(openPgRooms(first), /dedicated/);
      await assert.rejects(openPgRooms(second), /another host/);
      assert.equal(await db.read(game, a), "old");
      await assert.rejects(db.commit("large", "x".repeat(1024 * 1024 + 1), game, []), { code: "23514" });
      await db.commit("r", "first", game, [
        { key: a, text: "one" },
        { key: b, text: "two" },
      ]);
      await assert.rejects(db.load(0), /maxRooms/);
      const failed = db.commit("r", "replacement", game, [
        { key: a, text: "changed" },
        { key: b, text: "blocked" },
      ]);
      const load = db.load();
      await assert.rejects(failed, /did not confirm/);
      assert.deepEqual(await load, [{ id: "r", data: "first" }]);
      assert.equal(await db.read(game, a), "one");
      assert.equal(await db.read(game, b), "two");
      await db.close();
      const reopened = await openPgRooms(second);
      assert.deepEqual(await reopened.load(), [{ id: "r", data: "first" }]);
      await reopened.remove("r");
      assert.deepEqual(await reopened.load(), []);
      await reopened.close();
      assert.equal(await legacy.read(game, a), "one");
      assert.equal(await legacy.read(game, b), "two");
    } finally {
      await first.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await Promise.all([first.end(), second.end()]);
  }
});

test("PostgreSQL locks its own schema when the name needs quotes", { skip: !connectionString }, async () => {
  const { Client } = createRequire(import.meta.url)("pg");
  const suffix = process.pid;
  const lower = `simwren_quoted_${suffix}`;
  // The lower-case schema must not take the lock of its mixed-case twin.
  const names = [lower, `Simwren_Quoted_${suffix}`, `simwren quoted ${suffix}`, `simwren.quoted."${suffix}"`];
  const clients = names.map(() => new Client({ connectionString }));
  const [first] = clients;
  const quoted = names.map(name => first.escapeIdentifier(name));
  try {
    for (const client of clients) await client.connect();
    try {
      const open = [];
      for (const [i, client] of clients.entries()) {
        await client.query(`CREATE SCHEMA ${quoted[i]}`);
        await client.query(`SET search_path TO ${quoted[i]}`);
        open.push(await openPgRooms(client));
        const { rows } = await client.query(
          "SELECT nspname FROM pg_locks JOIN pg_namespace n ON n.oid = objid WHERE locktype = 'advisory' AND pid = pg_backend_pid()",
        );
        assert.deepEqual(rows, [{ nspname: names[i] }]);
      }
      for (const db of open) await db.close();
    } finally {
      for (const name of quoted) await first.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
    }
  } finally {
    await Promise.all(clients.map(client => client.end()));
  }
});
