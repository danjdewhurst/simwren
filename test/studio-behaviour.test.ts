import assert from "node:assert/strict";
import test from "node:test";
import { createGame } from "../examples/studio/game.ts";
import { momentum } from "../examples/studio/momentum.ts";
import { parseLevel, type BehaviourTree, type Level } from "../src/level3d.ts";
import { parseProject, projectLevel, readProject } from "../src/project3d.ts";

const still = { x: 0, z: 0 },
  left = { x: -1, z: 0 };
const sight = { sense: "sight", attitude: "hostile", action: "follow", change: 0 } as const;
function course(patch: Partial<BehaviourTree> = {}): Level {
  return {
    ...momentum,
    objects: [],
    spawns: [
      { x: 2, z: 10 },
      { x: 10, z: 10 },
    ],
    npc: {
      x: 6,
      z: 10,
      behaviour: "tree",
      waypoints: [{ x: 6, z: 12 }],
      tree: {
        sight: 8,
        hearing: 5,
        memory: 2,
        budget: 3,
        red: -1,
        blue: 1,
        factions: ["red", "blue"],
        branches: [sight, { ...sight, sense: "hearing" }, { ...sight, sense: "memory" }],
        ...patch,
      },
    },
  };
}
test("a crate blocks vision but moving feet behind it attract the NPC around the obstacle", () => {
  const game = createGame({ ...course(), objects: [{ asset: "crate", x: 4, z: 10 }] });
  const start = game.initial();
  const quiet = game.step(start, [still, null]);
  assert.equal(quiet.npc?.decision?.branch, "fallback");
  assert.equal(quiet.npc?.z, 10.25);
  const heard = game.step(start, [left, null]);
  assert.equal(heard.npc?.decision?.branch, 2);
  assert.equal(heard.npc?.decision?.target, 0);
  assert.equal(heard.npc?.x, 5.75);
  assert.deepEqual(start, game.initial());
});
test("loss of sight uses the last observed position for exactly two ticks, then resumes patrol", () => {
  const game = createGame(
    course({
      sight: 4,
      hearing: 0,
      branches: [
        { ...sight, action: "wait" },
        { ...sight, sense: "memory" },
      ],
    }),
  );
  const seen = game.step(game.initial(), [still, null]);
  assert.equal(seen.npc?.decision?.branch, 1);
  const lost = game.step(seen, [left, null]);
  assert.equal(lost.npc?.decision?.branch, 2);
  assert.deepEqual(lost.npc?.decision?.memory[0], { x: 2, z: 10, age: 1 });
  assert.equal(lost.npc?.x, 5.75);
  const away = game.step(lost, [left, null]);
  assert.equal(away.npc?.decision?.memory[0]?.age, 2);
  const expired = game.step(away, [left, null]);
  assert.equal(expired.npc?.decision?.branch, "fallback");
  assert.equal(expired.npc?.decision?.memory[0], null);
});
test("factions filter targets before distance, ties prefer slot zero and personal scores change future branches", () => {
  const friendly = createGame(course({ factions: ["blue", "red"] }));
  assert.equal(friendly.step(friendly.initial(), [still, still]).npc?.x, 6.25);
  const level = course({
    factions: ["red", "red"],
    branches: [
      { ...sight, change: 2 },
      { ...sight, attitude: "friendly", action: "wait", change: 10 },
    ],
  });
  const game = createGame(level);
  assert.equal(game.step(game.initial(), [left, still]).npc?.decision?.target, 1);
  const frames = [
    [still, still],
    [null, null],
    [null, null],
  ];
  function run(l: Level) {
    const g = createGame(l);
    let state = g.initial();
    return frames.map(frame => {
      state = g.step(state, frame);
      return state;
    });
  }
  const trace = run(level);
  assert.deepEqual(
    trace.map(s => s.npc?.decision?.target),
    [0, 1, 0],
  );
  assert.deepEqual(
    trace.map(s => s.npc?.x),
    [5.75, 6, 6],
  );
  assert.deepEqual(
    trace.map(s => s.npc?.decision?.relationships),
    [
      [1, -1],
      [1, 1],
      [10, 1],
    ],
  );
  const replay = projectLevel(readProject(JSON.stringify(parseProject(level))));
  assert.deepEqual(replay.npc, level.npc);
  assert.deepEqual(run(replay), JSON.parse(JSON.stringify(trace)));
});
test("budget exhaustion stops before the next branch and malformed trees fail validation", () => {
  const game = createGame(course({ budget: 1, branches: [{ ...sight, attitude: "friendly" }, sight] }));
  const start = game.initial();
  const blocked = game.step(start, [still, null]);
  assert.equal(blocked.npc?.decision?.branch, "budget");
  assert.equal(blocked.npc?.decision?.checked, 1);
  assert.equal(blocked.npc?.x, 6);
  assert.equal(blocked.npc?.z, 10);
  for (const patch of [
    { budget: 0 },
    { memory: 201 },
    { sight: 1.5 },
    { hearing: -1 },
    { branches: [] },
    { branches: Array(9).fill(sight) },
    { branches: [{ ...sight, change: 11 }] },
    { red: -11 },
  ]) {
    assert.throws(() => parseLevel(course(patch)), /npc.tree/);
  }
  assert.throws(() => parseLevel({ ...course(), npc: { ...course().npc, tree: null } }), /npc.tree/);
});

test("the sight branch reacts on the tick a trigger opens a door and loses contact when it closes", () => {
  const game = createGame({
    ...course({ hearing: 0 }),
    objects: [
      { asset: "crate", role: "door", x: 4, z: 10 },
      { asset: "crate", role: "trigger", x: 3, z: 10 },
    ],
  });
  const closed = game.step(game.initial(), [still, null]);
  assert.equal(closed.npc?.decision?.target, null);
  const open = game.step(closed, [{ x: 1, z: 0 }, null]);
  assert.equal(open.objects[0]?.active, true);
  assert.equal(open.npc?.decision?.branch, 1);
  const lost = game.step(open, [left, null]);
  assert.equal(lost.objects[0]?.active, false);
  assert.equal(lost.npc?.decision?.branch, 3);
  assert.equal(lost.npc?.decision?.memory[0]?.x, 2.25);
});

test("symmetric diagonal movement retains player one priority", () => {
  const level = course({ branches: [{ ...sight, attitude: "any", action: "wait" }] });
  level.spawns = [
    { x: 9, z: 4 },
    { x: 3, z: 4 },
  ];
  assert(level.npc);
  level.npc.z = 4;
  const game = createGame(level);
  let state = game.initial();
  for (let i = 0; i < 4; i++) {
    state = game.step(state, [
      { x: -1, z: 1 },
      { x: 1, z: 1 },
    ]);
    assert.equal(state.npc?.decision?.target, 0);
  }
});
