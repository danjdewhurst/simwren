import assert from "node:assert/strict";
import { test } from "node:test";
import { type Game, simulate } from "../src/game.ts";
import {
  addEntity,
  enterLevel,
  type Level,
  LevelError,
  parseLevel,
  parseLevels,
  sceneTracker,
  solid,
  spawnedId,
  tileAt,
  type World,
} from "../src/level.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

function source() {
  return {
    format: "simwren-level",
    version: 1,
    id: "yard",
    legend: { "#": { name: "wall", solid: true }, ".": { name: "floor" } },
    tiles: ["#####", "#...#", "#####"],
    spawns: [
      { id: "coin", kind: "coin", x: 2, y: 1, data: { value: 3 } },
      { id: "door", kind: "door", x: 3, y: 1 },
    ],
  };
}

function rejects(change: (data: ReturnType<typeof source>) => unknown, code: string, path: string) {
  const data = source();
  const result = change(data);
  const changed = result === undefined ? data : result;
  assert.throws(
    () => parseLevel(changed),
    (error: unknown) => error instanceof LevelError && error.code === code && error.path === path,
    `${code} at ${path}`,
  );
}

test("a valid level parses into a frozen copy and leaves the source unchanged", () => {
  const data = source();
  const before = structuredClone(data);
  const level = parseLevel(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(data, before);
  assert(Object.isFrozen(level) && Object.isFrozen(level.tiles) && Object.isFrozen(level.spawns[0]?.data));
  assert.equal(tileAt(level, 2, 1)?.name, "floor");
  assert.equal(tileAt(level, 0, 0)?.solid, true);
  assert.equal(solid(level, 2, 1), false);
  assert.equal(solid(level, 0, 1), true);
  for (const [x, y] of [
    [-1, 0],
    [5, 0],
    [0, 3],
    [1.5, 1],
    [Number.NaN, 1],
  ]) {
    assert.equal(tileAt(level, x as number, y as number), null);
    assert.equal(solid(level, x as number, y as number), true);
  }
  (data.spawns[0] as { data: { value: number } }).data.value = 9;
  assert.deepEqual(level.spawns[0]?.data, { value: 3 });
});

test("invalid tile references, shapes and spawns fail with a path and code", () => {
  rejects(() => null, "format", "$");
  rejects(data => ({ ...data, format: "other" }), "format", "$.format");
  rejects(data => ({ ...data, version: 2 }), "version", "$.version");
  rejects(data => ({ ...data, id: "no spaces" }), "format", "$.id");
  rejects(data => ({ ...data, legend: { ab: { name: "x" } } }), "format", '$.legend["ab"]');
  rejects(
    data => ({ ...data, legend: { ...data.legend, "~": { name: "water", solid: "yes" } } }),
    "format",
    '$.legend["~"].solid',
  );
  rejects(data => ({ ...data, tiles: [] }), "format", "$.tiles");
  rejects(data => ({ ...data, tiles: ["#####", "#..#", "#####"] }), "format", "$.tiles[1]");
  for (const width of [0, 1025])
    assert.throws(() => parseLevel({ ...source(), tiles: ["#".repeat(width)] }), /Expected 1–1024 tiles/);
  for (const width of [0, 1025])
    assert.throws(() => parseLevel({ ...source(), tiles: ["###", "#".repeat(width)] }), /Expected 3 tiles/);
  assert.equal(parseLevel({ ...source(), tiles: ["#".repeat(1024)], spawns: [] }).tiles[0]?.length, 1024);
  rejects(data => ({ ...data, tiles: ["#####", "#.~.#", "#####"] }), "tile", "$.tiles[1][2]");
  rejects(data => ({ ...data, tiles: ["#####", "#..é#", "#####"] }), "tile", "$.tiles[1][3]");
  rejects(
    data => ({ ...data, spawns: [data.spawns[0], { ...data.spawns[1], id: "coin" }] }),
    "duplicate",
    "$.spawns[1].id",
  );
  rejects(data => ({ ...data, spawns: [{ ...data.spawns[0], x: 5 }] }), "bounds", "$.spawns[0]");
  rejects(data => ({ ...data, spawns: [{ ...data.spawns[0], y: -1 }] }), "bounds", "$.spawns[0]");
  rejects(data => ({ ...data, spawns: [{ ...data.spawns[0], kind: "" }] }), "format", "$.spawns[0].kind");
  rejects(
    data => ({ ...data, spawns: [{ ...data.spawns[0], data: { at: new Date(0) } }] }),
    "format",
    "$.spawns[0].data",
  );
  rejects(
    data => ({ ...data, spawns: [{ ...data.spawns[0], data: Number.POSITIVE_INFINITY }] }),
    "format",
    "$.spawns[0].data",
  );
});

test("a level set rejects duplicate level IDs and reports the failing entry", () => {
  assert.throws(() => parseLevels([source(), source()]), { code: "duplicate", path: "$[1].id" });
  assert.throws(() => parseLevels([source(), { ...source(), id: "b", tiles: ["#?#"] }]), {
    code: "tile",
    path: "$[1].tiles[0][1]",
    message: 'Unknown tile "?" at $[1].tiles[0][1]',
  });
});

test("entering a level carries entities first and creates spawns with stable IDs", () => {
  const levels = parseLevels([source()]);
  const level = levels.get("yard") as Level;
  const hero = { id: "hero", kind: "hero", x: 1, y: 1, data: { hp: 2 } };
  const world = enterLevel(levels, "yard", 4, { carry: [hero] });
  assert.deepEqual(world, {
    level: "yard",
    serial: 4,
    entities: [
      hero,
      { id: "yard/coin", kind: "coin", x: 2, y: 1, data: { value: 3 } },
      { id: "yard/door", kind: "door", x: 3, y: 1 },
    ],
  });
  assert.equal(spawnedId(level, level.spawns[0] as (typeof level.spawns)[number]), "yard/coin");
  assert.notEqual(world.entities[0], hero);
  assert.deepEqual(enterLevel(levels, "yard", 4, { carry: [hero] }), world);
  const skipped = enterLevel(levels, "yard", 0, { skipKinds: ["door"], removed: ["yard/coin"] });
  assert.deepEqual(skipped.entities, []);
});

test("a failed transition throws before it returns any part of a world", () => {
  const levels = parseLevels([source()]);
  const twin = { id: "yard/coin", kind: "hero", x: 1, y: 1 };
  const carry = [twin];
  const frozen = structuredClone(carry);
  assert.throws(() => enterLevel(levels, "yard", 0, { carry }), {
    code: "duplicate",
    path: "$.entities[1].id",
  });
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [twin, twin], removed: ["yard/coin"] }), {
    code: "duplicate",
  });
  assert.throws(() => enterLevel(levels, "nowhere", 0), { code: "level" });
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [{ id: "h", kind: "h", x: 0, y: 0 }] }), {
    code: "bounds",
    path: "$.carry[0]",
  });
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [{ id: "h", kind: "h", x: 9, y: 1 }] }), {
    code: "bounds",
  });
  assert.deepEqual(carry, frozen);
});

