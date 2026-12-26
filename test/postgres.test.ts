import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createPostgresSaveStore } from "../src/server/postgres.ts";
import { createRoomHost } from "../src/server/host.ts";
import { tally, tallySaves } from "./save-game.ts";
import { serve, pair, score } from "./save-peers.ts";
import { bounded, poll } from "./save-fixtures.ts";
import { encodeSave, maxSaveBytes } from "../src/server/saves.ts";

const game = "orchard";
const profile = "a".repeat(64);
const save = encodeSave(game, profile, { z: "apple's 🍎", a: 3 }, 2);

test("PostgreSQL preserves exact text and binds values separately", async () => {
  const calls: string[][] = [];
  const store = await createPostgresSaveStore({
    async query(sql, values = []) {
      calls.push(values);
      assert.ok(!sql.includes(profile) && !sql.includes(save));
      if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
      return { rows: calls.length === 6 ? [{ save_text: save }] : [], rowCount: 1 };
    },
  });
  assert.equal(await store.read(game, profile), undefined);
  await store.write(game, profile, save);
  assert.equal(await store.read(game, profile), save);
  assert.deepEqual(calls, [[], [], [game, profile], [], [game, profile, save, "1"], [game, profile]]);
});

test("PostgreSQL refuses invalid keys, oversized text and corrupt rows", async () => {
  const oversized = "é".repeat(maxSaveBytes / 2 + 1);
  let calls = 0;
  const store = await createPostgresSaveStore({
    async query() {
      calls++;
      return { rows: [{ save_text: calls === 3 ? oversized : null }], rowCount: 0 };
    },
  });
  await assert.rejects(store.read("../", profile), RangeError);
  await assert.rejects(store.write(game, "secret", save), RangeError);
  await assert.rejects(store.write(game, profile, oversized), { code: "size" });
  assert.equal(calls, 2);
  await assert.rejects(store.read(game, profile), { code: "size" });
  await assert.rejects(store.read(game, profile), { code: "corrupt" });
  await assert.rejects(store.write(game, profile, save), /did not confirm/);
});

test("PostgreSQL surfaces setup, read and write failures", async () => {
  const failure = new Error("connection lost");
  let online = false;
  const client = {
    async query() {
      if (!online) throw failure;
      return { rows: [], rowCount: null };
    },
  };
  await assert.rejects(createPostgresSaveStore(client), failure);
  online = true;
  const store = await createPostgresSaveStore(client);
  online = false;
  await assert.rejects(store.read(game, profile), failure);
  await assert.rejects(store.write(game, profile, save), { cause: failure });
});

test("PostgreSQL without table creation starts offline and raises the sequence before the first write", async () => {
  const failure = new Error("connect ECONNREFUSED");
  const queries: string[] = [];
  let online = false;
  const store = await createPostgresSaveStore(
    {
      async query(sql) {
        queries.push(sql.slice(0, 14));
        if (!online) throw failure;
        return { rows: [{ revision: "1" }], rowCount: 1 };
      },
    },
    { createTable: false },
  );
  assert.deepEqual(queries, []);
  await assert.rejects(store.write(game, profile, save), { cause: failure });
  assert.deepEqual(queries, ["SELECT setval("]);
  online = true;
  queries.length = 0;
  await store.write(game, profile, save);
  assert.equal(queries[0], "SELECT setval(");
  // Later writes need no check.
  await store.write(game, profile, save);
  assert.equal(queries.filter(sql => sql === "SELECT setval(").length, 1);
  assert.equal(queries.length, 5);
});

test("a first PostgreSQL query without an answer blocks only its own write", bounded, async () => {
  let queries = 0;
  const store = await createPostgresSaveStore(
    {
      async query() {
        if (++queries === 1) await new Promise(() => {});
        return { rows: [{ revision: "1" }], rowCount: 1 };
      },
    },
    { createTable: false },
  );
  void store.write(game, profile, save);
  await store.write(game, "b".repeat(64), save);
  assert.equal(queries, 4);
});

test("PostgreSQL retries only a table creation that another host wins", async () => {
  for (const code of ["23505", "42P07", "42710"]) {
    const queries: string[] = [];
    await createPostgresSaveStore({
      async query(sql) {
        queries.push(sql);
        if (queries.length === 1) throw Object.assign(new Error("already exists"), { code });
        return { rows: [], rowCount: 0 };
      },
    });
    assert.match(queries[1] ?? "", /^CREATE TABLE/);
    assert.equal(queries.length, 3);
  }
  const queries: string[] = [];
  const failure = Object.assign(new Error("permission denied for schema public"), { code: "42501" });
  await assert.rejects(
    createPostgresSaveStore({
      async query(sql) {
        queries.push(sql);
        throw failure;
      },
    }),
    failure,
  );
  assert.equal(queries.length, 1);
});

