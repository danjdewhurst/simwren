import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { archive } from "../examples/studio/archive.ts";
import { createGame, projectGame, type State, type Command } from "../examples/studio/game.ts";
import { momentum } from "../examples/studio/momentum.ts";
import { editPrefab } from "../examples/studio/prefabs.ts";
import { analyseProjectRoutes } from "../examples/studio/routes.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { transform } from "../examples/studio/transform.ts";
import { openWorkspace } from "../examples/studio/workspace.ts";
import { simulate, type Snapshot } from "../src/game.ts";
import { parseLevel, type Placement } from "../src/level3d.ts";
import { parseProject, projectLevel, readProject } from "../src/project3d.ts";

const right = { x: 1, z: 0 };
const post = { asset: "crate", x: 3, z: 8, group: "gate" };
const body = { asset: "crate", role: "dynamic", x: 3, z: 10 } as const;
const gate = { ...body, group: "gate", joint: "hinge", anchorX: 0, anchorZ: -2, limit: 35 } as const;
const deck = { ...gate, joint: "suspension", limit: 0.15, elevation: 0.25 } as const;
const level = (...objects: Placement[]) => ({ ...momentum, objects });
const idle = Array.from({ length: 30 }, () => [null, null]);
test("hinges conserve arm length, stop at the angular limit and respect swept obstacles", () => {
  const game = createGame(level(gate, post));
  const before = game.initial();
  const first = game.step(before, [right, null]);
  assert.deepEqual(before, game.initial());
  const moved = first.objects[0];
  assert(moved && moved.x > 3 && moved.z < 10);
  const end = simulate(game, [[right, null], ...idle]).objects[0];
  assert(end);
  assert(Math.abs(Math.hypot(end.x - 3, end.z - 8) - 2) < 1e-9);
  assert.equal(end.yaw, (35 * Math.PI) / 180);
  const fast = { ...gate, mass: 0.25, impulseX: 20, limit: 120 };
  const blocked = createGame(level(fast, post, { asset: "crate", scale: 0.25, x: 5, z: 9 }));
  const stopped = blocked.step(blocked.initial(), [null, null]).objects[0];
  assert(stopped && stopped.x > 3 && stopped.x < 5 && stopped.omega === 0);
  const loose = createGame(level({ ...gate, breakImpulse: 5 }, post));
  const released = simulate(loose, [[right, null], ...idle]);
  assert(released.objects[0]?.broken);
  assert((released.objects[0]?.x ?? 0) > 5);
  assert.deepEqual(released.debris, []);
});

test("a gate that breaks at an angle beside its post can move away, but not through the post", () => {
  const [crate] = momentum.assets;
  assert(crate);
  const game = createGame({
    ...momentum,
    assets: [
      { ...crate, id: "rock", width: 0.85, depth: 0.85 },
      { ...crate, width: 0.2, depth: 0.79 },
    ],
    spawns: [
      { x: 7, z: 9 },
      { x: 2, z: 2 },
    ],
    objects: [
      { asset: "rock", x: 8, z: 8 },
      { ...body, x: 8, z: 9, joint: "hinge", anchorX: 0, anchorZ: -1, limit: 45, mass: 4, breakImpulse: 6 },
    ],
  });
  const push = [right, null];
  let broken = game.initial();
  for (let i = 0; i < 20 && !broken.objects[1]?.broken; i++) broken = game.step(broken, push);
  const free = broken.objects[1];
  assert(free?.broken && free.yaw === Math.PI / 4);
  const walked = Array.from({ length: 40 }, () => push).reduce((s, f) => game.step(s, f), broken);
  assert((walked.objects[1]?.x ?? 0) > free.x + 1);
  const slide = (vx: number, vz: number) => {
    const start = structuredClone(broken);
    Object.assign(start.objects[1] ?? {}, { vx, vz });
    const end = idle.reduce((s, f) => game.step(s, f), start).objects[1];
    assert(end);
    return { x: end.x - free.x, z: end.z - free.z };
  };
  assert(slide(5, 0).x > 1);
  assert(slide(0, 5).z > 1);
  assert(slide(5, 5).z > 1);
  // The near face of the gate is 0.01 m from the corner of the post.
  for (const speed of [5, 80]) {
    const { x, z } = slide(-speed, -speed);
    assert(x > -0.02 && x <= 0 && z > -0.02 && z <= 0, `${x}, ${z}`);
  }
});

