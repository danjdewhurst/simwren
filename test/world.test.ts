import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openWorld, WorldConflict, type WorldRules } from "../src/server/index.ts";

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "simwren-world-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const rules: WorldRules<number, number> = {
  schema: 1,
  initial: () => 0,
  acceptsState: count,
  acceptsChange: count,
  apply: (state, n) => state + n,
};
function file(dir: string, key: string) {
  return join(dir, "garden", key.repeat(64) + ".json");
}

test("players rejoin a shared garden with stable plot IDs and no offline ticks", async t => {
  const dir = await setup(t);
  function run(...names: string[]) {
    return JSON.parse(
      execFileSync(process.execPath, ["examples/shared-world/run.ts", dir, ...names], { encoding: "utf8" }),
    );
  }
  run("ana", "bo");
  assert.deepEqual(run("ana").state, {
    tick: 3,
    plots: [
      { id: "plot/ana", fruit: 2 },
      { id: "plot/bo", fruit: 1 },
    ],
  });
});

test("process death after commit but before acknowledgement cannot duplicate a mutation", async t => {
  const dir = await setup(t);
  execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    `
    import {openWorld} from "./src/server/index.ts";
    const world=await openWorld(process.argv[1],"garden",{schema:1,initial:()=>0,acceptsState:Number.isInteger,acceptsChange:Number.isInteger,apply:(s,n)=>s+n});
    await world.commit(0,4);
    process.exit(0);
  `,
    dir,
  ]);
  const world = await openWorld(dir, "garden", rules);
  await assert.rejects(world.commit(0, 4), error => error instanceof WorldConflict && error.code === "stale");
  assert.equal(world.snapshot().state, 4);
  await assert.rejects(openWorld(dir, "garden", rules), /Another host/);
  const first = world.commit(1, 2);
  await assert.rejects(world.commit(1, 3), /busy/);
  assert.throws(() => world.close(), /Await/);
  assert.equal((await first).state, 6);
  await world.close();
  await assert.rejects(world.commit(2, 1), /closed/);
});

test("failed journal rename leaves an orphan checkpoint and the prior revision", async t => {
  const dir = await setup(t);
  const world = await openWorld(dir, "garden", rules);
  await world.commit(0, 3);
  const journal = file(dir, "0");
  await rename(journal, journal + ".old");
  await mkdir(journal);
  await assert.rejects(world.commit(1, 5), /rename/);
  const orphan = JSON.parse(await readFile(file(dir, "1"), "utf8"));
  assert.equal(orphan.revision, 2);
  assert.equal(orphan.state, 8);
  assert.equal(world.snapshot().state, 3);
  await world.close();
  await rm(journal, { recursive: true });
  await assert.rejects(openWorld(dir, "garden", rules), /Missing world journal/);
  await rename(journal + ".old", journal);
  const reopened = await openWorld(dir, "garden", rules);
  assert.equal((await reopened.commit(1, 5)).state, 8);
  await reopened.close();
});

test("recover latest checkpoint from bounded history, roll back and fence old retries", async t => {
  const dir = await setup(t);
  const world = await openWorld(dir, "garden", rules);
  await assert.rejects(world.commit(0, -1), /rejected/);
  for (let i = 0; i < 34; i++) await world.commit(i, 1);
  await world.close();
  const latest = file(dir, "1");
  await writeFile(latest, "{");
  const recovered = await openWorld(dir, "garden", rules);
  assert.deepEqual(recovered.snapshot(), { revision: 34, state: 34, undoDepth: 2 });
  assert.equal(JSON.parse(await readFile(latest, "utf8")).state, 34);
  await recovered.rollback(34);
  await recovered.close();
  const reopened = await openWorld(dir, "garden", rules);
  assert.deepEqual(reopened.snapshot(), { revision: 35, state: 33, undoDepth: 1 });
  await assert.rejects(reopened.commit(33, 1), /stale/);
  await reopened.rollback(35);
  await assert.rejects(reopened.rollback(36), /No world change/);
  await reopened.close();
});

