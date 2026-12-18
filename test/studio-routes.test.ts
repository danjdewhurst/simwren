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
test("CI report distinguishes a solution, a proof, exhaustion and bad input", t => {
  const dir = mkdtempSync(join(tmpdir(), "routes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "level.json");
  for (const [level, budget, status, code] of [
    [flat, 4000, "solved", 0],
    [locked, 4000, "impossible", 1],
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
  assert.equal(result.status, "solved");
  const solution = result.routes.find(r => r.status === "solved");
  assert(solution);
  const state = simulate(createGame(level), solution.frames);
  assert(state.won && !state.collected[0]);
});
