import { networkInput } from "../examples/studio/controls.ts";
import { analyseProjectRoutes } from "../examples/studio/routes.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { editPrefab } from "../examples/studio/prefabs.ts";
import { archive } from "../examples/studio/archive.ts";
import { finished, projectGame, type State, type Command } from "../examples/studio/game.ts";
import { hostedPlayerGame, playerGame } from "../examples/studio/player-game.ts";
import { crossroads } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { editLevel, editProject, openWorkspace } from "../examples/studio/workspace.ts";
import { simulate, type Snapshot } from "../src/game.ts";
import { parseProject, projectLevel, readProject } from "../src/project3d.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";
import { replayTrace } from "../src/testing/replay.ts";

const right = { x: 1, z: 0 };
const gate = { x: 4, z: 4, condition: "complete", destination: "end", spawn: 1 };
const island = {
  name: "First",
  spawns: puzzle.spawns,
  heights: puzzle.heights,
  objects: [],
  gems: [{ x: 3, z: 4 }],
};
const course = {
  projectVersion: 1,
  assets: puzzle.assets,
  start: "first",
  levels: [
    { ...island, id: "first", exits: [gate] },
    { ...island, id: "end", name: "Last", gems: [{ x: 3, z: 8 }] },
  ],
};
const steps = (n: number, both = false) => Array.from({ length: n }, () => [right, both ? right : null]);

test("exit references survive edits but never leak into a standalone level", () => {
  const project = readProject(JSON.stringify(course));
  const level = projectLevel(project);
  assert(!("exits" in level));
  const edited = editLevel(openWorkspace(project), { ...level, name: "Changed" });
  assert.deepEqual(edited.project.levels[0]?.exits, [gate]);
  assert.throws(() => editProject({ ...edited, active: "end" }, "deleteLevel"), /remove the exit/);
  for (const bad of [
    { destination: "first" },
    { destination: "missing" },
    { spawn: 2 },
    { spawn: "0" },
    { condition: "win" },
    { x: 2 },
    { x: 0 },
    { extra: true },
  ]) {
    assert.throws(() =>
      parseProject({
        ...course,
        levels: [course.levels[1], { ...course.levels[0], exits: [{ ...gate, ...bad }] }],
      }),
    );
  }
  assert.throws(
    () =>
      parseProject({
        ...course,
        levels: [{ ...course.levels[0], objects: [{ asset: "crate", x: 4, z: 4 }] }, course.levels[1]],
      }),
    /walkable/,
  );
  assert.throws(
    () =>
      parseProject({ ...course, levels: [{ ...course.levels[0], exits: [gate, gate] }, course.levels[1]] }),
    /Duplicate exit/,
  );
});

test("a linked project retains prefab metadata and publishes only reachable resolved objects", async () => {
  const project = parseProject({
    ...course,
    levels: [
      { ...course.levels[0], objects: [{ asset: "crate", x: 12, z: 8 }] },
      { ...course.levels[1], exits: [{ ...gate, destination: "first" }] },
      { ...island, id: "private", name: "Private island" },
    ],
  });
  const saved = editPrefab(
    openWorkspace(project),
    { x: 12, z: 8 },
    { action: "save", name: "Secret template" },
  );
  const updated = editLevel(saved, { ...projectLevel(saved.project), name: "New name" });
  const reopened = readProject(JSON.stringify(updated.project));
  assert.deepEqual(reopened.levels[0]?.instances, saved.project.levels[0]?.instances);
  assert.deepEqual(reopened.levels[0]?.exits, [gate]);
  const tar = await archive(new ArrayBuffer(0), reopened).text();
  assert.doesNotMatch(tar, /Private island|Secret template|instances/);
  const data = readProject(tar.slice(512, tar.indexOf("\0", 512)));
  assert.deepEqual(
    data.levels.map(l => l.id),
    ["first", "end"],
  );
  assert.deepEqual(data.levels[0]?.objects, reopened.levels[0]?.objects);
});

test("two simultaneous exits choose slot zero once, regardless of exit order", () => {
  const project = parseProject({
    ...course,
    levels: [
      { ...course.levels[0], exits: [{ ...gate, z: 8, destination: "third", condition: "touch" }, gate] },
      { ...course.levels[1], exits: [{ ...gate, x: 3, z: 8, destination: "third", condition: "touch" }] },
      { ...island, id: "third" },
    ],
  });
  const game = projectGame(project);
  const before = simulate(game, steps(6, true));
  const saved = structuredClone(before);
  const after = game.step(before, [right, right]);
  assert.deepEqual(before, saved);
  assert.equal(before.checkpoint?.unlocked, true);
  assert.equal(after.checkpoint?.level, "end");
  assert.deepEqual(after.players, [
    { x: 2, y: 0, z: 8 },
    { x: 2, y: 0, z: 4 },
  ]);
  assert.deepEqual(after.joined, [true, true]);
  assert.deepEqual(after.collected, [false]);
  assert.equal(game.step(after, [null, null]).checkpoint?.level, "end");
  assert.equal(
    simulate(
      game,
      steps(7).map(() => [null, right]),
    ).checkpoint?.level,
    "third",
  );
});