test("a rider compresses the spring to its stop, rises with it or overloads the cable", () => {
  const game = createGame(level(deck, post));
  const loaded = simulate(game, [[right, null], ...idle]);
  assert.equal(loaded.objects[0]?.y, 0.1);
  assert.equal(loaded.players[0]?.y, 0.1);
  const unloaded = idle.reduce((s, f) => game.step(s, f), game.step(loaded, [{ x: -1, z: 0 }, null]));
  assert((unloaded.objects[0]?.y ?? 0) > 0.249);
  const weak = createGame(level({ ...deck, breakImpulse: 2 }, post));
  const waiting = simulate(weak, idle);
  assert.equal(waiting.objects[0]?.broken, undefined);
  const dropped = weak.step(waiting, [right, null]);
  assert.equal(dropped.objects[0]?.broken, true);
  assert.equal(dropped.debris?.length, 1);
  assert.equal(simulate(weak, [[right, null], ...idle]).players[0]?.y, 0);
});

test("reject missing, movable, self and invalid anchors, limits and thresholds", () => {
  for (const patch of [
    { joint: "rope" },
    { joint: undefined },
    { role: "door" },
    { shape: "ball" },
    { limit: 0 },
    { limit: 181 },
    { limit: undefined },
    { anchorX: 0.5 },
    { anchorZ: 0 },
    { anchorZ: -1 },
    { breakImpulse: 0 },
    { breakImpulse: Infinity },
    { ...deck, elevation: 1 },
    { ...deck, impulseZ: 1 },
    { ...deck, limit: 6 },
  ]) {
    assert.throws(() => parseLevel({ ...momentum, objects: [{ ...gate, ...patch }, post] }));
  }
  assert.throws(() => parseLevel(level(gate)), /Missing static anchor/);
  assert.throws(() => parseLevel(level(gate, { ...post, role: "dynamic" })), /Missing static anchor/);
});

test("rotated copies and prefab overrides keep local anchors through delete, reload and export", async () => {
  const source = level(gate, post);
  const saved = editPrefab(openWorkspace(parseProject(source)), gate, { action: "save", name: "Gate" });
  const copy = editPrefab(saved, gate, { action: "duplicate", to: { x: 8, z: 10 }, independent: false });
  const moved = editPrefab(copy, { x: 8, z: 10 }, { action: "override", changes: { limit: 60 } });
  const scene = moved.project.levels[0];
  assert(scene);
  const pivot = { x: 8, z: 10 };
  transform({ ...scene, assets: momentum.assets, version: 1 }, pivot, pivot, "rotate");
  const restored = readProject(JSON.stringify(moved.project));
  const objects = projectLevel(restored).objects;
  assert.equal(objects[2]?.limit, 60);
  assert.equal(objects[3]?.x, 6);
  const deleted = editPrefab(openWorkspace(restored), pivot, { action: "erase" });
  assert.deepEqual(deleted.project, saved.project);
  assert.equal(projectLevel(restored).objects.length, 4);
  const tar = await archive(new ArrayBuffer(0), restored).text();
  assert.deepEqual(parseLevel(JSON.parse(tar.slice(512, tar.indexOf("\0", 512)))).objects, objects);
});

