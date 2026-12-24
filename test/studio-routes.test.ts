import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGame } from "../examples/studio/game.ts";
import { analyseRoutes } from "../examples/studio/routes.ts";
import { sample } from "../examples/studio/sample.ts";
import { simulate } from "../src/game.ts";
import type { Level } from "../src/level3d.ts";

const flat: Level = {
  ...sample,
  heights: sample.heights.map(row => row.map(() => 0)),
  spawns: [
    { x: 4, z: 8 },
    { x: 4, z: 10 },
  ],
  gems: [{ x: 13, z: 8 }],
  objects: [],
};
const locked: Level = {
  ...flat,
  objects: Array.from({ length: 15 }, (_, i) => ({
    asset: "crate",
    x: 10,
    z: i + 1,
    ...(i === 7 ? { role: "door" as const, channel: 2 } : {}),
  })),
};
const cooperative: Level = {
  ...locked,
  objects: [...locked.objects, { asset: "crate", x: 6, z: 10, role: "trigger", channel: 2 }],
};
const trap: Level = {
  ...flat,
  gems: [],
  objects: [
    { asset: "crate", x: 6, z: 8, role: "objective" },
    { asset: "crate", x: 6, z: 10, role: "switch" },
  ],
  rules: {
    variables: [],
    handlers: [
      {
        on: { x: 6, z: 8, role: "objective", active: true },
        conditions: [{ channel: 1, active: true }],
        actions: [{ outcome: "win" }],
      },
    ],
  },
};
test("each spawn supplies an independent replay, even with a small tick limit", () => {
  for (const route of analyseRoutes(flat).routes) {
    assert.equal(route.status, "solved");
    const game = createGame(flat);
    assert(route.frames.every(frame => frame.every(move => move === null || game.accepts(move))));
    assert(simulate(game, route.frames).won);
  }
  const result = analyseRoutes(flat, 1);
  assert.equal(result.status, "unknown");
  assert(result.routes.every(r => r.ticks === 1));
  assert.throws(() => analyseRoutes(flat, 0), RangeError);
});
test("closed wall separates a required gem and control from both players", () => {
  const level: Level = {
    ...locked,
    objects: [
      ...locked.objects,
      { asset: "crate", role: "switch", channel: 2, x: 14, z: 8 },
      { asset: "crate", role: "objective", x: 14, z: 9 },
    ],
  };
  const result = analyseRoutes(level);
  assert.equal(result.status, "impossible");
  assert.equal(result.locks[0]?.channel, 2);
  assert.equal(result.blocked.length, 2);
  const split = analyseRoutes({
    ...level,
    spawns: [
      { x: 4, z: 8 },
      { x: 12, z: 8 },
    ],
  });
  assert.equal(split.status, "solved");
  assert.equal(split.routes[0]?.status, "impossible");
});
test("one player holds the trigger while the other crosses", () => {
  const result = analyseRoutes(cooperative);
  const team = result.routes[2];
  assert(team);
  assert.equal(team.status, "solved");
  const state = simulate(createGame(cooperative), team.frames);
  assert(state.won && state.joined.every(Boolean));
  assert(result.routes.slice(0, 2).every(r => r.status === "unknown"));
});
test("a one-shot objective before the switch traps both players without a loss", () => {
  const result = analyseRoutes(trap);
  const proof = result.routes[0]?.trap;
  assert(proof);
  const game = createGame(trap);
  const state = simulate(game, proof.frames);
  assert(state.objects[0]?.active && !state.won && !state.custom?.lost);
  assert.equal(result.status, "solved");
  assert(result.routes.some(r => simulate(game, r.frames).won));
});
test("CI report distinguishes a solution, a failure and bad input", t => {
  const dir = mkdtempSync(join(tmpdir(), "routes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "level.json");
  // The tests above check each status. Any status but "solved" takes the same exit code.
  for (const [level, budget, status, code] of [
    [flat, 4000, "solved", 0],
    [flat, 1, "unknown", 1],
    [{}, 1, undefined, 2],
  ] as const) {
    writeFileSync(file, JSON.stringify(level));
    const child = spawnSync(process.execPath, ["examples/studio/check-routes.ts", file, String(budget)], {
      encoding: "utf8",
    });
    assert.equal(child.status, code, child.stdout + child.stderr);
    const report = JSON.parse(child.stdout);
    assert.equal(report.reports?.[0].status, status);
  }
});
test("a missing channel prevents a custom win, but a rule can supply it", () => {
  const broken = structuredClone(trap);
  const handler = broken.rules?.handlers[0];
  assert(handler && broken.rules);
  handler.conditions = [{ channel: 3, active: true }];
  assert.equal(analyseRoutes(broken).status, "impossible");
  broken.rules.handlers.unshift({
    on: { role: "switch", x: 6, z: 10, active: true },
    conditions: [],
    actions: [{ channel: 3, active: true }],
  });
  assert.equal(analyseRoutes(broken).status, "solved");
});

test("a low step in a wall permits a real crossing", () => {
  const bridge: Level = {
    ...locked,
    objects: locked.objects.map(o => (o.role === "door" ? { x: o.x, z: o.z, asset: "rock", scale: 0.4 } : o)),
  };
  const route = analyseRoutes(bridge).routes[0];
  assert(route);
  assert.equal(route.status, "solved");
  assert(simulate(createGame(bridge), route.frames).won);
});

test("an optional locked door does not replace custom win rules", () => {
  const level: Level = {
    ...trap,
    objects: [...trap.objects, { asset: "crate", x: 10, z: 10, role: "door", channel: 8 }],
    gems: [{ x: 16, z: 8 }],
  };
  const result = analyseRoutes(level);
  assert.equal(result.locks.length, 1);
  assert(result.routes.every(route => route.locks.length === 1));
  assert.equal(result.status, "solved");
  const solution = result.routes.find(r => r.status === "solved");
  assert(solution);
  const state = simulate(createGame(level), solution.frames);
  assert(state.won && !state.collected[0]);
});

test("an unrelated movable crate cannot power or cross a sealed door", () => {
  const report = analyseRoutes(
    { ...locked, objects: [...locked.objects, { asset: "crate", x: 2, z: 2, role: "dynamic" }] },
    1,
  );
  assert.equal(report.status, "impossible");
  assert.equal(report.locks[0]?.channel, 2);
});

test("CI still fails for a solvable second level with a trap and an unreachable fallback", t => {
  const level = structuredClone(trap);
  level.rules?.handlers.push({
    on: { role: "switch", x: 6, z: 10, active: true },
    conditions: [{ channel: 8, active: true }],
    actions: [{ outcome: "win" }],
  });
  const dir = mkdtempSync(join(tmpdir(), "routes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "project.json");
  const levels = [flat, level].map(({ assets, version, ...fields }, i) => ({ ...fields, id: "level-" + i }));
  writeFileSync(file, JSON.stringify({ projectVersion: 1, start: "level-0", assets: flat.assets, levels }));
  const child = spawnSync(process.execPath, ["examples/studio/check-routes.ts", file], { encoding: "utf8" });
  assert.equal(child.status, 1);
  const { reports } = JSON.parse(child.stdout);
  assert.deepEqual(
    reports.map((r: { id: string; status: string }) => [r.id, r.status]),
    [
      ["level-0", "solved"],
      ["level-1", "solved"],
    ],
  );
  const state = simulate(createGame(level), reports[1].routes[0].trap.frames);
  assert(state.objects[0]?.active && !state.won && !state.custom?.lost);
});

test("editing a witness cannot corrupt repeated commands or later searches", () => {
  const route = analyseRoutes(flat).routes[0];
  const first = route?.frames[0]?.[0];
  assert(first);
  const x = first.x;
  first.x = 3;
  assert.equal(route?.frames[1]?.[0]?.x, x);
  assert(simulate(createGame(flat), analyseRoutes(flat).routes[0]?.frames ?? []).won);
});

test("dense physics uses a smaller tick limit and reports exhaustion", () => {
  const level: Level = {
    ...flat,
    objects: Array.from({ length: 100 }, (_, i) => ({
      asset: "crate",
      role: "dynamic",
      mass: 1,
      x: 1 + (i % 10),
      z: 1 + Math.floor(i / 10),
    })),
    spawns: [
      { x: 18, z: 12 },
      { x: 18, z: 14 },
    ],
    gems: [{ x: 2, z: 14 }],
  };
  const report = analyseRoutes(level, 50000);
  assert.equal(report.tickLimit, 50);
  assert(report.routes.every(r => r.ticks === 50 && r.status === "unknown"));
});

test("a calendar cannot turn a solvable detour into endless waits", () => {
  const detour = { ...flat, objects: [{ asset: "crate", x: 10, z: 8 }] };
  const environment = {
    ticksPerDay: 8,
    daysPerSeason: 1,
    weatherTicks: 3,
    seed: 42,
    westWind: 3,
    eastWind: -6,
  };
  const plain = analyseRoutes(detour).routes[0];
  assert.equal(plain?.status, "solved");
  assert.deepEqual(analyseRoutes({ ...detour, environment }).routes[0], plain);
});