const connectionString = process.env.SIMWREN_TEST_POSTGRES_URL;
test("PostgreSQL isolates profiles and retains the last save after a rejected replacement", {
  skip: !connectionString,
}, async () => {
  const { Client, Pool } = createRequire(import.meta.url)("pg");
  const client = new Client({ connectionString });
  const schema = "simwren_test_" + process.pid;
  await client.connect();
  try {
    await client.query("CREATE SCHEMA " + schema);
    try {
      await client.query("SET search_path TO " + schema);
      const store = await createPostgresSaveStore(client);
      await store.write(game, profile, "old");
      await store.write(game, profile, save);
      await client.query("ALTER TABLE simwren_saves ADD CHECK (save_text <> 'blocked')");
      const pool = new Pool({ connectionString, options: "-c search_path=" + schema });
      try {
        const reopened = await createPostgresSaveStore(pool, { createTable: false });
        assert.equal(await reopened.read("Orchard", profile), undefined);
        assert.equal(await reopened.read(game, "b".repeat(64)), undefined);
        await assert.rejects(
          reopened.write(game, profile, "blocked"),
          (error: unknown) =>
            error instanceof Error &&
            error.cause instanceof Error &&
            "code" in error.cause &&
            error.cause.code === "23514",
        );
        assert.equal(await reopened.read(game, profile), save);
        let delayed: (() => Promise<{ rowCount: number }>) | undefined;
        const slow = await createPostgresSaveStore(
          {
            async query(sql, values) {
              if (!sql.startsWith("INSERT")) return client.query(sql, values);
              delayed = () => client.query(sql, values);
              throw new Error("timeout");
            },
          },
          { createTable: false },
        );
        await assert.rejects(slow.write(game, profile, "late"));
        await reopened.write(game, profile, "latest");
        assert(delayed);
        assert.equal((await delayed()).rowCount, 0);
        assert.equal(await reopened.read(game, profile), "latest");
      } finally {
        await pool.end();
      }
    } finally {
      await client.query("DROP TABLE IF EXISTS " + schema + ".simwren_saves");
      await client.query("DROP SCHEMA " + schema);
    }
  } finally {
    await client.end();
  }
});

test("hosts that start together on a new PostgreSQL schema all create their store", {
  skip: !connectionString,
}, async () => {
  const { Client } = createRequire(import.meta.url)("pg");
  const schema = `simwren_parallel_${process.pid}`;
  const clients = Array.from(
    { length: 6 },
    () => new Client({ connectionString, options: `-c search_path=${schema}` }),
  );
  const [first] = clients;
  try {
    for (const client of clients) await client.connect();
    for (let trial = 0; trial < 5; trial++) {
      await first.query(`CREATE SCHEMA ${schema}`);
      try {
        const stores = await Promise.all(clients.map(client => createPostgresSaveStore(client)));
        await Promise.all(stores.map((store, i) => store.write(game, String(i).repeat(64), save)));
      } finally {
        await first.query(`DROP SCHEMA ${schema} CASCADE`);
      }
    }
  } finally {
    await Promise.all(clients.map(client => client.end()));
  }
});

