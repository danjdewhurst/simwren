import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { createGame, projectGame, type State } from "../examples/studio/game.ts";
import { momentum } from "../examples/studio/momentum.ts";
import { navigation } from "../examples/studio/navigation.ts";
import { analyseProjectRoutes } from "../examples/studio/routes.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { simulate, type Snapshot } from "../src/game.ts";
import { compileLevel, parseLevel, type Level } from "../src/level3d.ts";
import { parseProject, projectLevel, readProject } from "../src/project3d.ts";

const right = { x: 1, z: 0 };
const npc: NonNullable<Level["npc"]> = { x: 4, z: 6, behaviour: "patrol", waypoints: [{ x: 8, z: 6 }] };
const flat: Level = { ...momentum, npc, objects: [] };
const wait = Array.from({ length: 16 }, () => [null, null]);
function preview(level: Level) {
  return navigation(compileLevel(level), level.objects, npc).preview()[0]?.path;
}
test("the patrol follows walkable slopes, returns home and waits at steep ridges", () => {
  const ridge = (rise: number) => ({
    ...flat,
    heights: flat.heights.map(row => row.map((_, x) => (x === 6 ? rise : 0))),
  });
  const game = createGame(ridge(0.75));
  const start = game.initial();
  assert.deepEqual(game.step(start, [null, null]).npc, { ...start.npc, x: 4.25 });
  assert.deepEqual(start, game.initial());
  assert.equal(simulate(game, wait.slice(0, 8)).npc?.y, 0.75);
  assert.equal(simulate(game, wait).npc?.x, 8);
  assert.equal(simulate(game, [...wait, ...wait]).npc?.x, 4);
  assert.deepEqual(preview(ridge(1)), []);
  assert.deepEqual(simulate(createGame(ridge(1)), wait).npc, start.npc);
  assert.deepEqual(
    simulate(createGame({ ...flat, npc: { ...npc, behaviour: "idle" } }), wait).npc,
    start.npc,
  );
});
const wall = Array.from({ length: 15 }, (_, i) => ({ asset: "crate", x: 6, z: i + 1 }));
const door: Level = {
  ...flat,
  objects: [
    ...wall.map(o => (o.z === 6 ? { ...o, role: "door" as const } : o)),
    { asset: "crate", x: 3, z: 10, role: "switch" },
  ],
};
test("routes detour around colliders and resume on the tick a switch opens a closed door", () => {
  assert.equal(preview({ ...flat, objects: [{ asset: "crate", x: 6, z: 6 }] })?.length, 7);
  assert.deepEqual(preview({ ...flat, objects: wall }), []);
  assert.deepEqual(preview(door), []);
  const game = createGame(door);
  const start = game.initial();
  const blocked = game.step(start, [null, null]);
  assert.deepEqual(blocked.npc, start.npc);
  const open = game.step(blocked, [right, null]);
  assert.equal(open.objects[5]?.active, true);
  assert.equal(open.npc?.x, 4.25);
  assert.deepEqual(game.step(start, [null, null]), blocked);
  assert.equal(simulate(game, [[right, null], ...wait.slice(1)]).npc?.x, 8);
});
test("a route includes its start and prefers east, west, south, north on ties", () => {
  const paths = navigation(compileLevel(flat), [], { ...npc, waypoints: [{ x: 5, z: 7 }] }).preview();
  assert.deepEqual(
    paths.map(p => p.path.map(({ x, z }) => [x, z])),
    [
      [
        [4, 6],
        [5, 6],
        [5, 7],
      ],
      [
        [5, 7],
        [4, 7],
        [4, 6],
      ],
    ],
  );
});
test("a door stays open around a patrol and closes behind it", () => {
  const game = createGame(door);
  const forward = Array.from({ length: 8 }, () => [right, null]);
  const back = [{ x: -1, z: 0 }, null];
  const crossing = simulate(game, [...forward, back]);
  assert.equal(crossing.objects[15]?.active, false);
  assert.equal(crossing.objects[5]?.active, true);
  assert.equal(crossing.npc?.x, 6.25);
  const cleared = simulate(game, [...forward, back, ...wait]);
  assert.equal(cleared.objects[5]?.active, false);
  assert.equal(cleared.npc?.x, 8);
});
test("NPC data survives project validation and route replay, invalid starts and oversized paths fail", () => {
  const project = parseProject({ ...flat, gems: [{ x: 3, z: 10 }] });
  assert.deepEqual(projectLevel(readProject(JSON.stringify(project))).npc, npc);
  const route = analyseProjectRoutes(project).routes[0];
  assert(route?.status === "solved");
  const end = simulate(projectGame(project), route.frames);
  assert(end.won);
  assert((end.npc?.x ?? 0) > 4);
  for (const patch of [
    { x: 0 },
    { z: 6.5 },
    { behaviour: "run" },
    { waypoints: [{ x: 20, z: 1 }] },
    { waypoints: Array(17).fill(npc) },
  ]) {
    assert.throws(() => parseLevel({ ...flat, npc: { ...npc, ...patch } }), /npc/);
  }
  assert.throws(() => parseLevel({ ...flat, objects: wall, npc: { ...npc, x: 6 } }), /NPC/);
});
test("chase follows a moving player and both clients match JSON replay every tick", async t => {
  const course = parseProject({ ...flat, npc: { ...npc, x: 4, z: 10, behaviour: "chase" } });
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
  assert(!game.accepts({ ...right, npc: { x: 5, z: 6 } }));
  assert.deepEqual(game.step(replay, [null, null]).npc, replay.npc);
  const commands = Array(20).fill(right);
  for (const [i, command] of commands.entries()) {
    a.send(JSON.stringify(command));
    a.ping();
    await once(a, "pong");
    const snapshots = Promise.all([read(a), read(b)]);
    t.mock.timers.tick(50);
    const [left, rightView] = await snapshots;
    replay = game.step(JSON.parse(JSON.stringify(replay)), [command, null]);
    assert.equal(left.tick, i + 1);
    assert.deepEqual(left.state, rightView.state);
    assert.deepEqual(left.state, replay);
    if (i === 0) assert.equal(replay.npc?.x, 3.75);
  }
  assert((replay.npc?.x ?? 0) > 4);
});

