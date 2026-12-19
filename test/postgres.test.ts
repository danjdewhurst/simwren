import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createPostgresSaveStore } from "../src/server/postgres.ts";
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
      return { rows: calls.length === 4 ? [{ save_text: save }] : [], rowCount: 1 };
    },
  });
  assert.equal(await store.read(game, profile), undefined);
  await store.write(game, profile, save);
  assert.equal(await store.read(game, profile), save);
  assert.deepEqual(calls, [[], [game, profile], [game, profile, save], [game, profile]]);
});

test("PostgreSQL refuses invalid keys, oversized text and corrupt rows", async () => {
  const oversized = "é".repeat(maxSaveBytes / 2 + 1);
  let calls = 0;
  const store = await createPostgresSaveStore({
    async query() {
      calls++;
      return { rows: [{ save_text: calls === 2 ? oversized : null }], rowCount: 0 };
    },
  });
  await assert.rejects(store.read("../", profile), RangeError);
  await assert.rejects(store.write(game, "secret", save), RangeError);
  await assert.rejects(store.write(game, profile, oversized), { code: "size" });
  assert.equal(calls, 1);
  await assert.rejects(store.read(game, profile), { code: "size" });
  await assert.rejects(store.read(game, profile), { code: "corrupt" });
  await assert.rejects(store.write(game, profile, save), /did not save/);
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
  await assert.rejects(store.write(game, profile, save), failure);
});

const connectionString = process.env.SIMWREN_TEST_POSTGRES_URL;
test("PostgreSQL isolates profiles and retains the last save after a rejected replacement", {
  skip: !connectionString,
}, async () => {
  const { Client } = createRequire(import.meta.url)("pg");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA simwren_test_${process.pid}`);
    await client.query(`SET LOCAL search_path TO simwren_test_${process.pid}`);
    const store = await createPostgresSaveStore(client);
    await store.write(game, profile, "old");
    await store.write(game, profile, save);
    const reopened = await createPostgresSaveStore(client);
    assert.equal(await reopened.read("Orchard", profile), undefined);
    assert.equal(await reopened.read(game, "b".repeat(64)), undefined);
    await client.query("ALTER TABLE simwren_saves ADD CHECK (save_text <> 'blocked')");
    await client.query("SAVEPOINT before_write");
    await assert.rejects(reopened.write(game, profile, "blocked"), { code: "23514" });
    await client.query("ROLLBACK TO before_write");
    assert.equal(await reopened.read(game, profile), save);
  } finally {
    await client.end(); // Disconnect rolls back the test schema and its data.
  }
});