test("runtime entities get repeatable IDs from the world serial", () => {
  const levels = parseLevels([source()]);
  const start = enterLevel(levels, "yard", 0);
  const before = structuredClone(start);
  const one = addEntity(start, { kind: "spark", x: 1, y: 1 });
  const two = addEntity(one, { kind: "spark", x: 2, y: 1 });
  assert.deepEqual(start, before);
  assert.deepEqual(
    two.entities.slice(-2).map(entity => entity.id),
    ["spark#0", "spark#1"],
  );
  assert.equal(two.serial, 2);
  assert.deepEqual(
    addEntity(addEntity(start, { kind: "spark", x: 1, y: 1 }), { kind: "spark", x: 2, y: 1 }),
    two,
  );
  assert.throws(() => addEntity({ ...start, serial: -1 }, { kind: "spark", x: 1, y: 1 }), { code: "format" });
  const clash = {
    ...start,
    entities: [...start.entities, { id: "spark#2", kind: "spark", x: 1, y: 1 }],
    serial: 2,
  };
  assert.throws(() => addEntity(clash, { kind: "spark", x: 1, y: 1 }), { code: "duplicate" });
});

test("the scene tracker leaves the previous scene before it enters the next one", () => {
  const calls: string[] = [];
  const scenes = sceneTracker({
    enter: level => calls.push(`enter ${level}`),
    leave: level => calls.push(`leave ${level}`),
  });
  scenes.end();
  scenes.show("a");
  scenes.show("a");
  scenes.show("b");
  assert.equal(scenes.current, "b");
  scenes.end();
  scenes.end();
  assert.equal(scenes.current, null);
  assert.deepEqual(calls, ["enter a", "leave a", "enter b", "leave b"]);
});

