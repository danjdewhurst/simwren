import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Burrow, checkDoors, game, levels, type Move, player } from "../examples/burrow/game.ts";
import { hollow, meadow } from "../examples/burrow/levels.ts";
import { runBurrowMatch } from "../examples/burrow/match.ts";
import { walkInput } from "../examples/walk.ts";
import { acceptsCommand, simulate } from "../src/game.ts";
import { enterLevel, parseLevels } from "../src/level.ts";
import { traceTimeline } from "../src/testing/index.ts";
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
  assert.deepEqual(ids(below), [
    "player-0",
    "player-1",
    "hollow/door",
    "hollow/seed-1",
    "hollow/seed-2",
    "hollow/seed-3",
    "hollow/seed-4",
  ]);
  for (const slot of [0, 1]) assert.deepEqual([player(below, slot).x, player(below, slot).y], [6, 7]);

  // Return through the hollow door. The collected meadow seed stays gone.
  const beforeBack = structuredClone(below);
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
  assert.deepEqual(below, beforeBack, "the hollow state stays unchanged");
  assert.equal(back.world.level, "meadow");
  assert.equal(back.transitions, 2);
  assert.deepEqual(back.scores, [1, 0]);
  for (const slot of [0, 1]) assert.deepEqual([player(back, slot).x, player(back, slot).y], [6, 1]);
  assert.deepEqual(levels.get("hollow"), JSON.parse(JSON.stringify(hollow)));
  assert.deepEqual(ids(back), ["player-0", "player-1", "meadow/door", "meadow/seed-2", "meadow/seed-3"]);
  assert.deepEqual(
    levels.get("meadow"),
    JSON.parse(JSON.stringify(meadow)),
    "the level data stays unchanged",
  );
});

// Both wrens stand beside the last seed in the meadow. Every other seed is already collected.
function lastSeed(scores: number[]): Burrow {
  const all = [...levels.values()].flatMap(level =>
    level.spawns.filter(spawn => spawn.kind === "seed").map(spawn => `${level.id}/${spawn.id}`),
  );
  const collected = all.filter(id => id !== "meadow/seed-3");
  const carry = [
    { id: "player-0", kind: "player", x: 6, y: 6 },
    { id: "player-1", kind: "player", x: 8, y: 6 },
  ];
  const world = enterLevel(levels, "meadow", 0, {
    carry,
    skipKinds: ["start", "arrival"],
    removed: collected,
  });
  return { ...game.initial(), world, scores, collected, transitions: 2 };
}

test("simultaneous arrivals share the last seed, and the round ends and resets", () => {
  const state = lastSeed([3, 3]);
  const end = game.step(state, [{ move: "right" }, { move: "left" }]);
  assert.deepEqual(end.scores, [4, 4]);
  assert.equal(end.winner, "draw");
  assert.equal(end.resetIn, 24);
  assert.equal(acceptsCommand(game, end, 0, { move: "up" }), false);
  const won = game.step(lastSeed([4, 3]), [{ move: "right" }, null]);
  assert.deepEqual([won.winner, won.scores], [0, [5, 3]]);
  let reset = end;
  for (let tick = 0; tick < 23; tick++) reset = game.step(reset, [null, null]);
  assert.equal(reset.resetIn, 1);
  reset = game.step(reset, [null, null]);
  assert.deepEqual(reset, game.initial());
});

test("a move and a door on the same tick resolve before the arrival", () => {
  const levelsAtDoor = enterLevel(levels, "meadow", 0, {
    carry: [
      { id: "player-0", kind: "player", x: 6, y: 2 },
      { id: "player-1", kind: "player", x: 3, y: 4 },
    ],
    skipKinds: ["start", "arrival"],
  });
  const state: Burrow = { ...game.initial(), world: levelsAtDoor };
  // Player 1 picks up seed-1 in the meadow on the same tick that player 0 opens the door.
  const moved = game.step(state, [{ door: true }, { move: "right" }]);
  assert.equal(moved.world.level, "hollow");
  assert.deepEqual(moved.scores, [0, 1]);
  assert.deepEqual(moved.collected, ["meadow/seed-1"]);
  for (const slot of [0, 1]) assert.deepEqual([player(moved, slot).x, player(moved, slot).y], [6, 7]);
  // Both players on the same door make one transition.
  const both = {
    ...state,
    world: {
      ...levelsAtDoor,
      entities: levelsAtDoor.entities.map(e => (e.kind === "player" ? { ...e, x: 6, y: 2 } : e)),
    },
  };
  const once = game.step(both, [{ door: true }, { door: true }]);
  assert.equal(once.transitions, 1);
  assert.equal(once.world.level, "hollow");
});

