import assert from "node:assert/strict";
import test from "node:test";
import { game, rpg, saves } from "../examples/rpg/game.ts";
import { runCamp } from "../examples/rpg/run.ts";
import { acceptsCommand } from "../src/game.ts";
import { createRpg, type RpgRules } from "../src/rpg.ts";
import { replayTrace } from "../src/testing/index.ts";

function required<T>(value: T | undefined | null): T {
  assert.ok(value != null);
  return value;
}

test("the host rejects forged costs, rewards, unknown IDs and unavailable skills", () => {
  const start = game.initial();
  for (const input of [
    { kind: "grant", id: "peak" },
    { kind: "use", id: "train", cost: 0 },
    { kind: "unlock", id: "blade" },
    { kind: "use", id: "parry" },
    { kind: "use", id: "constructor" },
    null,
  ]) {
    assert.equal(acceptsCommand(game, start, 0, input), false);
  }
  const train = { kind: "use", id: "train" } as const;
  assert.equal(acceptsCommand(game, start, 1, train), false);
  const trained = game.step(start, [train]);
  assert.equal(rpg.step(trained, train), null);
  assert.equal(rpg.grant(trained, "trial"), null);
  assert.equal(rpg.grant(trained, "unknown"), null);
  assert.deepEqual(game.step(game.step(trained, [null]), [train]).rewards, ["trial"]);
  assert.deepEqual(start, game.initial());
});

test("skills spend once, require prior unlocks and gate energy and cooldowns", () => {
  const level3 = required(rpg.grant(required(rpg.grant(game.initial(), "peak")), "arrival"));
  const ready = required(rpg.grant(level3, "trial"));
  const counter = { kind: "unlock", id: "counter" } as const;
  const shield = { kind: "unlock", id: "shield" } as const;
  const parry = { kind: "use", id: "parry" } as const;
  assert.equal(rpg.step(ready, counter), null);
  const guarded = required(rpg.step(ready, shield));
  assert.equal(rpg.step(guarded, shield), null);
  const built = required(rpg.step(guarded, counter));
  assert.deepEqual(rpg.stats(built), { xp: 30, level: 3, points: 0, attributes: { power: 4, guard: 5 } });
  assert.equal(rpg.step(built, { kind: "unlock", id: "blade" }), null);
  const used = required(rpg.step(built, parry));
  assert.equal(used.energy, 3);
  assert.equal(saves.accepts(JSON.parse(JSON.stringify(used))), true);
  const wait = required(rpg.step(used, null));
  assert.equal(rpg.step(wait, parry), null);
  const empty = required(rpg.step(required(rpg.step(wait, null)), parry));
  assert.equal(empty.energy, 0);
  assert.equal(rpg.step(required(rpg.step(required(rpg.step(empty, null)), null)), parry), null);
});

test("restore refuses incompatible, duplicate or impossible progress", () => {
  const c = required(rpg.grant(game.initial(), "peak"));
  for (const patch of [
    { revision: "old" },
    { points: 9 },
    { rewards: ["peak", "peak"] },
    { rewards: ["unknown"] },
    { skills: ["shield", "shield"] },
    { skills: ["counter"] },
    { skills: ["blade", "shield"] },
    { energy: 7 },
    { cooldowns: { train: 1 } },
    { energy: 2, cooldowns: { parry: 1 } },
    { energy: 2, cooldowns: { train: 2 } },
  ]) {
    assert.equal(saves.accepts({ ...c, ...patch }), false, JSON.stringify(patch));
  }
});

test("compile checks cycles, references and integer bounds", () => {
  const rules: RpgRules = {
    revision: "v1",
    attributes: {},
    thresholds: [2],
    energy: 1,
    rewards: {},
    skills: { a: { cost: 1, requires: ["b"] }, b: { cost: 1, requires: ["a"] } },
    abilities: {},
  };
  assert.throws(() => createRpg(rules), /cyclic/);
  assert.throws(() => createRpg({ ...rules, skills: { a: { cost: 1, requires: ["b"] } } }), /prerequisite/);
  assert.throws(() => createRpg({ ...rules, thresholds: [1, 1] }), /thresholds/);
  assert.throws(
    () => createRpg({ ...rules, skills: {}, abilities: { fire: { cost: -1, cooldown: 0 } } }),
    /ability/,
  );
  assert.throws(
    () => createRpg({ ...rules, skills: { a: { cost: 1, modifiers: { missing: 2 } } } }),
    /modifier/,
  );
});

test("two restored traces share a level-up and diverge on the skill choice", () => {
  const branches = runCamp();
  assert.deepEqual(
    branches.map(b => b.stats.attributes),
    [
      { power: 5, guard: 2 },
      { power: 2, guard: 5 },
    ],
  );
  for (const { trace, replay, stats } of branches) {
    assert.ok(replay.ok && replay.restored && replay.ticks === 2);
    assert.equal(rpg.stats(trace.initialState).xp, 4);
    assert.equal(rpg.stats(required(trace.steps[0]).expectedState).points, 1);
    assert.equal(stats.level, 2);
    assert.equal(stats.points, 0);
    const changed = structuredClone(trace);
    required(changed.steps[1]).expectedState.energy = 0;
    assert.equal(replayTrace(game, changed, "camp-1").ok, false);
  }
});