test("solo and host replay all frames of a two-level win, retry and restart", () => {
  const project = parseProject(course);
  const host = projectGame(project);
  const solo = projectGame(project, true);
  const trace = createTraceRecorder<State, Command>("studio", "exits-1", solo.initial());
  let state = solo.initial();
  const frames: (Command | null)[][] = [...steps(9), ["retry", null], ...steps(2), [null, null]];
  for (const [i, frame] of frames.entries()) {
    state = solo.step(state, frame);
    trace.record(frame, state);
    // A win that opens an exit is not the final result.
    if (i === 1) assert.deepEqual([state.checkpoint?.unlocked, state.won], [true, false]);
    if (i === 8) assert.equal(state.won, true);
    if (i === 9) assert.deepEqual(state, { ...simulate(host, steps(7)) });
  }
  assert(state.won);
  assert.equal(state.checkpoint?.level, "end");
  assert.deepEqual(simulate(host, frames), state);
  assert(replayTrace(host, JSON.parse(JSON.stringify(trace.snapshot())), "exits-1").ok);
  assert.deepEqual(host.step(state, ["retry", "restart"]), host.initial());
  assert(!host.accepts({ x: 0, z: 0, checkpoint: "end" }));
  // A plain level takes the command too. The player rules refuse it during a match.
  assert(projectGame(parseProject(puzzle)).accepts("retry"));
});

const failing = structuredClone(puzzle);
for (const handler of failing.rules?.handlers ?? []) handler.actions = [{ outcome: "loss" }];

test("a finished plain level starts again, and a running one refuses a reset", () => {
  for (const [level, command] of [
    [puzzle, "restart"],
    [failing, "retry"],
    [puzzle, "again"],
    [failing, "again"],
  ] as const) {
    const project = parseProject(level);
    const game = playerGame(project);
    const allowed = (state: ReturnType<typeof game.initial>) =>
      (["retry", "restart", "again"] as const).map(
        input => game.accepts(input) && game.legal?.(state, 0, input),
      );
    const start = game.initial();
    const trace = createTraceRecorder("studio", "plain-1", start);
    let state = start;
    let resets = 0;
    for (let i = 0; i < 20; i++) {
      const done = state.world.won || !!state.world.custom?.lost;
      assert.deepEqual(allowed(state), [done, done, done]);
      const frame = done ? [null, command] : [right, right];
      state = game.step(state, frame);
      trace.record(frame, state);
      if (!done) continue;
      resets++;
      assert.deepEqual(state.world, start.world);
    }
    assert(resets >= 1);
    assert(replayTrace(playerGame(project), JSON.parse(JSON.stringify(trace.snapshot())), "plain-1").ok);
  }
  // Both players can press the button in one tick, and a level with a calendar still resets at any time.
  const game = hostedPlayerGame(parseProject(puzzle));
  const done = simulate(game, steps(12, true));
  assert(done.world.won);
  assert.deepEqual(game.step(done, ["restart", "restart"]).world, game.initial().world);
  const environment = {
    ticksPerDay: 20,
    daysPerSeason: 2,
    weatherTicks: 5,
    seed: 42,
    westWind: 3,
    eastWind: -4,
  };
  const calendar = playerGame(parseProject({ ...puzzle, environment }));
  assert.equal(calendar.legal?.(calendar.initial(), 0, "restart"), true);
});

test("a late Play again cannot reset the match that the other player started", () => {
  const { assets, version: _version, ...room } = failing;
  const environment = {
    ticksPerDay: 20,
    daysPerSeason: 2,
    weatherTicks: 5,
    seed: 42,
    westWind: 3,
    eastWind: -4,
  };
  const linked = (end: object) => ({
    ...course,
    assets,
    levels: [course.levels[0], { ...room, ...end, id: "end" }],
  });
  for (const level of [
    { ...puzzle, environment },
    { ...failing, environment },
    { ...puzzle, quest: crossroads },
    linked({}),
    linked({ rules: puzzle.rules }),
  ]) {
    const game = playerGame(parseProject(level));
    let state = game.initial();
    let checkpoint = state.world;
    for (let i = 0; i < 40 && !finished(state.world); i++) {
      assert.equal(game.legal?.(state, 1, "again"), false);
      state = game.step(state, [right, right]);
      if (state.world.checkpoint?.level !== checkpoint.checkpoint?.level) checkpoint = state.world;
    }
    assert(finished(state.world));
    assert.equal(game.legal?.(state, 1, "again"), true);
    const next = game.step(state, ["again", "again"]);
    assert.deepEqual(next.world, state.world.won ? game.initial().world : checkpoint);
    assert.equal(next.round, state.round + 1);
    const played = game.step(next, [right, null]);
    assert.equal(game.legal?.(played, 1, "again"), false);
    assert.deepEqual(game.step(played, [right, "again"]), game.step(played, [right, null]));
  }
});