test("migration validates before publication and refuses downgrades or corrupt authority", async t => {
  const dir = await setup(t);
  const world = await openWorld(dir, "garden", rules);
  await world.commit(0, 7);
  await world.close();
  const journal = file(dir, "0");
  const original = await readFile(journal);
  await assert.rejects(openWorld(dir, "garden", { ...rules, schema: 2 }), /compatible/);
  await assert.rejects(openWorld(dir, "garden", { ...rules, schema: 2, migrate: () => -1 }), /rejected/);
  assert.deepEqual(await readFile(journal), original);
  const upgraded = await openWorld(dir, "garden", {
    ...rules,
    schema: 2,
    migrate: (version, value) => {
      assert.equal(version, 1);
      assert.equal(value, 7);
      return 70;
    },
  });
  assert.deepEqual(upgraded.snapshot(), { revision: 2, state: 70, undoDepth: 0 });
  await upgraded.close();
  await assert.rejects(openWorld(dir, "garden", rules), /compatible/);
  const current = await openWorld(dir, "garden", { ...rules, schema: 2 });
  assert.equal(current.snapshot().state, 70);
  await current.close();
  const damaged = JSON.parse(await readFile(journal, "utf8"));
  damaged.data.base = 100;
  await writeFile(journal, JSON.stringify(damaged));
  await assert.rejects(openWorld(dir, "garden", rules), /verified world journal/);
});

test("an oversized change and external edits cannot alter committed state", async t => {
  const dir = await setup(t);
  type State = { names: string[] };
  const names: WorldRules<State, string> = {
    schema: 1,
    initial: () => ({ names: [] }),
    acceptsState: (v): v is State =>
      !!v &&
      typeof v === "object" &&
      "names" in v &&
      Array.isArray(v.names) &&
      v.names.every(n => typeof n === "string"),
    acceptsChange: (v): v is string => typeof v === "string",
    apply: (s, n) => ({ names: [...s.names, n] }),
  };
  const world = await openWorld(dir, "garden", names);
  const result = await world.commit(0, "ana");
  result.state.names.push("other");
  await assert.rejects(world.commit(1, "x".repeat(1024 * 1024)), /1 MiB/);
  assert.deepEqual(world.snapshot().state.names, ["ana"]);
  await world.close();
  const reopened = await openWorld(dir, "garden", names);
  assert.equal(reopened.snapshot().revision, 1);
  await reopened.close();
});

test("recovery refuses divergent replay and requires old rules before migration", async t => {
  const dir = await setup(t);
  const world = await openWorld(dir, "garden", rules);
  await world.commit(0, 1);
  await world.close();
  const latest = file(dir, "2");
  const raw = JSON.parse(await readFile(latest, "utf8"));
  await writeFile(latest, JSON.stringify({ ...raw, state: 999 }));
  await assert.rejects(
    openWorld(dir, "garden", { ...rules, schema: 2, migrate: () => 10 }),
    /previous rules/,
  );
  await assert.rejects(openWorld(dir, "garden", { ...rules, apply: () => 10 }), /replay differs/);
  const repaired = await openWorld(dir, "garden", rules);
  assert.equal(repaired.snapshot().state, 1);
  await repaired.close();
});

test("a future journal format stays untouched even with a valid checksum", async t => {
  const dir = await setup(t);
  const world = await openWorld(dir, "garden", rules);
  await world.close();
  const journal = file(dir, "0");
  const { data } = JSON.parse(await readFile(journal, "utf8"));
  data.version = 2;
  const checksum = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const future = JSON.stringify({ data, checksum });
  await writeFile(journal, future);
  await assert.rejects(openWorld(dir, "garden", rules), { code: "unsupported" });
  assert.equal(await readFile(journal, "utf8"), future);
});

test("a failed checkpoint rename leaves the journal and committed world intact", async t => {
  const dir = await setup(t);
  const world = await openWorld(dir, "garden", rules);
  const before = await readFile(file(dir, "0"));
  await mkdir(file(dir, "2"));
  await assert.rejects(world.commit(0, 4), /rename/);
  assert.deepEqual(await readFile(file(dir, "0")), before);
  await world.close();
  const reopened = await openWorld(dir, "garden", rules);
  assert.deepEqual(reopened.snapshot(), { revision: 0, state: 0, undoDepth: 0 });
  await reopened.close();
});

test("journal-only overflow cannot publish a small checkpoint", async t => {
  const dir = await setup(t);
  const compact: WorldRules<number, string> = {
    ...rules,
    acceptsChange: (v): v is string => typeof v === "string",
    apply: s => s + 1,
  };
  const world = await openWorld(dir, "garden", compact);
  await assert.rejects(world.commit(0, "x".repeat(1024 * 1024)), /1 MiB/);
  assert.equal(JSON.parse(await readFile(file(dir, "2"), "utf8")).state, 1);
  await world.close();
  const reopened = await openWorld(dir, "garden", compact);
  assert.equal(reopened.snapshot().revision, 0);
  assert.equal(reopened.snapshot().state, 0);
  await reopened.close();
});

