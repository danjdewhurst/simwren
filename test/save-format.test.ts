import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { upgradeSave } from "../src/server/index.ts";
import {
  createLocalSaveStore,
  createProfileKey,
  decodeSave,
  encodeSave,
  profileId,
  SaveError,
  type SaveStore,
} from "../src/server/saves.ts";
import { tallySaves } from "./save-game.ts";
import { bounded, directory } from "./save-fixtures.ts";
import { pair, score } from "./save-peers.ts";
import { hostProcess } from "./save-process.ts";

const accepts = tallySaves(createLocalSaveStore("unused")).accepts;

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
  const path = directory();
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
