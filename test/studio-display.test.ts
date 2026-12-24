import assert from "node:assert/strict";
import test from "node:test";
import { blend, type Gait, newStart, samePicture, walk } from "../examples/studio/display.ts";
import { createGame, projectGame, type State } from "../examples/studio/game.ts";
import { sample } from "../examples/studio/sample.ts";
import { parseProject } from "../src/project3d.ts";

const game = createGame(sample);
function moved(change: (state: State) => void, from = game.initial()) {
  const state = structuredClone(from);
  change(state);
  return state;
}

test("Studio blends positions and poses between two snapshots", () => {
  const from = moved(state => {
    state.npc = { x: 4, y: 0, z: 4, waypoint: 0 };
    state.debris = [{ x: 1, y: 0, z: 1, age: 3 }];
  });
  const to = moved(state => {
    Object.assign(state.players[0] as object, { x: 9.25, y: 0.5 });
    Object.assign(state.objects[0] as object, { z: 3.5, yaw: 0.4, rollX: 1, rollZ: -1, active: true });
    Object.assign(state.npc as object, { x: 4.2, waypoint: 1 });
    state.collected[0] = state.won = true;
  }, from);
  const before = structuredClone([from, to]);
  const half = blend(from, to, 0.5);
  assert.deepEqual(half.players[0], { x: 9.125, y: 0.25, z: 12 });
  assert.deepEqual(half.npc, { x: 4.1, y: 0, z: 4, waypoint: 0 });
  const { z, yaw, rollX, rollZ, active } = half.objects[0] ?? assert.fail();
  assert.deepEqual({ z, yaw, rollX, rollZ }, { z: 3.25, yaw: 0.2, rollX: 0.5, rollZ: -0.5 });
  assert.equal(half.debris?.[0]?.age, 3.5);
  // A lamp or gem never changes before the drawn explorer arrives.
  assert.equal(active, false);
  assert.equal(half.collected[0], false);
  assert.equal(half.won, false);
  assert.deepEqual([from, to], before);
});

const frame = (state: State, tick: number) => ({ slot: 0, connected: [true, true], tick, state });

test("Studio finds a new start in each kind of game", () => {
  const from = moved(state => {
    state.checkpoint = { level: "a", spawn: 0, unlocked: true };
    state.npc = { x: 4, y: 0, z: 4, waypoint: 0 };
    state.environment = { tick: 9 } as NonNullable<State["environment"]>;
    state.joined[0] = state.collected[0] = true;
    Object.assign(state.objects[0] as object, { broken: true });
    Object.assign(state.objects[1] as object, { omega: 0 });
  });
  const before = frame(from, 9);
  assert.equal(newStart(before, frame(from, 9)), false);
  const starts: ((state: State & { visit?: string }) => void)[] = [
    state => Object.assign(state.checkpoint as object, { level: "b" }),
    state => Object.assign(state.checkpoint as object, { unlocked: false }),
    state => Object.assign(state.environment as object, { tick: 0 }),
    state => Object.assign(state, { visit: "1.2" }),
    state => {
      state.joined[0] = false;
    },
    state => {
      state.collected[0] = false;
    },
    state => delete state.objects[0]?.broken,
    state => delete state.objects[1]?.omega,
    state => Object.assign(state.players[1] as object, { z: 11.7 }),
    state => Object.assign(state.objects[2] as object, { x: 5.6 }),
    state => Object.assign(state.npc as object, { x: 4.4 }),
    state => state.players.pop(),
  ];
  for (const change of starts) assert(newStart(before, frame(moved(change, from), 10)), String(change));
  const after = frame(from, 10);
  for (const change of [{ slot: 1 }, { connected: [true, false] }, { tick: 8 }, { epoch: 2 }])
    assert(newStart(before, { ...after, ...change }), JSON.stringify(change));
});

test("Studio finds a retry close to the start without a calendar or panels", () => {
  const { version: _, assets, ...level } = sample;
  const exits = [{ x: 18, z: 15, destination: "b", spawn: 0 as const, condition: "complete" as const }];
  const project = projectGame(
    parseProject({
      projectVersion: 1,
      start: "a",
      assets,
      levels: [
        { ...level, id: "a", exits },
        { ...level, id: "b" },
      ],
    }),
  );
  let state = project.initial();
  for (let tick = 0; tick < 4; tick++) state = project.step(state, [{ x: 1, z: 0 }, null]);
  assert.equal(state.players[0]?.x, 10);
  assert(newStart(frame(state, 4), frame(project.step(state, ["retry", null]), 5)));
});

