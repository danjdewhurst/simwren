import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocket } from "ws";
import { game, type Move, type State } from "../examples/castle-crash/game.ts";
import { createCastleRooms } from "../examples/castle-crash/serve.ts";
import { type Packet, pack, stones, trajectory, unpack } from "../examples/castle-crash/shared.ts";
import { acceptsCommand, type Snapshot } from "../src/game.ts";
import { roomTimer } from "../src/server/match.ts";
import { attachRoom } from "../src/server.ts";
import { peer } from "./room-peer.ts";

const move: Move = { match: 0, round: 0, aim: 0, power: 65, weapon: 0, turn: 0 };

function advance(state: State, ticks: number) {
  for (let i = 0; i < ticks; i++) state = game.step(state, [null, null]);
  return state;
}

test("Castle Crash checks controls, shot ownership and delayed commands", () => {
  for (const input of [
    null,
    [],
    {},
    { ...move, winner: 0 },
    { ...move, aim: 41 },
    { ...move, aim: -41 },
    { ...move, power: 0.2 },
    { ...move, power: 101 },
    { ...move, power: -1 },
    { ...move, weapon: 4 },
    { ...move, turn: -1 },
    { ...move, match: -1 },
    { ...move, round: 0.1 },
  ]) {
    assert.equal(game.accepts(input), false);
  }
  const state = game.initial();
  assert.deepEqual(game.normalizeInput?.({ ...move, aim: -0 }), move);
  assert.equal(acceptsCommand(game, state, 0, move), true);
  assert.equal(acceptsCommand(game, state, 0, { ...move, match: 1 }), false);
  assert.equal(game.requireFullRoom, true);
  assert.equal(game.cadence?.every, 5);
  assert.equal(acceptsCommand(game, state, 1, move), false);
  const launched = game.step(state, [move, null]);
  const reply = { ...move, turn: 1 };
  assert.equal(acceptsCommand(game, launched, 1, reply), false);
  const next = advance(launched, 99);
  assert.equal(next.view.winner, null);
  assert.equal(next.view.elapsed, 0);
  assert.equal(next.view.bodies.length, state.view.bodies.length);
  assert.equal(acceptsCommand(game, next, 1, reply), true);
  assert.equal(acceptsCommand(game, next, 0, move), false);
  assert.notDeepEqual(next.view.bodies, state.view.bodies);
});

test("Castle Crash previews predict a cluster's centre from both sides", () => {
  for (const turn of [0, 1]) {
    const shot = { ...move, aim: 20, weapon: 2, turn };
    const initial = game.initial();
    const state = { ...initial, view: { ...initial.view, turn } };
    const next = advance(game.step(state, turn ? [null, shot] : [shot, null]), 19);
    const balls = next.view.bodies.filter(body => body.kind === "ball");
    assert.equal(balls.length, 3);
    const [left, middle, right] = balls;
    assert.ok(left && middle && right && right.z - left.z > 2);
    const predicted = trajectory(shot, 0.8);
    for (const key of ["x", "y", "z"] as const) assert.ok(Math.abs(middle[key] - predicted[key]) < 0.1);
  }
});

test("A Castle Crash bomb disappears at detonation and either player can reset after a win", () => {
  const start = game.initial();
  const before = advance(game.step(start, [{ ...move, weapon: 1 }, null]), 33);
  assert.equal(before.view.bodies.at(-1)?.kind, "ball");
  const after = advance(before, 1);
  assert.equal(after.view.bodies.length, start.view.bodies.length);
  const end = advance(after, 65);
  assert.equal(end.view.winner, 0);
  assert.ok(end.view.bodies.some(body => body.kind === "crown" && body.side === 1 && body.y <= -1));
  const reset = { ...move, turn: end.view.turn };
  for (const inputs of [
    [reset, null],
    [null, reset],
  ]) {
    const fresh = game.step(end, inputs);
    assert.deepEqual(fresh.view, { ...start.view, round: 1 });
    assert.equal(acceptsCommand(game, fresh, 0, reset), false);
    assert.equal(acceptsCommand(game, fresh, 0, move), false);
    assert.equal(acceptsCommand(game, fresh, 0, { ...move, round: 1 }), true);
  }
});

test("Castle Crash keeps the joint private and replays its impact after a JSON round trip", () => {
  const state = advance(game.step(game.initial(), [{ ...move, weapon: 3 }, null]), 29);
  assert.deepEqual(Object.keys(game.view(state, 0)).sort(), [
    "elapsed",
    "match",
    "poses",
    "round",
    "shots",
    "turn",
    "winner",
  ]);
  assert.deepEqual(game.view(state, 0), game.view(state, 1));
  const before = JSON.stringify(state);
  const end = advance(state, 70);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(advance(JSON.parse(before), 70), end);
  assert.equal(end.view.winner, 0);
  const ball = end.view.bodies.at(-2);
  const anchor = end.view.bodies.at(-1);
  assert.ok(ball?.kind === "ball" && anchor?.kind === "anchor");
  assert.ok(Math.hypot(ball.x - anchor.x, ball.y - anchor.y, ball.z - anchor.z) < 1.45);
});

