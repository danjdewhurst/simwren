import assert from "node:assert/strict";
import { test } from "node:test";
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
} from "../src/level.ts";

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