test("other malformed level fields fail with a path and code", () => {
  const deep: Record<string, unknown> = {};
  let cursor = deep;
  for (let i = 0; i < 40; i++) cursor = cursor.next = {} as Record<string, unknown>;
  rejects(data => ({ ...data, legend: [] }), "format", "$.legend");
  rejects(data => ({ ...data, legend: { ...data.legend, "~": {} } }), "format", '$.legend["~"]');
  rejects(data => ({ ...data, tiles: ["#####", 7, "#####"] }), "format", "$.tiles[1]");
  rejects(data => ({ ...data, tiles: Array.from({ length: 1025 }, () => "#") }), "format", "$.tiles");
  rejects(data => ({ ...data, tiles: ["#".repeat(1025)] }), "format", "$.tiles[0]");
  // biome-ignore lint/suspicious/noSparseArray: a hole must not pass as a missing row
  rejects(data => ({ ...data, tiles: ["#####", , "#####"] }), "format", "$.tiles[1]");
  rejects(data => ({ ...data, spawns: {} }), "format", "$.spawns");
  rejects(data => ({ ...data, spawns: ["coin"] }), "format", "$.spawns[0]");
  // biome-ignore lint/suspicious/noSparseArray: a hole must not pass as a missing spawn
  rejects(data => ({ ...data, spawns: [, data.spawns[0]] }), "format", "$.spawns[0]");
  rejects(data => ({ ...data, spawns: [{ ...data.spawns[0], id: "a/b" }] }), "format", "$.spawns[0].id");
  rejects(data => ({ ...data, spawns: [{ ...data.spawns[0], x: 1.5 }] }), "bounds", "$.spawns[0]");
  rejects(data => ({ ...data, spawns: [{ ...data.spawns[0], data: deep }] }), "format", "$.spawns[0].data");
  rejects(
    data => ({ ...data, spawns: [{ ...data.spawns[0], data: { v: -0 } }] }),
    "format",
    "$.spawns[0].data",
  );
  assert.throws(() => parseLevels("yard" as unknown as unknown[]), { code: "format", path: "$" });
});

test("a spawn at -0 becomes 0 so its position survives JSON", () => {
  const level = parseLevel({ ...source(), spawns: [{ id: "edge", kind: "coin", x: -0, y: 1 }] });
  assert(Object.is(level.spawns[0]?.x, 0));
});

test("entering a level checks the serial and copies only JSON-compatible carried entities", () => {
  const levels = parseLevels([source()]);
  for (const serial of [-1, 1.5, Number.NaN]) {
    assert.throws(() => enterLevel(levels, "yard", serial), { code: "format", path: "$.serial" });
  }
  const at = (data: unknown) => [{ id: "h", kind: "h", x: 1, y: 1, data } as never];
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: at(new Date(0)) }), {
    code: "format",
    path: "$.carry[0].data",
  });
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [{ id: "", kind: "h", x: 1, y: 1 }] }), {
    code: "format",
    path: "$.carry[0].id",
  });
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [{ id: "h", kind: "h", x: 1.5, y: 1 }] }), {
    code: "format",
  });
  const world = enterLevel(levels, "yard", 0, { carry: [{ id: "h", kind: "h", x: 1, y: 1 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(world)), world);
  const added = addEntity(world, { kind: "spark", x: 2, y: 1 });
  assert.throws(() => addEntity(world, { kind: "spark", x: 2, y: 1, data: { at: Number.NaN } }), {
    code: "format",
    path: "$.entity.data",
  });
  assert.throws(() => addEntity(world, { kind: "", x: 2, y: 1 }), { code: "format" });
  // A runtime ID survives a transition when the game carries it.
  const carried = enterLevel(levels, "yard", added.serial, {
    carry: added.entities.filter(e => e.kind !== "coin" && e.kind !== "door"),
  });
  assert.deepEqual(
    carried.entities.map(entity => entity.id),
    ["h", "spark#0", "yard/coin", "yard/door"],
  );
  assert.equal(carried.serial, 1);
});