test("either of two connected players can start a finished plain match again", async t => {
  const { server, sockets } = createStudioHost(failing);
  t.after(async () => {
    const closed = once(server, "close");
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const signal = AbortSignal.timeout(30000);
  const url = "ws://127.0.0.1:" + address.port + "/play";
  function join() {
    const socket = new WebSocket(url);
    let latest: Snapshot<State> | undefined;
    socket.on("message", data => {
      latest = JSON.parse(data.toString());
    });
    async function until(accept: (s: Snapshot<State>) => boolean) {
      while (!latest || !accept(latest)) await once(socket, "message", { signal });
      return latest;
    }
    return { socket, until };
  }
  const first = join();
  await first.until(() => true);
  const second = join();
  await second.until(s => s.slot === 1);
  // A running match ignores the command. The next move still arrives.
  first.socket.send(JSON.stringify(right));
  await first.until(s => s.ack === 1);
  const moved = (await first.until(s => s.state.players[0]?.x === 2.25)).tick ?? 0;
  second.socket.send(JSON.stringify("restart"));
  assert.equal((await second.until(s => s.ack === 1 && (s.tick ?? 0) > moved)).state.players[0]?.x, 2.25);
  for (let i = 2; !(await first.until(s => (s.ack ?? 0) >= i - 1)).state.custom?.lost; i++) {
    assert(i < 40);
    first.socket.send(JSON.stringify(right));
  }
  await second.until(s => !!s.state.custom?.lost);
  second.socket.send(JSON.stringify("again"));
  for (const player of [first, second]) {
    const { state } = await player.until(s => !s.state.custom?.lost);
    assert.deepEqual(state.players, projectGame(parseProject(failing)).initial().players);
    assert.deepEqual(state.joined, [false, false]);
  }
});

test("rules gate an exit, reset variables and channels on entry and recover a failed checkpoint", () => {
  const { assets, version: _version, ...room } = puzzle;
  const failed = {
    ...room.rules,
    handlers: [
      {
        on: { role: "switch", x: 4, z: 4, active: true },
        conditions: [],
        actions: [{ add: "count", amount: 3 }, { outcome: "loss" }],
      },
    ],
  };
  const game = projectGame(
    parseProject({
      ...course,
      assets,
      levels: [
        { ...room, id: "first", exits: [{ ...gate, x: 5, spawn: 0 }] },
        { ...room, id: "end", rules: failed },
      ],
    }),
  );
  const locked = simulate(game, steps(12));
  assert.equal(locked.checkpoint?.level, "first");
  assert.equal(locked.custom?.variables.count, 1);
  const open = simulate(game, steps(8, true));
  assert.equal(open.custom?.variables.count, 2);
  assert.equal(open.custom?.channels[2], true);
  assert(open.checkpoint?.unlocked);
  const checkpoint = simulate(game, steps(11, true));
  assert.equal(checkpoint.checkpoint?.level, "end");
  assert.deepEqual(checkpoint.custom, { variables: { count: 0 }, channels: {}, lost: false });
  const lost = simulate(game, [...steps(11, true), ...steps(8)]);
  assert(lost.custom?.lost);
  assert.equal(lost.custom.variables.count, 3);
  assert.deepEqual(game.step(lost, [null, "retry"]), checkpoint);
});

test("host publishes a shared checkpoint to a replacement peer and pauses an empty room", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { server, sockets } = createStudioHost(course);
  t.after(async () => {
    const closed = once(server, "close");
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "ws://127.0.0.1:" + address.port + "/play";
  const signal = AbortSignal.timeout(8000);
  async function read(socket: WebSocket, accept: (s: Snapshot<State>) => boolean = () => true) {
    for (;;) {
      const message = once(socket, "message", { signal });
      t.mock.timers.tick(50);
      const [data] = await message;
      const snapshot: Snapshot<State> = JSON.parse(data.toString());
      if (accept(snapshot)) return snapshot;
    }
  }
  const first = new WebSocket(url);
  await read(first);
  const second = new WebSocket(url);
  assert.equal((await read(second)).slot, 1);
  for (let i = 1; i <= 7; i++) {
    first.send(JSON.stringify(right));
    await read(first, s => s.ack === i);
  }
  const checkpoint = simulate(projectGame(parseProject(course)), steps(7));
  assert.deepEqual((await read(second)).state, checkpoint);
  second.close();
  await read(first, s => !s.connected[1]);
  const replacement = new WebSocket(url);
  const snapshot = await read(replacement);
  assert.equal(snapshot.slot, 1);
  assert.deepEqual(snapshot.state, checkpoint);
  first.send(JSON.stringify(right));
  await read(first, s => s.ack === 8);
  replacement.send(JSON.stringify("retry"));
  assert.deepEqual((await read(replacement, s => s.ack === 1)).state, checkpoint);
  assert.deepEqual((await read(first)).state, checkpoint);
  await Promise.all(
    [first, replacement].map(socket => {
      socket.close();
      return once(socket, "close", { signal });
    }),
  );
  const back = new WebSocket(url);
  assert.deepEqual((await read(back)).state, checkpoint);
  back.close();
});

test("route reports require an actual transition and allow contact gates to bypass the goal", () => {
  const project = parseProject(course);
  const route = analyseProjectRoutes(project).routes[0];
  assert(route && route.status === "solved");
  assert.equal(simulate(projectGame(project), route.frames).checkpoint?.level, "end");
  const first = project.levels[0],
    exit = first?.exits?.[0];
  assert(first && exit);
  first.objects = Array.from({ length: 15 }, (_, i) => ({ asset: "crate", x: 10, z: i + 1 }));
  exit.x = 13;
  assert.equal(analyseProjectRoutes(project).status, "impossible");
  exit.x = 4;
  first.gems = [{ x: 13, z: 4 }];
  assert.equal(analyseProjectRoutes(project).status, "impossible");
  exit.condition = "touch";
  const direct = analyseProjectRoutes(project).routes[0];
  assert(direct && direct.status === "solved");
  assert.equal(simulate(projectGame(project), direct.frames).checkpoint?.level, "end");
});

test("seat changes retain the other player's command and pause the empty host", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { server, sockets } = createStudioHost(course);
  t.after(() => {
    for (const peer of sockets.clients) peer.terminate();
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
  const first = join();
  await read(first);
  async function send(input: Command) {
    first.send(JSON.stringify(input));
    first.ping();
    await once(first, "pong");
  }
  async function tick() {
    const result = read(first);
    t.mock.timers.tick(50);
    return result;
  }
  await send(right);
  const roster = read(first);
  const second = join();
  await Promise.all([roster, read(second)]);
  assert.equal((await tick()).state.players[0]?.x, 2.25);
  await send("retry");
  const left = read(first);
  second.close();
  assert.equal((await left).ack, 1);
  const reset = await tick();
  assert.equal(reset.ack, 2);
  assert.equal(reset.state.players[0]?.x, 2);
  const peer = [...sockets.clients][0];
  assert(peer);
  first.close();
  await once(peer, "close");
  t.mock.timers.tick(5000);
  const back = join();
  assert.equal((await read(back)).tick, reset.tick);
  back.close();
});

test("two unlocked gates do not hide a straight path beyond the gem", () => {
  const project = parseProject({
    ...course,
    levels: [
      {
        ...island,
        id: "first",
        exits: [
          { ...gate, x: 9 },
          { ...gate, x: 9, z: 8 },
        ],
      },
      course.levels[1],
    ],
  });
  const route = analyseProjectRoutes(project).routes[0];
  assert(route && route.status === "solved");
  assert.equal(simulate(projectGame(project), route.frames).checkpoint?.level, "end");
});

test("a burst of snapshots cannot replace a checkpoint command before its tick", () => {
  const actions: Command[] = ["restart", "retry", right];
  const transmit = networkInput(() => actions.shift() ?? right);
  const sent: Command[] = [];
  const send = (c: Command) => sent.push(c);
  for (const ack of [0, 0, 0, 1, 1, 2]) transmit(send, true, ack);
  assert.deepEqual(sent, ["restart", "retry", right]);
});

test("a win and exit on one tick report a single completion without rewarding an early exit", () => {
  const project = parseProject(course);
  const game = projectGame(project);
  const start = game.initial();
  const player = start.players[1];
  assert(player);
  Object.assign(player, { x: 4, z: 4 });
  const result = simulateFromStart();
  function simulateFromStart() {
    let s = start;
    for (const frame of steps(2, false)) s = game.step(s, [frame[0] ?? null, { x: 0, z: 0 }]);
    return s;
  }
  assert.equal(result.checkpoint?.level, "end");
  assert.equal(result.completedOnExit, true);
  assert.equal(game.step(result, [null, null]).completedOnExit, undefined);
  assert.equal(game.step(result, ["retry", null]).completedOnExit, undefined);
  const exit = project.levels[0]?.exits?.[0];
  assert(exit);
  exit.condition = "touch";
  const early = projectGame(project).step(start, [null, { x: 0, z: 0 }]);
  assert.equal(early.checkpoint?.level, "end");
  assert.equal(early.completedOnExit, undefined);
});
