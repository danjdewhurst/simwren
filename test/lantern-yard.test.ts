import assert from "node:assert/strict";
import test from "node:test";
import RAPIER from "@dimforge/rapier3d-deterministic-compat";
import { aim } from "../examples/lantern-yard/aim.ts";
import { game, type Move, type State } from "../examples/lantern-yard/game.ts";
import { rulesRevision } from "../examples/lantern-yard/match.ts";
import { restTicks, roundTicks, safeTicks, startTicks } from "../examples/lantern-yard/timing.ts";
import { simulate } from "../src/game.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import { body, change, duel, idle, run, type Spot } from "./lantern-yard-fixture.ts";

const forward = { ...idle, z: -1 };
const toss = { ...idle, throw: 1 };

const solo = run(game.initial(), [idle, null], startTicks);

/** Move the couriers, and send the other crates to the front edge. */
function stage(state: State, players: Spot[], crates: (Spot | null)[] = []): State {
  const world = RAPIER.World.restoreSnapshot(Buffer.from(state.snapshot, "base64"));
  const move = (handle: number, [x, z]: Spot, y: number) => {
    world.getRigidBody(handle).setTranslation({ x, y, z }, true);
    return { x, y, z };
  };
  const view = {
    ...state.view,
    players: state.view.players.map((player, i) => {
      const [spot, pilot] = [players[i], state.pilots[i]];
      return spot && pilot ? { ...player, ...move(pilot.handle, spot, 0.75) } : player;
    }),
    crates: state.view.crates.map((crate, i) => ({
      ...crate,
      ...move(state.cubes[i] ?? -1, crates[i] ?? [i * 1.3 + 1.5, 5.4], 0.6),
    })),
  };
  const next = { ...state, view, snapshot: Buffer.from(world.takeSnapshot()).toString("base64") };
  world.free();
  return next;
}
const east = { ...toss, x: 1 };
const west = { ...toss, x: -1 };

test("Lantern Yard rejects client body updates, extra fields and invalid controls", () => {
  for (const value of [
    null,
    [],
    {},
    { ...idle, x: 2 },
    { ...idle, z: 0.2 },
    { ...idle, z: "1" },
    { ...idle, jump: -1 },
    { ...idle, throw: null },
    { ...idle, slot: 1 },
    { ...idle, y: 15 },
  ]) {
    assert.equal(game.accepts(value), false);
  }
  assert.deepEqual(game.normalizeInput?.({ ...idle, x: -0 }), idle);
  assert.throws(() => simulate(game, [[null, { ...idle, x: Infinity }]]), /Invalid input frame at slot 1/);
});

test("Lantern Yard replays every tick with contacts, jumps and recycled balls after JSON transport", () => {
  let state = game.initial();
  const recorder = createTraceRecorder<typeof state, Move>("lantern-yard", rulesRevision, state);
  for (; state.view.startIn; ) {
    state = game.step(state, [idle, idle]);
    recorder.record([idle, idle], state);
  }
  for (let tick = 0; tick < 60; tick++) {
    const frame = [
      { ...forward, throw: tick + 1 },
      { ...idle, throw: tick + 1, jump: tick % 20 === 0 ? tick + 1 : 0, x: tick < 30 ? -1 : 1 },
    ];
    const before = JSON.stringify(state);
    const next = game.step(state, frame);
    assert.equal(JSON.stringify(state), before);
    state = JSON.parse(JSON.stringify(next));
    recorder.record(frame, next);
    assert.equal(state.view.balls.length, Math.min(8, 2 * (1 + Math.floor(tick / 10))));
  }
  const result = replayTrace(game, JSON.parse(JSON.stringify(recorder.snapshot())), rulesRevision);
  assert.ok(result.ok);
  assert.equal(result.ticks, startTicks + 60);
  // The players share one yard, but each one gets only the press ID of their own seat.
  const [first, second] = [0, 1].map(slot => game.view(state, slot));
  assert.deepEqual({ ...first, press: 0 }, { ...second, press: 0 });
  assert.equal(first?.press, 60);
  const later = game.step(state, [{ x: 0, z: 0, jump: 70, throw: 0 }, null]);
  assert.deepEqual(
    [0, 1].map(slot => game.view(later, slot).press),
    [70, 60],
  );
  // The view holds no solver state and no press number of the rival.
  assert.deepEqual(
    Object.keys(game.view(state, 0)).sort(),
    "balls clock crates lit players press restIn round scores solo startIn tick winner".split(" "),
  );
});

