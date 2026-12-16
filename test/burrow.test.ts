import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Burrow, game, levels, type Move, player } from "../examples/burrow/game.ts";
import { hollow, meadow } from "../examples/burrow/levels.ts";
import { runBurrowMatch } from "../examples/burrow/match.ts";
import { acceptsCommand, simulate } from "../src/game.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { command } from "./cli-process.ts";

const ids = (state: Burrow) => state.world.entities.map(entity => entity.id);

function walk(state: Burrow, frames: readonly (Move | null)[][]) {
  for (const frame of frames) state = game.step(state, frame);
  return state;
}

test("the example loads two tilemaps and places players, doors and seeds", () => {
  assert.deepEqual([...levels.keys()], ["meadow", "hollow"]);
  const state = game.initial();
  assert.equal(state.world.level, "meadow");
  assert.deepEqual(ids(state), [
    "player-0",
    "player-1",
    "meadow/door",
    "meadow/seed-1",
    "meadow/seed-2",
    "meadow/seed-3",
  ]);
  assert.deepEqual(levels.get("meadow"), JSON.parse(JSON.stringify(meadow)));
  assert.deepEqual(levels.get("hollow"), JSON.parse(JSON.stringify(hollow)));
});

test("the door changes scenes only after a validated action and keeps players, scores and IDs", () => {
  let state = game.initial();
  assert.equal(acceptsCommand(game, state, 0, { door: true }), false);
  assert.throws(() => simulate(game, [[{ door: true }, null]]), /Invalid input frame at slot 0/);
  for (const value of [{ door: false }, { move: "north" }, { move: "up", door: true }, [], null]) {
    assert.equal(game.accepts(value), false);
  }

  state = walk(state, [
    [{ move: "up" }, null],
    [{ move: "up" }, null],
    [{ move: "up" }, null],
  ]);
  state = walk(state, [[null, null]]);
  assert.deepEqual(player(state, 0), { id: "player-0", kind: "player", x: 1, y: 4 });
  // Collect seed-1 at (4, 4) on the way so the transition must remember it.
  state = walk(state, [
    [{ move: "right" }, null],
    [{ move: "right" }, null],
    [{ move: "right" }, null],
  ]);
  assert.deepEqual(state.scores, [1, 0]);
  assert.deepEqual(state.collected, ["meadow/seed-1"]);
  state = walk(state, [
    [{ move: "up" }, null],
    [{ move: "up" }, null],
    [{ move: "right" }, null],
    [{ move: "right" }, null],
  ]);
  assert.deepEqual(player(state, 0), { id: "player-0", kind: "player", x: 6, y: 2 });
  assert(acceptsCommand(game, state, 0, { door: true }));
  assert.equal(acceptsCommand(game, state, 1, { door: true }), false);

  const before = structuredClone(state);
  const below = game.step(state, [{ door: true }, null]);
  assert.deepEqual(state, before, "the previous state stays unchanged");
  assert.equal(below.world.level, "hollow");
  assert.equal(below.transitions, 1);
  assert.deepEqual(below.scores, [1, 0]);
  assert.deepEqual(ids(below).slice(0, 3), ["player-0", "player-1", "hollow/door"]);
  for (const slot of [0, 1]) assert.deepEqual([player(below, slot).x, player(below, slot).y], [6, 7]);

  // Return through the hollow door. The collected meadow seed stays gone.
  const back = walk(below, [
    [{ move: "left" }, null],
    [{ move: "left" }, null],
    [{ move: "left" }, null],
    [{ move: "up" }, null],
    [{ move: "up" }, null],
    [{ move: "right" }, null],
    [{ move: "right" }, null],
    [{ move: "right" }, null],
    [{ door: true }, null],
  ]);
  assert.equal(back.world.level, "meadow");
  assert.equal(back.transitions, 2);
  assert.deepEqual(ids(back), ["player-0", "player-1", "meadow/door", "meadow/seed-2", "meadow/seed-3"]);
  assert.deepEqual(
    levels.get("meadow"),
    JSON.parse(JSON.stringify(meadow)),
    "the level data stays unchanged",
  );
});

test("the same trace crosses the level boundary twice with identical states and entity IDs", () => {
  const first = runBurrowMatch();
  const second = runBurrowMatch();
  assert(first.summary.ok, JSON.stringify(first.summary));
  assert(first.summary.transitions >= 2);
  assert.deepEqual(second.trace, first.trace);
  const crossings = first.trace.steps.flatMap((step, index) => {
    const previous = index
      ? (first.trace.steps[index - 1]?.expectedState as Burrow)
      : first.trace.initialState;
    return (step.expectedState as Burrow).world.level !== (previous as Burrow).world.level ? [index] : [];
  });
  assert(crossings.length >= 2, `crossings ${crossings}`);

  let state = game.initial();
  first.trace.steps.forEach((step, index) => {
    state = game.step(state, step.inputs as (Move | null)[]);
    assert.deepEqual(state, step.expectedState, `tick ${index + 1}`);
    assert.deepEqual(ids(state), ids(step.expectedState as Burrow));
  });
  assert.deepEqual(replayTrace(game, first.trace, "1"), {
    ok: true,
    ticks: first.trace.steps.length,
    recordedRulesRevision: "1",
    rulesRevision: "1",
  });
});

test("the checkout CLI records and replays a Burrow match in separate processes", t => {
  const dir = mkdtempSync(join(tmpdir(), "simwren-burrow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "burrow.json");
  const summary = command(["playtest", "--game", "burrow", "--record", file]);
  assert.equal(summary.ok, true);
  assert(summary.transitions >= 2);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(trace.gameId, "burrow");
  assert.deepEqual(command(["replay", file]), {
    ok: true,
    ticks: summary.ticks,
    recordedRulesRevision: "1",
    rulesRevision: "1",
  });
  assert.deepEqual(command(["inspect", file, "--tick", "0"]).expectedState.world.level, "meadow");
});