test("a patrol respects a released hinge until the body clears its path, even in snow", () => {
  const level = parseLevel({
    ...flat,
    appearance: { sun: "east", fog: "mist", particles: "snow", shadows: "low", reduced: false },
    objects: wall.map(o =>
      o.z === 6
        ? { ...o, role: "dynamic", joint: "hinge", anchorX: 0, anchorZ: -2, limit: 35, breakImpulse: 5 }
        : o,
    ),
  });
  const route = navigation(compileLevel(level), level.objects, npc);
  const state = createGame(level).initial();
  const hinge = state.objects[5];
  assert(hinge);
  hinge.broken = true;
  hinge.yaw = Math.PI / 6;
  route.advance(state);
  assert.equal(state.npc?.x, 4);
  hinge.x = 10;
  route.advance(state);
  assert.equal(state.npc?.x, 4.25);
});

test("pushed, sliding and swinging bodies cannot trap a patrol", () => {
  const crate = { asset: "crate", role: "dynamic", x: 3, z: 10 } as const;
  const patrol = { ...npc, z: 10, waypoints: [{ x: 8, z: 10 }] };
  for (const objects of [
    [crate],
    [{ ...crate, mass: 1, impulseX: 10 }],
    [
      { ...crate, joint: "hinge" as const, anchorX: 0, anchorZ: -2, limit: 90, impulseX: 10 },
      { asset: "crate", x: 3, z: 8 },
    ],
  ]) {
    const game = createGame({ ...flat, npc: patrol, objects });
    const result = game.step(game.initial(), [right, null]);
    assert.equal(result.npc?.x, 4.25);
    assert((result.objects[0]?.x ?? 4) <= 3.180001);
  }
});

test("both legs of an invalid waypoint and a duplicate stop are blocked", () => {
  for (const terrain of [
    { heights: flat.heights.map(row => row.map((_, x) => (x === 7 ? 1 : 0))) },
    { objects: [{ asset: "crate", x: 6, z: 6 }] },
  ]) {
    const stop = { x: 6, z: 6 };
    const course = { ...flat, ...terrain };
    const paths = navigation(compileLevel(course), course.objects, {
      ...npc,
      waypoints: [stop, stop, { x: 4, z: 7 }],
    }).preview();
    assert.deepEqual(
      paths.map(p => p.path.length > 0),
      [false, false, false, true],
    );
  }
});

test("chase chooses the nearer player and breaks equal distances by slot", () => {
  const game = createGame({ ...flat, npc: { ...npc, x: 2, z: 9, behaviour: "chase" } });
  const still = { x: 0, z: 0 };
  assert.equal(game.step(game.initial(), [still, still]).npc?.z, 9.25);
  assert.equal(game.step(game.initial(), [right, still]).npc?.z, 8.75);
});
