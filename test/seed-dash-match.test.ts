import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runSeedDashMatch } from "../examples/seed-dash/match.ts";
import { type Field, game } from "../examples/seed-dash/game.ts";
import { seedDashSaves } from "../examples/seed-dash/serve.ts";
import { createRoomHost } from "../src/server/host.ts";
import { validateTrace } from "../src/testing/trace.ts";
import { command } from "./cli-process.ts";
import { peer } from "./room-peer.ts";
import { bounded, directory } from "./save-fixtures.ts";
import { serve } from "./save-peers.ts";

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

test("a Seed Dash player who leaves on the win screen can save again", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const path = directory();
  /** Play with a seed one step from slot 0. */
  async function near(scores: number[], profile?: string) {
    const start = game.initial();
    const initial = () => ({
      ...start,
      birds: start.birds.map((bird, slot) => ({ ...bird, score: scores[slot] ?? 0 })),
      seed: { x: 2, y: 4 },
    });
    const host = createRoomHost({ ...game, tickMs: 20, initial }, {}, { saves: seedDashSaves(path) });
    const url = await serve(t, host);
    const a = peer<Field>(url, { type: "create", ...(profile ? { profile } : {}) });
    await a.until(frame => frame.phase === "waiting");
    const { invite } = a.seat;
    assert(invite);
    const restored = a.frame.state.birds[0]?.score;
    const b = peer<Field>(url, { type: "join", invite });
    await a.until(frame => frame.phase === "playing");
    a.send({ x: 2, y: 4 });
    const scored = await a.until(frame => frame.state.birds[0]?.score === (restored ?? 0) + 1);
    b.socket.send(JSON.stringify({ type: "leave" }));
    await a.closed;
    await host.rooms.stop();
    return { profile: profile ?? a.seat.profile, restored, winner: scored.state.winner };
  }
  const { profile, winner } = await near([4, 0]);
  assert(profile);
  assert.equal(winner, 0);
  // The finished round starts again at zero, and the next score is saved.
  assert.equal((await near([0, 0], profile)).restored, 0);
  assert.equal((await near([0, 0], profile)).restored, 1);
  assert.deepEqual(errors, []);
});

test("Seed Dash accepts every score that it saves, also in sudden death", () => {
  const { progress, accepts, restore } = seedDashSaves(directory());
  const state = game.initial();
  const tied = { ...state, birds: state.birds.map(bird => ({ ...bird, score: 5 })) };
  const saved = progress(tied, 1);
  assert(accepts(saved));
  assert.equal(restore(state, 1, saved).birds[1]?.score, 0);
  assert.equal(restore(state, 1, { score: 4 }).birds[1]?.score, 4);
  assert(!accepts({ score: -1 }));
  assert(!accepts({ score: 1.5 }));
});