test("fast projectiles and simultaneous drops shatter once with bounded debris", () => {
  const wall = { ...body, x: 6, breakImpulse: 10 };
  const shot = createGame(level({ ...body, mass: 0.25, impulseX: 20 }, wall));
  const hit = shot.step(shot.initial(), [null, null]);
  assert.equal(hit.objects[1]?.broken, true);
  const drops = createGame(
    level(
      ...Array.from({ length: 12 }, (_, i) => ({
        ...body,
        x: 3 + i,
        z: 4,
        elevation: 0.01,
        breakImpulse: 0.4,
      })),
    ),
  );
  const burst = drops.step(drops.initial(), [null, null]);
  assert(burst.objects.every(o => o.broken));
  assert.equal(burst.debris?.length, 8);
  assert.equal(burst.debris?.[0]?.y, 0);
  assert.deepEqual(idle.reduce((s, f) => drops.step(s, f), burst).debris, []);
  assert.equal(burst.debris?.[0]?.age, 0);
});

const first = parseProject(
  level(
    { ...body, x: 4, breakImpulse: 5 },
    { ...gate, x: 4, z: 8, breakImpulse: 5 },
    { ...post, x: 4, z: 6 },
  ),
).levels[0];
const course = parseProject({
  projectVersion: 1,
  assets: momentum.assets,
  start: "a",
  levels: [
    { ...first, id: "a", exits: [{ x: 6, z: 10, destination: "b", spawn: 0, condition: "touch" }] },
    { ...first, id: "b", objects: [] },
  ],
});
test("a verified route crosses shattered debris to a team exit", () => {
  const route = analyseProjectRoutes(course).routes[0];
  assert(route && route.status === "solved");
  assert.equal(simulate(projectGame(course), route.frames).checkpoint?.level, "b");
});
test("both sockets and JSON replay agree on the break tick and checkpoint retry", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { server, sockets } = createStudioHost(course);
  t.after(() => {
    for (const s of sockets.clients) s.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const join = () => new WebSocket("ws://127.0.0.1:" + address.port + "/play");
  const read = async (s: WebSocket): Promise<Snapshot<State>> =>
    JSON.parse((await once(s, "message", { signal: AbortSignal.timeout(4000) }))[0].toString());
  const a = join();
  await read(a);
  const update = read(a),
    b = join();
  const [one, two] = await Promise.all([update, read(b)]);
  assert.notEqual(one.slot, two.slot);
  const game = projectGame(readProject(JSON.stringify(course)));
  let replay = game.initial();
  const commands: Command[] = [...Array(9).fill(right), "retry"];
  for (const [i, command] of commands.entries()) {
    a.send(JSON.stringify(command));
    b.send(JSON.stringify(right));
    a.ping();
    b.ping();
    await Promise.all([once(a, "pong"), once(b, "pong")]);
    const snapshots = Promise.all([read(a), read(b)]);
    t.mock.timers.tick(50);
    const [left, rightView] = await snapshots;
    replay = game.step(JSON.parse(JSON.stringify(replay)), [command, right]);
    assert.equal(left.tick, i + 1);
    assert.equal(left.tick, rightView.tick);
    assert.deepEqual(left.state, rightView.state);
    assert.deepEqual(left.state, replay);
    assert.equal(!!replay.objects[0]?.broken, i >= 4 && i < 9);
    assert.equal(!!replay.objects[1]?.broken, i >= 4 && i < 9);
    if (i >= 4 && i < 9)
      assert.deepEqual(
        replay.debris?.map(d => d.age),
        [i - 4, i - 4],
      );
  }
  assert.equal(replay.debris, undefined);
  assert.equal(replay.players[0]?.x, 2);
});

test("a swept ball hits a turned hinge away from the midpoint of its path", () => {
  const game = createGame(
    level(
      { ...gate, x: 6, z: 6, impulseX: 1, breakImpulse: 10 },
      { ...post, x: 6, z: 4 },
      { ...body, z: 6, scale: 0.25, shape: "ball", mass: 0.25, impulseX: 20 },
    ),
  );
  const result = game.step(game.initial(), [null, null]);
  assert(result.objects[0]?.broken);
  assert((result.objects[2]?.x ?? 7) < 6);
});

test("the hinge arc accounts for small colliders and vertical clearance", () => {
  const fast = { ...gate, x: 6, z: 8, mass: 0.25, impulseX: 20, limit: 91 };
  const pivot = { ...post, x: 6, z: 6 };
  const tiny = createGame({
    ...level({ ...fast, scale: 0.25 }, pivot, { asset: "crate", x: 8, z: 6, scale: 0.25 }),
    assets: momentum.assets.map(a => ({ ...a, width: 0.1, depth: 0.1 })),
  });
  const stopped = tiny.step(tiny.initial(), [null, null]).objects[0];
  assert(stopped && stopped.omega === 0 && (stopped.yaw ?? Infinity) < Math.PI / 2);
  const high = createGame(level({ ...fast, elevation: 2 }, pivot, { ...body, x: 7, z: 8, mass: 1 }));
  assert((high.step(high.initial(), [null, null]).objects[0]?.yaw ?? 0) > 1);
});

test("a higher step shields a lower deck from rider load", () => {
  const game = createGame(
    level(
      { ...deck, x: 4, elevation: 0.1, limit: 0.05, breakImpulse: 2 },
      { ...post, x: 4 },
      { asset: "crate", x: 3, z: 10, scale: 0.25 },
    ),
  );
  const result = simulate(
    game,
    Array.from({ length: 5 }, () => [right, null]),
  );
  assert.equal(result.players[0]?.y, 0.25);
  assert.equal(result.objects[0]?.broken, undefined);
});

test("a moving obstacle emits debris at impact", () => {
  const game = createGame(
    level({ ...body, mass: 0.25, impulseX: 20, breakImpulse: 10 }, { asset: "crate", x: 7, z: 10 }),
  );
  const result = game.step(game.initial(), [null, null]);
  assert(Math.abs((result.debris?.[0]?.x ?? 0) - 6) < 0.00001);
});

test("a rebounding crate stops at the underside of a moving hinge", () => {
  const game = createGame(
    level(
      { ...post, x: 6, z: 6 },
      { ...gate, x: 6, z: 8, elevation: 2, mass: 1, impulseX: 4, limit: 90 },
      { ...body, x: 8, z: 6, elevation: 1.8, mass: 1, bounce: 1 },
    ),
  );
  const result = simulate(game, idle.slice(0, 18));
  const [, hinge, crate] = result.objects;
  assert(hinge && crate && crate.y + 1 <= hinge.y);
  assert(crate.vy < 0 && (hinge.omega ?? 0) > 0);
});

test("a crate that climbs a slope stops before it enters a raised hinge", () => {
  const heights = momentum.heights.map(row => row.map((_, x) => (x >= 10 ? 0.5 : x === 9 ? 0.25 : 0)));
  const game = createGame({
    ...level(
      { asset: "crate", x: 10, z: 8 },
      {
        asset: "crate",
        x: 10,
        z: 6,
        role: "dynamic",
        joint: "hinge",
        anchorX: 0,
        anchorZ: 2,
        limit: 60,
        elevation: 0.8,
      },
      { asset: "crate", x: 6, z: 6, role: "dynamic", mass: 1, friction: 0.15, impulseX: 4 },
    ),
    heights,
    spawns: [
      { x: 9, z: 3 },
      { x: 2, z: 4 },
    ],
  });
  let state = game.initial();
  for (let tick = 0; tick < 60; tick++) state = game.step(state, [null, null]);
  const [, hinge, crate] = state.objects;
  assert(hinge && crate && crate.x > 9 && crate.y + 1 <= hinge.y);
  // The crate still moves when a player pushes it out.
  for (let tick = 0; tick < 60; tick++) state = game.step(state, [{ x: 0, z: 1 }, null]);
  assert((state.objects[2]?.z ?? 0) > 6.5);
});