test("a PostgreSQL table copy without its sequence value still accepts new progress", {
  skip: !connectionString,
}, async () => {
  const { Client } = createRequire(import.meta.url)("pg");
  const client = new Client({ connectionString });
  // The adapter must also find a sequence whose schema name needs quotes.
  const schema = `"Simwren Copy ${process.pid}"`;
  const role = `simwren_runtime_${process.pid}`;
  const sequence = async () =>
    (await client.query("SELECT last_value::text AS value FROM simwren_saves_revision_seq")).rows[0].value;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    try {
      await client.query(`SET search_path TO ${schema}`);
      await createPostgresSaveStore(client);
      for (const revision of ["1", "50"]) {
        // As COPY or a data-only restore of this table does, insert the revision and leave the sequence.
        await client.query("TRUNCATE simwren_saves RESTART IDENTITY");
        await client.query("INSERT INTO simwren_saves VALUES ($1, $2, $3, 'old')", [game, profile, revision]);
        const store = await createPostgresSaveStore(client, { createTable: false });
        await store.write(game, profile, save);
        assert.equal(await sequence(), String(Number(revision) + 1));
        assert.equal(await store.read(game, profile), save);
      }
      // Another host can share the table, so a later start never moves the sequence back.
      await client.query("SELECT setval('simwren_saves_revision_seq', 90)");
      await createPostgresSaveStore(client);
      assert.equal(await sequence(), "91");

      await client.query(`CREATE ROLE ${role}`);
      try {
        await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
        await client.query(`GRANT SELECT, INSERT, UPDATE ON simwren_saves TO ${role}`);
        await client.query(`GRANT USAGE ON SEQUENCE simwren_saves_revision_seq TO ${role}`);
        await client.query(`SET ROLE ${role}`);
        const store = await createPostgresSaveStore(client, { createTable: false });
        await store.write(game, profile, save);
        await client.query("RESET ROLE");
        // A repaired sequence can hold its next value before the first use.
        await client.query("UPDATE simwren_saves SET revision = 150");
        await client.query("SELECT setval('simwren_saves_revision_seq', 151, false)");
        await client.query(`SET ROLE ${role}`);
        const repaired = await createPostgresSaveStore(client, { createTable: false });
        await repaired.write(game, profile, "repaired");
        assert.equal(await repaired.read(game, profile), "repaired");
        await client.query("RESET ROLE");
        await client.query("UPDATE simwren_saves SET revision = 200");
        await client.query(`SET ROLE ${role}`);
        const behind = await createPostgresSaveStore(client, { createTable: false });
        await assert.rejects(
          behind.write(game, profile, save),
          (error: unknown) =>
            error instanceof Error &&
            /simwren_saves_revision_seq is behind .* setval .* UPDATE on the sequence/.test(
              String(error.cause),
            ),
        );
        // UPDATE alone lets a role change the sequence but not read its value.
        await client.query("RESET ROLE");
        await client.query(`REVOKE USAGE ON SEQUENCE simwren_saves_revision_seq FROM ${role}`);
        await client.query(`GRANT UPDATE ON SEQUENCE simwren_saves_revision_seq TO ${role}`);
        for (const [before, after] of [
          ["190", "201"],
          ["500", "502"],
        ]) {
          await client.query("SELECT setval('simwren_saves_revision_seq', $1)", [before]);
          await client.query(`SET ROLE ${role}`);
          const raised = await createPostgresSaveStore(client, { createTable: false });
          await raised.write(game, profile, save);
          await client.query("RESET ROLE");
          assert.equal(await sequence(), after);
        }
      } finally {
        await client.query("RESET ROLE");
        await client.query(`DROP OWNED BY ${role}`);
        await client.query(`DROP ROLE ${role}`);
      }
    } finally {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});

test("a slow host that starts on a copied PostgreSQL table cannot undo the revisions of a faster one", {
  ...bounded,
  skip: !connectionString,
}, async () => {
  const { Client } = createRequire(import.meta.url)("pg");
  const schema = `simwren_race_${process.pid}`;
  // Only the slow host finds the setval below, which waits before it calls the built-in one.
  const slow = new Client({ connectionString, options: `-c search_path=${schema},${schema}_slow` });
  const fast = new Client({ connectionString, options: `-c search_path=${schema}` });
  try {
    await slow.connect();
    await fast.connect();
    await slow.query(`CREATE SCHEMA ${schema}; CREATE SCHEMA ${schema}_slow`);
    try {
      await createPostgresSaveStore(fast);
      await fast.query("TRUNCATE simwren_saves RESTART IDENTITY");
      await fast.query("INSERT INTO simwren_saves VALUES ($1, $2, 50, 'old')", [game, profile]);
      await slow.query(`CREATE FUNCTION ${schema}_slow.setval(name text, value bigint) RETURNS bigint LANGUAGE sql
        AS 'SELECT pg_sleep(1); SELECT pg_catalog.setval(name::regclass, value)'`);
      const started = createPostgresSaveStore(slow);
      for (;;) {
        const { rows } = await fast.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'",
          [slow.processID],
        );
        if (rows.length) break;
      }
      const store = await createPostgresSaveStore(fast, { createTable: false });
      await store.write(game, profile, "first");
      await started;
      await store.write(game, profile, "second");
      assert.equal(await store.read(game, profile), "second");
    } finally {
      await slow.query(`DROP SCHEMA ${schema}, ${schema}_slow CASCADE`);
    }
  } finally {
    await Promise.all([slow.end(), fast.end()]);
  }
});

test("a lost PostgreSQL reply invalidates the previous cached score", bounded, async t => {
  const writes: number[] = [];
  const store = await createPostgresSaveStore(
    {
      async query(sql, values) {
        if (sql.startsWith("SELECT setval")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval"))
          return { rows: [{ revision: String(writes.length + 1) }], rowCount: 1 };
        assert(sql.startsWith("INSERT"));
        const text = values?.[2];
        assert(text);
        writes.push(JSON.parse(text).progress.points);
        if (writes.length === 2) throw new Error("lost reply");
        return { rows: [], rowCount: 1 };
      },
    },
    { createTable: false },
  );
  const saves = tallySaves(store);
  saves.progress = (state, slot) => ({ points: (state.points[slot] ?? 0) % 2 });
  const host = createRoomHost(tally, {}, { saves });
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const { a } = await pair(await serve(t, host));
  await score(a, 2);
  await poll(() => errors.length === 1);
  await score(a, 3);
  await host.rooms.stop();
  assert.deepEqual(writes, [1, 0, 1]);
});

test("release retries newer progress after an in-flight write loses its reply", bounded, async t => {
  const writes: number[] = [];
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const store = await createPostgresSaveStore(
    {
      async query(sql, values) {
        if (sql.startsWith("SELECT setval")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval"))
          return { rows: [{ revision: String(writes.length + 1) }], rowCount: 1 };
        const text = values?.[2];
        assert(text);
        writes.push(JSON.parse(text).progress.points);
        if (writes.length === 1) {
          await gate;
          throw new Error("lost reply");
        }
        return { rows: [], rowCount: 1 };
      },
    },
    { createTable: false },
  );
  t.mock.method(console, "error", () => {});
  const host = createRoomHost(tally, {}, { saves: tallySaves(store) });
  const { a } = await pair(await serve(t, host));
  await score(a, 2);
  const stopped = host.rooms.stop();
  release();
  await stopped;
  assert.deepEqual(writes, [1, 2]);
});