test("Studio never takes play for a new start, also after missed snapshots", () => {
  const crate = { asset: "crate", role: "dynamic" as const, channel: 1 };
  const flat = {
    ...sample,
    heights: sample.heights.map(row => row.map(() => 0)),
    gems: [{ x: 1, z: 1 }],
    objects: [
      { ...crate, x: 9, z: 10, elevation: 5, gravity: 30, bounce: 1 },
      { ...crate, x: 11, z: 10, mass: 1, friction: 0, impulseX: 20, impulseZ: 5, bounce: 1 },
      { ...crate, x: 13, z: 12, mass: 1 },
      { ...crate, x: 10, z: 8, shape: "ball" as const, mass: 1 },
      { asset: "crate", x: 8, z: 14 },
      { ...crate, x: 8, z: 12, joint: "hinge" as const, anchorX: 0, anchorZ: 2, limit: 90, breakImpulse: 9 },
      { asset: "crate", x: 11, z: 15 },
      {
        ...crate,
        x: 11,
        z: 13,
        joint: "suspension" as const,
        anchorX: 0,
        anchorZ: 2,
        limit: 0.4,
        elevation: 0.3,
      },
    ],
  };
  for (const level of [sample, flat]) {
    const rules = createGame(level);
    let seed = 7;
    const axis = () => {
      seed = (seed * 48271) % 2147483647;
      return (seed % 3) - 1;
    };
    const frames = [frame(rules.initial(), 0)];
    let inputs = [
      { x: 0, z: 0 },
      { x: 0, z: 0 },
    ];
    for (let tick = 1; tick <= 1500; tick++) {
      if (tick % 6 === 1) inputs = inputs.map(() => ({ x: axis(), z: axis() }));
      const last = frames.at(-1) ?? assert.fail();
      frames.push(frame(rules.step(last.state, inputs), tick));
    }
    if (level === flat) assert(frames.some(({ state }) => state.objects[5]?.broken));
    for (const gap of [1, 2, 8])
      for (const [i, after] of frames.entries()) {
        const before = frames[i - gap];
        if (before) assert.equal(newStart(before, after), false, `tick ${i}, gap ${gap}`);
      }
  }
});

test("Studio compares only what the picture shows", () => {
  // The sample crate falls and bounces first.
  let state = game.initial();
  const next = game.step(state, [null, null]);
  assert.equal(samePicture(state, next), false);
  for (let tick = 0; tick < 100; tick++) state = game.step(state, [null, null]);
  assert(samePicture(state, game.step(state, [null, null])));
  assert(samePicture(state, blend(state, game.step(state, [null, null]), 0.3)));
  const custom = moved(next => {
    next.joined[0] = true;
    next.custom = { variables: { score: 2 }, channels: {}, lost: false };
  }, state);
  assert(samePicture(state, custom));
  const changes: ((next: State) => void)[] = [
    next => Object.assign(next.players[0] as object, { y: 1 }),
    next => Object.assign(next.objects[0] as object, { yaw: 0.1 }),
    next => Object.assign(next.objects[0] as object, { pressed: true }),
    next => Object.assign(next, { npc: { x: 1, y: 0, z: 1, waypoint: 0 } }),
    next => Object.assign(next, { debris: [{ x: 1, y: 0, z: 1, age: 0 }] }),
    next => Object.assign(next, { environment: { phase: "dusk", wind: { west: 0, east: 0 } } }),
    next => {
      next.collected[0] = true;
    },
  ];
  for (const change of changes) assert.equal(samePicture(state, moved(change, state)), false);
});

test("Studio explorers turn by the shortest arc and keep the last direction", () => {
  const south: Gait = { yaw: 0, heading: 0, phase: 0, pace: 0 };
  const run = (gait: Gait, dx: number, dz: number, frames: number) => {
    let next = gait;
    for (let i = 0; i < frames; i++) next = walk(next, dx, dz, 1 / 60);
    return next;
  };
  const east = run(south, 0.08, 0, 60);
  assert.equal(east.yaw, Math.PI / 2);
  assert(east.pace > 0.95 && east.phase > 0);
  // From 170 to -170 degrees is 20 degrees, not 340.
  const degree = Math.PI / 180;
  const back = walk(
    { ...south, yaw: 170 * degree },
    Math.sin(-170 * degree) * 0.08,
    Math.cos(170 * degree) * 0.08,
    1 / 60,
  );
  assert(back.yaw > 170 * degree && back.yaw < 190 * degree);

  // A key release in the middle of a turn finishes the turn, then the explorer stands still.
  const rest = run(walk(south, 0.08, 0, 1 / 60), 0, 0, 90);
  assert.deepEqual(rest, { yaw: Math.PI / 2, heading: Math.PI / 2, phase: 0, pace: 0 });
  // One frame after a long gap still turns the explorer.
  assert.equal(walk(rest, 0, -5, 1 / 60).heading, Math.PI);
  // Reduced motion turns at once and never swings the boots.
  assert.deepEqual(walk(rest, 0, 0.08, 1 / 60, true), south);
});
