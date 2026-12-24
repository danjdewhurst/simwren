import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { replayTrace } from "../src/testing/replay.ts";
import { type CrateDropState, game } from "./fixtures/crate-drop/game.ts";

const project = fileURLToPath(new URL("fixtures/crate-drop/", import.meta.url));
const baseline = join(project, "trace.json");
const bin = fileURLToPath(new URL("../src/cli/bin.ts", import.meta.url));

function cli(...args: string[]) {
  const child = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", bin, ...args, "--json"],
    {
      cwd: project,
      encoding: "utf8",
      timeout: 10000,
    },
  );
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  assert.equal(child.stderr, "");
  return JSON.parse(child.stdout);
}

const crates = (state: CrateDropState) => state.crates.map(({ x, y, vx, vy }) => ({ x, y, vx, vy }));

test("the CLI records the crate fixture tick for tick", t => {
  const directory = mkdtempSync(join(tmpdir(), "simwren-crate-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "trace.json");
  assert.deepEqual(cli("playtest", "--record", file), {
    ok: true,
    gameId: "crate-drop",
    ticks: 68,
    repeatable: true,
    report: {
      hits: 1,
      crates: [
        { x: 0, y: 90 },
        { x: 190, y: 90 },
      ],
    },
  });
  // Positions and velocities at every tick match the reviewed baseline.
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), JSON.parse(readFileSync(baseline, "utf8")));
});

test("the recorded fixture replays and shows gravity, landings and a collision", () => {
  assert.deepEqual(cli("replay", "trace.json"), {
    ok: true,
    ticks: 68,
    recordedRulesRevision: "1",
    rulesRevision: "1",
  });
  const { steps } = JSON.parse(readFileSync(baseline, "utf8"));
  const tick = (n: number): CrateDropState => steps[n - 1].expectedState;

  // Gravity adds 0.5 units per tick to each fall.
  assert.deepEqual(crates(tick(1)), [
    { x: 30, y: 20.5, vx: 0, vy: 0.5 },
    { x: 150, y: 46.5, vx: 0, vy: 0.5 },
  ]);
  // The second crate lands on the floor at y 90 during tick 13 and the first during tick 17.
  assert.deepEqual(crates(tick(12))[1], { x: 150, y: 85, vx: 0, vy: 6 });
  assert.deepEqual(crates(tick(13))[1], { x: 150, y: 90, vx: 0, vy: 0 });
  assert.deepEqual(tick(13).grounded, [false, true]);
  assert.deepEqual(crates(tick(16))[0], { x: 30, y: 88, vx: 0, vy: 8 });
  assert.deepEqual(crates(tick(17))[0], { x: 30, y: 90, vx: 0, vy: 0 });

  // Before contact the sliding crates are 2 units apart. The step would overlap them by 4.
  const before = tick(33);
  assert.deepEqual(crates(before), [
    { x: 78, y: 90, vx: 3, vy: 0 },
    { x: 90, y: 90, vx: -3, vy: 0 },
  ]);
  assert.equal(before.hits, 0);
  // After contact they share an edge halfway and have exchanged velocities.
  const after = tick(34);
  assert.deepEqual(crates(after), [
    { x: 79, y: 90, vx: -3, vy: 0 },
    { x: 89, y: 90, vx: 3, vy: 0 },
  ]);
  assert.equal(after.hits, 1);
  assert.deepEqual(crates(tick(68)), [
    { x: 0, y: 90, vx: 0, vy: 0 },
    { x: 190, y: 90, vx: 0, vy: 0 },
  ]);
});

test("replay reports the first changed velocity at the contact tick", () => {
  const trace = JSON.parse(readFileSync(baseline, "utf8"));
  assert.equal(replayTrace(game, trace, "1").ok, true);
  trace.steps[33].expectedState.crates[1].vx = -3;
  const result = replayTrace(game, trace, "1");
  assert.equal(result.ok, false);
  assert(!result.ok && result.code === "divergence");
  assert.equal(result.tick, 34);
  assert.deepEqual(result.inputs, [null, null]);
  assert.equal(result.path, "$.crates[1].vx");
  assert.equal(result.expected, -3);
  assert.equal(result.actual, 3);
});

test("each crate accepts one push after it lands", () => {
  for (const value of [{ push: 1 }, { push: -1 }]) assert.equal(game.accepts(value), true);
  for (const value of [null, 1, {}, { push: 0 }, { push: 2 }, { push: "1" }, { push: 1, extra: true }]) {
    assert.equal(game.accepts(value), false, JSON.stringify(value));
  }
  const state = game.initial();
  const push = { push: 1 } as const;
  assert.equal(game.legal?.(state, 0, push), false);
  const landed = { ...state, grounded: [true, false] };
  assert.equal(game.legal?.(landed, 0, push), true);
  assert.equal(game.legal?.(landed, 1, push), false);
  assert.equal(game.legal?.({ ...landed, pushed: [true, false] }, 0, push), false);
});