test("Castle Crash rounds the network view and keeps the exact state", () => {
  for (const weapon of [0, 1, 2, 3]) {
    let state = game.step(game.initial(), [{ ...move, weapon, aim: 18 }, null]);
    for (let i = 0; i < 99; i++) {
      const before = JSON.stringify(state);
      const packet: Packet = JSON.parse(JSON.stringify(game.view(state, 0)));
      assert.deepEqual(packet, game.view(state, 0));
      const view = unpack(packet);
      const { bodies, ...rest } = state.view;
      const { bodies: drawn, ...sent } = view;
      assert.deepEqual(sent, rest);
      assert.equal(drawn.length, bodies.length);
      bodies.forEach((body, j) => {
        const copy = drawn[j];
        assert.ok(copy);
        for (const key of ["kind", "side", "w", "h", "d"] as const) assert.equal(copy[key], body[key]);
        for (const key of ["x", "y", "z", "qx", "qy", "qz", "qw"] as const)
          assert.ok(Math.abs(copy[key] - body[key]) <= 0.000501, `${key} of body ${j}`);
      });
      assert.equal(JSON.stringify(state), before);
      state = game.step(state, [null, null]);
    }
  }
  const { view } = game.initial();
  const [first, ...others] = view.bodies;
  assert.ok(first);
  // JSON loses the sign of -0, so the packet never holds one.
  const tiny = pack({ ...view, bodies: [{ ...first, x: -0.0001 }, ...others] });
  assert.equal(Object.is(tiny.poses[0], 0), true);
  assert.equal(view.bodies.length, stones.length);
});

test("Castle Crash sends a fifth of the idle ticks, every shot tick and each result at once", {
  timeout: 30_000,
}, async t => {
  const server = createServer();
  // The physics step does not depend on tickMs, so a short tick only shortens the test.
  const sockets = attachRoom(server, { ...game, tickMs: 4 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  type Frame = Snapshot<Packet> & { tick: number; bytes: number };
  const players = [0, 1].map(() => ({
    socket: undefined as WebSocket | undefined,
    frames: [] as Frame[],
    wake() {},
  }));
  for (const player of players) {
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/play`);
    player.socket = socket;
    socket.on("message", (data: Buffer) => {
      const frame = JSON.parse(data.toString());
      if (frame.connected.every(Boolean)) player.frames.push({ ...frame, bytes: data.length });
      player.wake();
    });
    await once(socket, "open");
  }
  async function reach(player: (typeof players)[number], done: (frame: Frame) => boolean) {
    for (;;) {
      const frame = player.frames.find(done);
      if (frame) return frame;
      await new Promise<void>(resolve => {
        player.wake = resolve;
      });
    }
  }
  const [red, blue] = players;
  assert(red?.socket && blue?.socket);
  await Promise.all(players.map(player => reach(player, frame => frame.tick >= 60)));
  for (const { frames } of players) {
    // The first step can add one frame. After that only every fifth tick arrives.
    const idle = frames.filter(frame => frame.tick > 1 && frame.tick <= 60);
    assert.deepEqual(
      idle.map(frame => frame.tick),
      Array.from({ length: 12 }, (_, i) => 5 * (i + 1)),
    );
    // At 40 ms ticks this is five frames a second.
    assert.ok(Math.max(...idle.map(frame => frame.bytes)) < 2500);
  }
  async function shoot(player: typeof red, command: Move, end: (state: Packet) => boolean) {
    for (const { frames } of players) frames.length = 0;
    player?.socket?.send(JSON.stringify(command));
    return Promise.all(
      players.map(async watcher => {
        const last = await reach(watcher, ({ state }) => end(state));
        // An idle frame sent before the command can still arrive after it.
        const shot = watcher.frames.filter(({ state }) => state.turn > command.turn);
        const flight = shot.slice(0, shot.indexOf(last) + 1);
        flight.forEach((frame, i) => {
          assert.equal(frame.tick, (flight[0]?.tick ?? 0) + i);
          if (frame !== last) assert.equal(frame.state.elapsed, i + 1);
        });
        // One megabit a second carries 5000 bytes per 40 ms tick. Solo play sends two copies.
        assert.ok(Math.max(...flight.map(frame => frame.bytes)) < 2500);
        return { last, frames: flight.length };
      }),
    );
  }
  // The landing hands over the turn on the hundredth tick, not up to four ticks later.
  for (const { frames, last } of await shoot(red, move, state => state.turn === 1 && state.elapsed === 0)) {
    assert.equal(frames, 100);
    assert.equal(last.state.shots.length, 0);
  }
  await shoot(blue, { ...move, turn: 1, weapon: 1 }, state => state.winner !== null);
});

test("Castle Crash sends a landing, a win and a rematch on a skipped tick, once each", () => {
  const { due } = roomTimer(game);
  function once(state: State) {
    assert.equal(due(1, state), true);
    assert.equal(due(2, game.step(state, [null, null])), false);
    assert.equal(due(5, state), true);
  }
  once(advance(game.step(game.initial(), [move, null]), 99));
  const win = advance(game.step(game.initial(), [{ ...move, weapon: 1 }, null]), 99);
  assert.equal(win.view.winner, 0);
  once(win);
  once(game.step(win, [{ ...move, turn: win.view.turn }, null]));
});

test("each Castle Crash room gets its own match number", async t => {
  const { server, sockets, rooms } = createCastleRooms();
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    server.close();
    await rooms.stop();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const matches = [];
  for (let i = 0; i < 2; i++) {
    const creator = peer<Packet>(`ws://127.0.0.1:${port}/play`, { type: "create" });
    matches.push((await creator.until(frame => frame.phase === "waiting")).state.match);
  }
  assert.notEqual(matches[0], matches[1]);
});