test("A solo player pushes a crate up to the wall and stops on a null frame", () => {
  const start = stage(solo, [[-2, 2]], [[-2, -1]]);
  const state = run(start, [forward, null], 40);
  const crate = body(state.view.crates[0]);
  assert.ok(crate.z < -5.3 && crate.z > -5.5);
  assert.ok(body(state.view.players[0]).z > crate.z + 1);
  const diagonal = game.step(start, [{ ...forward, x: 1 }, null]);
  const player = body(diagonal.view.players[0]);
  const distance = Math.hypot(player.x + 2, player.z - 2);
  assert.ok(distance > 0.18 && distance <= 0.2);
  const stopped = body(game.step(diagonal, [null, null]).view.players[0]);
  assert.ok(Math.hypot(player.x - stopped.x, player.z - stopped.z) < 0.01);
  assert.equal(stopped.dx, player.dx);
});

test("Jumps need support and a thrown ball rebounds from the floor", () => {
  let state = duel;
  const jump = { ...idle, jump: 1 };
  for (let tick = 0; tick < 20; tick++) {
    state = game.step(state, [tick === 0 ? { ...toss, z: 1 } : null, jump]);
    if (tick === 10) assert.ok(body(state.view.players[1]).y > 2.2);
    if (tick === 15) assert.ok(body(state.view.balls[0]).y < 0.4);
  }
  assert.ok(body(state.view.players[1]).y < 0.8);
  assert.ok(body(state.view.balls[0]).y > 0.8);
  assert.ok(body(game.step(state, [null, { ...jump, jump: 2 }]).view.players[1]).y > 1);
});

test("A player can land on a crate and jump from its top", () => {
  let state = stage(solo, [[-2, 2]], [[-2, -1]]);
  for (let tick = 0; tick < 21; tick++)
    state = game.step(state, [tick < 15 ? { ...forward, jump: tick === 0 ? 1 : 0 } : null, null]);
  const top = body(state.view.players[0]).y;
  assert.ok(top > 1.9 && top < 2);
  const next = game.step(state, [{ ...idle, jump: 2 }, null]);
  assert.ok(body(next.view.players[0]).y > top + 0.25);
});

test("A player that rests on the side of a ball can jump", () => {
  // In the room test, a ball stopped below a courier that came down beside its middle.
  let state = game.step(duel, [toss, null]);
  const world = RAPIER.World.restoreSnapshot(Buffer.from(state.snapshot, "base64"));
  const still = { x: 0, y: 0, z: 0 };
  const place = (handle: number | undefined, spot: { x: number; y: number; z: number }) => {
    const moved = world.getRigidBody(handle ?? -1);
    moved.setTranslation(spot, true);
    moved.setLinvel(still, true);
    moved.setAngvel(still, true);
  };
  place(state.pilots[0]?.handle, { x: -8.343, y: 1.341, z: -1 });
  place(state.shots[0]?.handle, { x: -8.086, y: 0.319, z: -1 });
  state = { ...state, snapshot: Buffer.from(world.takeSnapshot()).toString("base64") };
  world.free();
  state = run(state, [null, null], 3);
  const { x, y } = body(state.view.players[0]);
  assert.ok(y > 1.3 && Math.abs(x - body(state.view.balls[0]).x) > 0.2);
  state = run(state, [{ ...idle, jump: 2 }, null], 4);
  assert.ok(body(state.view.players[0]).y > y + 0.5);
});

test("A wall or a crate beside a falling player gives no second jump", () => {
  for (const [spot, crate, move] of [
    [[-2, 0.06], [-2, -1], idle],
    [[-8.5, 2], null, { ...idle, x: -1 }],
  ] satisfies [Spot, Spot | null, Move][]) {
    let state = stage(solo, [spot], [crate]);
    const heights: number[] = [];
    for (let tick = 0; tick < 19; tick++) {
      state = game.step(state, [{ ...move, jump: tick + 1 }, null]);
      heights.push(body(state.view.players[0]).y);
    }
    // The wall slows the fall, but the player must not rise again before the floor.
    const fall = heights.slice(heights.indexOf(Math.max(...heights)));
    assert.ok(fall.length > 8 && body(fall.at(-1)) > 0.8, String(heights));
    assert.ok(
      fall.every((y, i) => !i || y < body(fall[i - 1])),
      String(heights),
    );
  }
});