test("large changes start a new history before the journal outgrows its file", async t => {
  const dir = await setup(t);
  type State = { at: number; chunk: string };
  const chunks: WorldRules<State, string> = {
    schema: 1,
    initial: () => ({ at: 0, chunk: "" }),
    acceptsState: (v): v is State => !!v && typeof v === "object" && "chunk" in v,
    acceptsChange: (v): v is string => typeof v === "string",
    apply: ({ at }, chunk) => ({ at: at + 1, chunk }),
  };
  const chunk = (at: number) => String(at).padEnd(40 * 1024, "x");
  let world = await openWorld(dir, "garden", chunks);
  let shortened = false;
  for (let at = 1; at <= 40; at++) {
    const { undoDepth } = await world.commit(at - 1, chunk(at));
    shortened ||= at < 32 && undoDepth < at;
  }
  assert(shortened);
  const { undoDepth } = world.snapshot();
  assert(undoDepth > 1 && undoDepth < 32);
  await world.rollback(40);
  await world.close();
  // The shorter history also replays from its new base.
  await rm(file(dir, "2"));
  world = await openWorld(dir, "garden", chunks);
  assert.deepEqual(world.snapshot(), {
    revision: 41,
    state: { at: 39, chunk: chunk(39) },
    undoDepth: undoDepth - 1,
  });
  // A change that never fits still fails.
  await assert.rejects(world.commit(41, "x".repeat(1024 * 1024)), /1 MiB/);
  assert.equal(world.snapshot().undoDepth, undoDepth - 1);
  await world.close();
});

test("a rollback lets the host work between the changes that it replays", async t => {
  const dir = await setup(t);
  let applied = 0;
  const world = await openWorld(dir, "garden", {
    ...rules,
    apply: (state, n) => {
      applied++;
      return state + n;
    },
  });
  for (let i = 0; i < 9; i++) await world.commit(i, 1);
  applied = 0;
  let longest = 0;
  let before = 0;
  // A match tick on this host also waits for the event loop.
  const probe = () => {
    longest = Math.max(longest, applied - before);
    before = applied;
    if (applied < 8) setImmediate(probe);
  };
  setImmediate(probe);
  const rolling = world.rollback(9);
  await assert.rejects(world.commit(9, 1), /busy/);
  assert.equal(world.snapshot().state, 9);
  assert.equal((await rolling).state, 8);
  assert.equal(applied, 8);
  assert(longest <= 2, `${longest} changes without a break`);
  await world.close();
});

test("world predicates check only fields that survive JSON storage", async t => {
  const dir = await setup(t);
  type Player = { id: string };
  const accepts = (v: unknown): v is Player => !!v && typeof v === "object" && "id" in v && v.id === "ana";
  const hidden = Object.defineProperty({} as Player, "id", { value: "ana" });
  const players: WorldRules<Player, Player> = {
    schema: 1,
    initial: () => hidden,
    acceptsState: accepts,
    acceptsChange: accepts,
    apply: s => s,
  };
  await assert.rejects(openWorld(dir, "garden", players), /rejected world state/);
  players.initial = () => ({ id: "ana" });
  const world = await openWorld(dir, "garden", players);
  await assert.rejects(world.commit(0, hidden), /rejected world change/);
  assert.equal(world.snapshot().revision, 0);
  await world.close();
  const resumed = await openWorld(dir, "garden", players);
  assert.deepEqual(resumed.snapshot().state, { id: "ana" });
  await resumed.close();
});

test("a checkpoint must fit the journal nesting budget before compaction", async t => {
  const dir = await setup(t);
  const nested: WorldRules<unknown, number> = {
    ...rules,
    acceptsState: (_): _ is unknown => true,
    apply: (_, depth) => Array.from({ length: depth }).reduce<unknown>(s => [s], 0),
  };
  const world = await openWorld(dir, "garden", nested);
  await assert.rejects(world.commit(0, 127), /nesting/);
  await world.commit(0, 126);
  await world.close();
  const resumed = await openWorld(dir, "garden", nested);
  assert.equal(resumed.snapshot().revision, 1);
  await resumed.close();
});
