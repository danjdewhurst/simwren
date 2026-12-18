import { instance } from "../examples/studio/viewport.ts";
import { Vector3 } from "three";
import assert from "node:assert/strict";
import { createMatch } from "../src/server/match.ts";
import test from "node:test";
import { createGame, type State, type Move } from "../examples/studio/game.ts";
import { momentum } from "../examples/studio/momentum.ts";
import { simulate } from "../src/game.ts";
import { type Placement, parseLevel } from "../src/level3d.ts";

test("Studio momentum yard: slide, roll, stack and replay after JSON transport", () => {
  const game = createGame(momentum);
  const replay = createGame(parseLevel(JSON.parse(JSON.stringify(momentum))));
  const frames = Array.from({ length: 240 }, (_, i) => [i < 8 ? { x: 1, z: 0 } : null, null]);
  const match = createMatch<State, Move, State>(game);
  const initial = match.snapshot(0, [true, true]).state;
  let live = initial,
    restored = replay.initial();
  const stack = [];
  for (const [i, frame] of frames.entries()) {
    for (const [slot, input] of frame.entries()) match.queue(slot, input);
    match.advance();
    live = match.snapshot(0, [true, true]).state;
    restored = replay.step(JSON.parse(JSON.stringify(restored)), JSON.parse(JSON.stringify(frame)));
    assert.deepEqual(restored, live, "tick " + (i + 1));
    if (i === 0) {
      assert.equal(live.objects[0]?.x, 4.25);
      assert.equal(live.objects[0]?.vx, 4.85);
      assert((live.objects[1]?.rollZ ?? 0) < 0);
    }
    if (i >= 40) stack.push(live.objects.slice(2));
  }
  assert.deepEqual(initial, game.initial());
  assert.deepEqual(simulate(replay, frames), live);
  assert.deepEqual(
    live.objects.slice(2).map(o => o.y),
    [2, 1, 0],
  );
  for (const tick of stack) assert.deepEqual(tick, stack[0]);
  const [crate, ball] = live.objects;
  assert(crate && ball && crate.x > 8 && ball.x > crate.x && ball.x < 19.5);
  assert.equal(crate.vx, 0);
  assert.equal(ball.vx, 0);
});

const body = {
  asset: "crate",
  role: "dynamic",
  x: 4,
  z: 10,
  mass: 0.25,
  friction: 0,
  impulseX: 20,
  bounce: 1,
} as const;
function launch(...objects: Placement[]) {
  const game = createGame({ ...momentum, objects });
  return game.step(game.initial(), [null, null]).objects[0];
}
test("80 m/s sweeps stop at narrow walls, bodies and reserved players", () => {
  for (const wall of [
    { asset: "crate", x: 6, z: 10, scale: 0.25 },
    { ...body, x: 6, impulseX: 0 },
  ]) {
    const hit = launch(body, wall);
    assert(hit && hit.x > 4.9 && hit.x <= 5.376);
    assert.equal(hit.vx, -80);
  }
  const hit = launch({ ...body, impulseX: -20 });
  assert(hit && hit.x >= 2.819 && hit.x < 2.821);
  assert.equal(hit.vx, 80);
});

test("mass controls player pushes and friction stops drift", () => {
  for (const mass of [1, 5]) {
    const game = createGame({ ...momentum, objects: [{ ...body, x: 3, impulseX: 0, mass, friction: 1 }] });
    const next = game.step(game.initial(), [{ x: 1, z: 0 }, null]);
    assert.equal(next.players[0]?.x, 2);
    assert.equal(next.objects[0]?.vx, 5 / mass - 0.5);
  }
  assert.equal(launch({ ...body, impulseX: 0, impulseZ: 1 })?.z, 10.2);
  assert.equal(launch({ asset: "crate", role: "dynamic", x: 3, z: 10 })?.vx, undefined);
});

test("level validation bounds all momentum controls", () => {
  for (const invalid of [
    { mass: 0 },
    { friction: 1.1 },
    { impulseX: 21 },
    { impulseZ: -21 },
    { mass: NaN },
  ]) {
    assert.throws(() => parseLevel({ ...momentum, objects: [{ ...body, ...invalid }] }), /objects\[0\]/);
  }
});

test("a fast sweep checks the crest even between equally spaced samples", () => {
  const level = structuredClone(momentum);
  const row = level.heights[10];
  assert(row);
  row[5] = 0.5;
  level.objects = [{ ...body, elevation: 0.17, impulseX: 10.25 }];
  const game = createGame(level);
  const hit = game.step(game.initial(), [null, null]).objects[0];
  assert(hit && hit.x < 5 && hit.x > 4.9);
  assert.equal(hit.vx, -41);
});

test("a push adds only the impulse needed and never brakes a faster body", () => {
  for (const [impulseX, speed] of [
    [-1, 4],
    [4, 5],
    [20, 20],
  ] as const) {
    const game = createGame({ ...momentum, objects: [{ ...body, x: 3, mass: 1, impulseX }] });
    const next = game.step(game.initial(), [{ x: 1, z: 0 }, null]);
    assert.equal(next.objects[0]?.vx, speed);
  }
});

test("tiny impulses cannot introduce signed zero into replay state", () => {
  const game = createGame({
    ...momentum,
    objects: [{ ...body, mass: 100, impulseX: -Number.MIN_VALUE, impulseZ: -Number.MIN_VALUE }],
  });
  const initial = game.initial();
  assert.deepEqual(initial, JSON.parse(JSON.stringify(initial)));
});

test("the ball and its band rotate around the collider centre", () => {
  const object = momentum.objects[1],
    asset = momentum.assets[0];
  assert(object && asset);
  const item = instance({ ...object, scale: 1.5, rotation: 90 }, asset, []);
  const state = createGame(momentum).initial().objects[1];
  assert(state);
  for (const angle of [0, Math.PI / 2, Math.PI]) {
    item.update({ ...state, rollZ: angle }, 0);
    const centres: number[][] = [];
    item.group.traverse(node => {
      if (node.type === "Mesh") centres.push(node.getWorldPosition(new Vector3()).toArray());
    });
    assert.deepEqual(centres, [
      [4, 0.75, 8],
      [4, 0.75, 8],
    ]);
  }
});

test("an exact 0.32 m climb clears a diagonal seam despite roundoff", () => {
  const level = structuredClone(momentum);
  const a = level.heights[10],
    b = level.heights[11];
  assert(a && b);
  a[5] = b[4] = 1;
  level.objects = [{ ...body, mass: 1, elevation: 0.5, impulseX: 10, impulseZ: 3.6, bounce: 0 }];
  const end = simulate(createGame(level), [
    [null, null],
    [null, null],
  ]);
  assert.equal(end.objects[0]?.x, 5);
});
