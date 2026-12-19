import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runSeedDashMatch } from "../examples/seed-dash/match.ts";
import { validateTrace } from "../src/testing/trace.ts";
import { command } from "./cli-process.ts";

test("importing the Seed Dash setup does not start a match or emit output", () => {
  const script = `
    import { game } from "./examples/seed-dash/game.ts";
    game.initial = () => { throw new Error("unexpected match on import"); };
    await import("./examples/seed-dash/match.ts");
  `;
  const child = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "");
  assert.equal(child.stderr, "");
});

test("two Seed Dash matches reproduce the reviewed trace at every tick", () => {
  const fixture = new URL("./fixtures/seed-dash.json", import.meta.url);
  const baseline: unknown = JSON.parse(readFileSync(fixture, "utf8"));
  validateTrace(baseline);

  const { trace, summary } = runSeedDashMatch();
  assert.deepEqual(summary, { ok: true, repeatable: true, ticks: 51, winner: 0, scores: [5, 1] });
  assert.equal(trace.steps.length, 51);
  assert.deepEqual(trace, baseline);
  assert.equal(JSON.stringify(runSeedDashMatch().trace), JSON.stringify(trace));
});

test("an exhausted budget returns a replayable trace of the completed steps", () => {
  const { result, trace, summary } = runSeedDashMatch(2);
  assert(!result.ok);
  assert.equal(result.code, "budget");
  assert.equal(result.tick, 2);
  assert.deepEqual(summary, { ok: false, repeatable: true, ticks: 2, winner: null, scores: [0, 0] });
  assert.equal(trace.steps.length, 2);
  assert.deepEqual(trace.steps[1]?.inputs, [{ x: 6, y: 4 }, null]);
  assert.deepEqual(trace.steps[1]?.expectedState, result.state);
});

test("both Seed Dash playtests reject a score difference that disappears at tick 13", () => {
  const preload = `
    import { game } from "${new URL("../examples/seed-dash/game.ts", import.meta.url)}";
    const step = game.step.bind(game);
    let firstRun = true;
    game.step = (state, inputs) => {
      const next = step(state, inputs);
      if (firstRun && next.tick === 12) next.birds[0].score++;
      if (firstRun && next.tick === 13) {
        next.birds[0].score--;
        firstRun = false;
      }
      return next;
    };
  `;
  const child = spawnSync(
    process.execPath,
    ["--import", "data:text/javascript," + encodeURIComponent(preload), "examples/seed-dash/playtest.ts"],
    { encoding: "utf8", timeout: 5000 },
  );
  assert.equal(child.status, 1, child.stderr || child.stdout);
  assert.deepEqual(JSON.parse(child.stdout), {
    ok: false,
    repeatable: false,
    ticks: 51,
    winner: 0,
    scores: [5, 1],
  });
  assert.match(child.stderr, /Tick 12: .*\$\.birds\[0\]\.score/);

  const failure = command(["playtest"], 1, preload);
  assert.equal(failure.code, "repeatability");
  assert.equal(failure.tick, 12);
  assert.match(failure.reason, /\$\.birds\[0\]\.score/);
});