test("the checkout CLI replays Lantern Yard without trusting saved solver bytes", async t => {
  const { command, commandHere } = await import("./cli-process.ts");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { mkdtempSync, rmSync, readFileSync, writeFileSync } = await import("node:fs");
  const path = mkdtempSync(join(tmpdir(), "lantern-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const file = join(path, "yard.json");
  const match = command(["playtest", "--game", "lantern-yard", "--record", file]);
  assert.equal(match.repeatable, true);
  assert.ok(match.ticks > startTicks);
  assert.equal((await commandHere(["replay", file])).ticks, match.ticks);
  const invalid = JSON.parse(readFileSync(file, "utf8"));
  invalid.restored = true;
  invalid.initialState.snapshot = "bad";
  writeFileSync(file, JSON.stringify(invalid));
  const failure = await commandHere(["replay", file], 1);
  assert.equal(failure.tick, 0);
});

test("the ninth throw relaunches the oldest ball and keeps the other seven", () => {
  let state = duel;
  for (let i = 0; i < 80; i++) state = game.step(state, [{ ...toss, z: 1, throw: i + 1 }, null]);
  const [oldest, ...rest] = state.shots;
  assert.equal(rest.length, 7);
  assert(oldest && !oldest.live);
  // The rival takes the oldest ball, which then belongs to the rival.
  const next = game.step(state, [null, { ...toss, z: 1, throw: 81 }]);
  assert.deepEqual(next.shots.slice(0, 7), rest);
  assert.deepEqual(next.shots[7], { handle: oldest.handle, by: 1, live: true });
  const ball = body(next.view.balls[0]);
  const player = body(next.view.players[1]);
  assert(Math.abs(ball.x - player.x) < 0.01 && ball.y > player.y + 1 && ball.z > player.z);
  assert.equal(ball.live, 1);
});

test("duplicate taps stay consumed beyond the cooldown, even across idle frames", () => {
  let state = game.step(duel, [toss, null]);
  for (let i = 0; i < 30; i++) state = game.step(state, [i % 2 ? toss : null, null]);
  assert.equal(state.shots.length, 1);
  assert.equal(game.step(state, [{ ...toss, throw: 2 }, null]).shots.length, 2);
});

test("the clock waits for a courier, and a command before the start changes nothing", () => {
  assert.deepEqual(run(game.initial(), [null, null], 100).view.startIn, startTicks);
  const state = run(game.initial(), [{ ...east, jump: 1 }, idle], startTicks - 1);
  assert.deepEqual([state.view.startIn, state.view.clock, state.shots], [1, roundTicks, []]);
  assert(Math.abs(body(state.view.players[0]).x - body(game.initial().view.players[0]).x) < 0.01);
  // A press in the countdown counts as handled, so it does not act at the start.
  const next = run(state, [{ ...east, x: 0, jump: 1 }, idle], 3);
  assert.deepEqual([next.view.startIn, next.view.clock, next.shots], [0, roundTicks - 2, []]);
  assert.deepEqual([duel.view.solo, solo.view.solo], [false, true]);
});

test("a ball that meets the rival first counts one hit, then the rival is safe for one second", () => {
  let state = game.step(
    stage(duel, [
      [-3, 0],
      [3, 0],
    ]),
    [east, null],
  );
  let ticks = 1;
  for (; !state.view.scores[0]; ticks++) {
    assert.equal(body(state.view.balls[0]).live, 0);
    state = game.step(state, [null, null]);
    assert(ticks < 25, "The ball missed");
  }
  assert.deepEqual([state.view.scores, body(state.view.players[1]).safe], [[1, 0], safeTicks]);
  assert.equal(body(state.view.balls[0]).live, null);
  // The spent ball and a second throw do not count now.
  const near = stage(state, [
    [1, 0],
    [3, 0],
  ]);
  const again = run(game.step(near, [{ ...east, throw: 2 }, null]), [null, null], safeTicks - 2);
  assert.deepEqual(again.view.scores, [1, 0]);
  assert.equal(body(again.view.players[1]).safe, 1);
  const third = run(
    game.step(
      stage(again, [
        [-3, -3],
        [1, -3],
      ]),
      [{ ...east, throw: 3 }, null],
    ),
    [null, null],
    15,
  );
  assert.deepEqual(third.view.scores, [2, 0]);
});

test("a step aside, a crate in between and a bounce do not count", () => {
  // The ball flies to the place where the rival was.
  let aside = game.step(
    stage(duel, [
      [-3, 0],
      [3, 0],
    ]),
    [east, null],
  );
  aside = run(aside, [null, { ...idle, z: 1 }], 25);
  assert.deepEqual([aside.view.scores, body(aside.view.balls[0]).live], [[0, 0], null]);

  let hidden = game.step(
    stage(
      duel,
      [
        [-3, 0],
        [3, 0],
      ],
      [[1.8, 0]],
    ),
    [east, null],
  );
  hidden = run(hidden, [null, null], 60);
  assert.deepEqual(hidden.view.scores, [0, 0]);

  // Out of range, so the ball lands on the floor and then rolls to the rival.
  let far = game.step(
    stage(duel, [
      [-6, 0],
      [5, 0],
    ]),
    [east, null],
  );
  let closest = Infinity;
  for (let tick = 0; tick < 60; tick++) {
    far = game.step(far, [null, null]);
    const [ball, rival] = [body(far.view.balls[0]), body(far.view.players[1])];
    closest = Math.min(closest, Math.hypot(ball.x - rival.x, ball.z - rival.z));
  }
  assert(closest < 0.8, `The ball stayed ${closest} m away`);
  assert.deepEqual(far.view.scores, [0, 0]);
});

test("a courier cannot hit itself, and two hits in one tick count for both", () => {
  // The ball comes straight back from the wall.
  let own = game.step(
    stage(duel, [
      [7, 0],
      [-7, 4],
    ]),
    [east, null],
  );
  own = run(own, [{ ...idle, x: 1 }, null], 60);
  assert.deepEqual(own.view.scores, [0, 0]);

  // Two throws at the same moment meet in the middle, so put each ball next to the other courier.
  let both = game.step(
    stage(duel, [
      [-3, 0],
      [3, 0],
    ]),
    [east, west],
  );
  const world = RAPIER.World.restoreSnapshot(Buffer.from(both.snapshot, "base64"));
  both.shots.forEach(({ handle, by }) => {
    world.getRigidBody(handle).setTranslation({ x: by ? -2 : 2, y: 0.8, z: 0 }, true);
  });
  both = { ...both, snapshot: Buffer.from(world.takeSnapshot()).toString("base64") };
  world.free();
  for (let tick = 0; tick < 3; tick++) both = game.step(both, [null, null]);
  assert.deepEqual(both.view.scores, [1, 1]);
});

test("a level score at the end goes on until the next hit", () => {
  const late = change(
    stage(duel, [
      [-3, 0],
      [3, 0],
    ]),
    { clock: 1, scores: [2, 2] },
  );
  let state = run(late, [null, null], 50);
  assert.deepEqual([state.view.clock, state.view.winner, state.view.restIn], [0, null, 0]);
  state = run(game.step(state, [null, west]), [null, null], 15);
  assert.deepEqual([state.view.scores, state.view.winner], [[2, 3], 1]);
  const ahead = game.step(change(late, { scores: [2, 1] }), [null, null]);
  assert.deepEqual([ahead.view.winner, ahead.view.restIn], [0, restTicks]);
  // Both reach the goal together, so the next hit decides.
  const level = game.step(change(late, { clock: 500, scores: [5, 5] }), [null, null]);
  assert.equal(level.view.winner, null);
});

test("the result stays for six seconds, then the couriers change sides and the press numbers continue", () => {
  const start = stage(duel, [
    [-3, 0],
    [3, 0],
  ]);
  let state = game.step(change(start, { scores: [4, 0] }), [{ ...east, throw: 9 }, null]);
  while (state.view.winner === null) state = game.step(state, [null, null]);
  assert.deepEqual([state.view.scores, state.view.restIn], [[5, 0], restTicks]);
  const { clock, tick } = state.view;
  state = run(state, [null, { ...west, throw: 7 }], restTicks - 1);
  assert.deepEqual([state.view.scores, state.view.clock, state.view.round], [[5, 0], clock, 1]);
  state = game.step(state, [null, null]);
  const { view } = state;
  assert.deepEqual([view.round, view.scores, view.winner, view.clock], [2, [0, 0], null, roundTicks]);
  assert.deepEqual([view.tick, view.startIn, view.balls], [tick + restTicks, startTicks, []]);
  assert.deepEqual([game.view(state, 0).press, game.view(state, 1).press], [9, 7]);
  const first = game.initial().view.players;
  assert.deepEqual([body(view.players[0]).x, body(view.players[1]).x], [body(first[1]).x, body(first[0]).x]);
  // Both are still here, so the next round is a duel without a new command.
  assert.equal(run(state, [null, null], startTicks).view.solo, false);
});

test("a press on the tick of a new round does not act again after the countdown", () => {
  const press = { ...idle, jump: 90, throw: 91 };
  const last = change(duel, { scores: [5, 0], winner: 0, restIn: 1 });
  for (const [name, state, slot] of [
    ["the end of the result", last, 0],
    ["the end of the result", last, 1],
    ["a second courier joins", solo, 0],
    ["a second courier joins", solo, 1],
  ] as const) {
    let next = game.step(state, slot ? [idle, press] : [press, idle]);
    assert.deepEqual([next.view.round, next.view.startIn], [2, startTicks], name);
    assert.equal(game.view(next, slot).press, 91);
    next = run(next, slot ? [null, press] : [press, null], startTicks + 5);
    assert.deepEqual([next.view.startIn, next.shots], [0, []], name);
    assert(body(next.view.players[slot]).y < 0.8, name);
    // A new press still acts.
    const fresh = { ...press, throw: 92 };
    assert.equal(game.step(next, slot ? [null, fresh] : [fresh, null]).shots.length, 1);
  }
});

test("in solo play only a crate with a lantern counts, and the lantern then moves", () => {
  assert.deepEqual(solo.view.lit, [0, 3, 4]);
  const crates: Spot[] = [
    [0, 0],
    [0, 4],
  ];
  const hit = run(game.step(stage(solo, [[-4, 0]], crates), [east, null]), [null, null], 12);
  assert.deepEqual(
    [hit.view.scores, hit.view.lit],
    [
      [1, 0],
      [1, 3, 4],
    ],
  );
  const dark = run(game.step(stage(solo, [[-4, 4]], crates), [east, null]), [null, null], 12);
  assert.deepEqual(
    [dark.view.scores, dark.view.lit],
    [
      [0, 0],
      [0, 3, 4],
    ],
  );
  // The empty place of the rival stops no ball and no courier.
  const place = body(solo.view.players[1]);
  const through = run(stage(solo, [[place.x - 2, place.z]]), [{ ...idle, x: 1 }, null], 20);
  assert(body(through.view.players[0]).x > place.x);

  const late = game.step(change(solo, { clock: 1, scores: [3, 0] }), [null, null]);
  assert.deepEqual([late.view.winner, late.view.restIn], [null, restTicks]);
  // A second courier starts a new duel.
  const joined = game.step(hit, [null, idle]);
  assert.deepEqual([joined.view.round, joined.view.solo, joined.view.scores], [2, false, [0, 0]]);
});

test("a throw turns to a target within 15 degrees and 10 m, but does not lead it", () => {
  const from = { x: 0, y: 0.75, z: 0, dx: 1, dz: 0 };
  const at = (degrees: number, gap: number) => ({
    x: gap * Math.cos((degrees * Math.PI) / 180),
    y: 0.75,
    z: gap * Math.sin((degrees * Math.PI) / 180),
  });
  assert.equal(aim(from, [at(14, 5)]).target, 0);
  assert.equal(aim(from, [at(-14, 9.9)]).target, 0);
  for (const miss of [at(16, 5), at(0, 10.1), at(180, 5)]) {
    const { x, y, z, target } = aim(from, [miss]);
    assert.deepEqual([x, y, z, target], [12, 3, 0, -1]);
  }
  assert.equal(aim(from, [undefined, at(10, 5), at(4, 8)]).target, 2);
  assert(Math.abs(Math.hypot(aim(from, [at(14, 5)]).x, aim(from, [at(14, 5)]).z) - 12) < 1e-9);
});