test("load fails when a door leads to an arrival on a solid tile", () => {
  const broken = parseLevels([
    meadow,
    {
      ...hollow,
      spawns: hollow.spawns.map(spawn => (spawn.id === "from-meadow" ? { ...spawn, x: 0, y: 7 } : spawn)),
    },
  ]);
  assert.throws(() => checkDoors(broken), { code: "bounds" });
  assert.throws(
    () =>
      checkDoors(
        parseLevels([
          {
            ...meadow,
            spawns: meadow.spawns.map(s => (s.kind === "door" ? { ...s, data: { to: "nowhere" } } : s)),
          },
        ]),
      ),
    /needs data.to and data.arrive/,
  );
  checkDoors(levels);
});

test("the same trace crosses the level boundary twice with identical states and entity IDs", () => {
  const first = runBurrowMatch();
  const second = runBurrowMatch();
  assert(first.summary.ok, JSON.stringify(first.summary));
  assert(first.summary.transitions >= 2);
  assert.deepEqual(second.trace, first.trace);
  const crossings = traceTimeline(first.trace, "$.world.level")
    .points.slice(1)
    .map(point => point.tick - 1);
  assert(crossings.length >= 2, `crossings ${crossings}`);

  let state = game.initial();
  first.trace.steps.forEach((step, index) => {
    state = game.step(state, step.inputs as (Move | null)[]);
    assert.deepEqual(state, step.expectedState, `tick ${index + 1}`);
    assert.deepEqual(ids(state), ids(step.expectedState as Burrow));
  });
  // A door command at a tick where the player stands elsewhere fails replay at that tick.
  const broken = structuredClone(first.trace);
  const step = broken.steps[0] as unknown as { inputs: (Move | null)[] };
  step.inputs = [{ door: true }, null];
  const failed = replayTrace(game, broken, "1");
  assert.equal(failed.ok, false);
  assert.equal(failed.ok === false && failed.tick, 1);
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

test("each press gives one step and a hold repeats after a delay", () => {
  const input = walkInput(250);
  const open = () => true;
  // Three quick presses keep their order. A fourth is one too many.
  for (const direction of ["right", "right", "up", "left"] as const) {
    input.press(direction, 0);
    input.release(direction);
  }
  assert.equal(input.repeat(1000, open), undefined);
  assert.deepEqual([1, 2, 3, 4].map(input.pressed), ["right", "right", "up", undefined]);
  assert.equal(input.repeat(1000, open), undefined);

  input.press("down", 1000);
  assert.equal(input.pressed(), "down");
  assert.equal(input.repeat(1249, open), undefined);
  assert.equal(input.repeat(1250, open), "down");
  // With two directions down, the latest one wins if its tile is open.
  input.press("right", 2000);
  input.pressed();
  assert.equal(input.repeat(2250, open), "right");
  assert.equal(
    input.repeat(2250, direction => direction !== "right"),
    "down",
  );
  input.release("right");
  assert.equal(input.repeat(2250, open), "down");
  // An opposite direction does not send the wren back from a wall.
  input.press("up", 3000);
  input.pressed();
  assert.equal(
    input.repeat(3250, direction => direction === "down"),
    undefined,
  );
  // A tap takes one step and does not change what is down. A dropped press leaves the hold.
  input.tap("left");
  assert.equal(input.pressed(), "left");
  input.tap("left");
  input.drop();
  assert.equal(input.pressed(), undefined);
  assert.equal(input.repeat(3250, open), "up");
  input.clear();
  assert.equal(input.repeat(9000, open), undefined);

  // Other actions keep their place between the steps, and a hold goes on after them.
  const long = walkInput<"act">(250, 5);
  long.press("right", 0);
  for (const press of ["act", "up", "act", "left", "down"] as const) long.tap(press);
  assert.equal(long.repeat(1000, open), undefined);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(long.pressed), ["right", "act", "up", "act", "left", undefined]);
  assert.equal(long.repeat(1000, open), "right");
});