test("a failed scene handler runs again on the next snapshot", () => {
  const calls: string[] = [];
  let fail = true;
  const scenes = sceneTracker({
    enter(level) {
      calls.push(`enter ${level}`);
      if (fail) throw new Error("not ready");
    },
  });
  assert.throws(() => scenes.show("a"), /not ready/);
  assert.equal(scenes.current, null);
  fail = false;
  scenes.show("a");
  assert.equal(scenes.current, "a");
  assert.deepEqual(calls, ["enter a", "enter a"]);
});

test("carried and added entities keep extra JSON fields and reject holes and -0", () => {
  const levels = parseLevels([source()]);
  const hero = { id: "h", kind: "hero", x: 1, y: 1, hp: 5, facing: "left" };
  const world = enterLevel(levels, "yard", 0, { carry: [hero] });
  assert.deepEqual(world.entities[0], hero);
  assert.notEqual(world.entities[0], hero);
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [{ ...hero, hp: Number.NaN }] }), {
    code: "format",
    path: "$.carry[0].hp",
  });
  // biome-ignore lint/suspicious/noSparseArray: JSON turns a hole into null
  const sparse = [1, , 2] as unknown as number[];
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: [{ ...hero, data: sparse }] }), {
    code: "format",
    path: "$.carry[0].data",
  });
  // biome-ignore lint/suspicious/noSparseArray: a hole in carry must fail with a path
  const holes = [, hero] as unknown as (typeof hero)[];
  assert.throws(() => enterLevel(levels, "yard", 0, { carry: holes }), {
    code: "format",
    path: "$.carry[0]",
  });
  assert.throws(() => addEntity(world, { kind: "spark", x: 1, y: 1, data: { v: -0 } }), {
    code: "format",
    path: "$.entity.data",
  });
  const added = addEntity(world, { kind: "spark", x: -0, y: 1, data: { v: 1 } });
  assert.deepEqual(added.entities.at(-1), { id: "spark#0", kind: "spark", x: 0, y: 1, data: { v: 1 } });
  assert(Object.is(added.entities.at(-1)?.x, 0));
});

test("an undefined field is absent from the new world, so a trace records and replays it", () => {
  const levels = parseLevels([source()]);
  const hero = { id: "h", kind: "hero", x: 1, y: 1, hp: 5, item: undefined };
  const spark = { kind: "spark", x: 2, y: 1, facing: undefined, data: undefined };
  const build = () => addEntity(enterLevel(levels, "yard", 0, { carry: [hero] }), spark);
  const world = build();
  // deepEqual here is strict: a key with the value undefined fails.
  assert.deepEqual(world.entities[0], { id: "h", kind: "hero", x: 1, y: 1, hp: 5 });
  assert.deepEqual(world.entities.at(-1), { id: "spark#0", kind: "spark", x: 2, y: 1 });
  // Other fields keep their order.
  const mixed = { a: undefined, kind: "spark", b: 1, x: 2, c: undefined, y: 1, d: 2 };
  assert.deepEqual(Object.keys(addEntity(world, mixed).entities.at(-1) ?? {}), [
    "kind",
    "b",
    "x",
    "y",
    "d",
    "id",
  ]);
  // The inputs keep their fields.
  assert("item" in hero && "facing" in spark && "data" in spark);
  // Undefined inside nested data still fails.
  const nested = { ...spark, data: { at: undefined } } as unknown as typeof spark;
  assert.throws(() => addEntity(world, nested), { code: "format", path: "$.entity.data" });

  const game: Game<World, number> = {
    slots: 1,
    tickMs: 100,
    initial: () => enterLevel(levels, "yard", 0),
    accepts: (value): value is number => typeof value === "number",
    step: build,
  };
  const recorder = createTraceRecorder<World>("yard", "r1", game.initial());
  recorder.record([null], simulate(game, [[null]]));
  assert.deepEqual(replayTrace(game, recorder.snapshot(), "r1"), {
    ok: true,
    ticks: 1,
    recordedRulesRevision: "r1",
    rulesRevision: "r1",
  });
});

test("a failed leave handler runs again when the scene changes", () => {
  const calls: string[] = [];
  let fail = true;
  const scenes = sceneTracker({
    enter: level => calls.push(`enter ${level}`),
    leave(level) {
      calls.push(`leave ${level}`);
      if (fail) throw new Error("busy");
    },
  });
  scenes.show("a");
  assert.throws(() => scenes.show("b"), /busy/);
  assert.equal(scenes.current, "a");
  fail = false;
  scenes.show("b");
  assert.deepEqual(calls, ["enter a", "leave a", "leave a", "enter b"]);
});
