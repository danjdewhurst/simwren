import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import RAPIER from "@dimforge/rapier3d-deterministic-compat";
import { WebSocket } from "ws";
import { game, initial, type Move, type State } from "../examples/castle-crash/game.ts";
import { createCastleRooms } from "../examples/castle-crash/serve.ts";
import {
  botShot,
  lastShot,
  type Packet,
  pack,
  stones,
  sunk,
  trajectory,
  unpack,
} from "../examples/castle-crash/shared.ts";
import { acceptsCommand, type Snapshot } from "../src/game.ts";
import { roomTimer } from "../src/server/match.ts";
import { attachRoom } from "../src/server.ts";
import { peer } from "./room-peer.ts";

const move: Move = { match: 0, round: 0, aim: 0, power: 65, weapon: 0, turn: 0 };

function advance(state: State, ticks: number) {
  for (let i = 0; i < ticks; i++) state = game.step(state, [null, null]);
  return state;
}

/** The start of a round for each starter. */
const starts = [initial(0, 0), initial(0, 1)] as const;
const landings = new Map<State, Map<string, State>>();

/** Fire for the player whose turn it is and wait for the landing. Tests share the result of an equal shot. */
function shoot(state: State, shot: Partial<Move>) {
  const { match, round, turn } = state.view;
  const command = { ...move, ...shot, match, round, turn };
  const known = landings.get(state) ?? new Map<string, State>();
  landings.set(state, known);
  const key = JSON.stringify(command);
  let landed = known.get(key);
  if (!landed) {
    const straight = state === starts[0] && command.aim === 0 && command.power === move.power;
    const inputs = turn % 2 === 0 ? [command, null] : [null, command];
    landed = straight ? flight(command.weapon)(99) : advance(game.step(state, inputs), 99);
    known.set(key, landed);
  }
  assert.equal(landed.view.elapsed, 0);
  return landed;
}
// The weakest shot falls into the sea. A boulder at power 90 hits the crown itself.
const miss = { power: 0 };
const sink = { power: 90 };

const flights = new Map<number, State[]>();
/** Every state of a straight first shot, from its launch to the hand-over at index 99. Tests share the result. */
function flight(weapon: number) {
  let states = flights.get(weapon);
  if (!states) {
    let state = game.step(starts[0], [{ ...move, weapon }, null]);
    states = [state];
    while (states.length < 100) {
      state = game.step(state, [null, null]);
      states.push(state);
    }
    flights.set(weapon, states);
  }
  return (tick: number) => states[tick] as State;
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
  const launched = flight(0)(0);
  const reply = { ...move, turn: 1 };
  assert.equal(acceptsCommand(game, launched, 1, reply), false);
  const next = flight(0)(99);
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

test("A Castle Crash bomb disappears at detonation and leaves the crown to the next shots", () => {
  const start = game.initial();
  const bomb = flight(1);
  const before = bomb(33);
  assert.equal(before.view.bodies.at(-1)?.kind, "ball");
  const after = bomb(34);
  assert.equal(after.view.bodies.length, start.view.bodies.length);
  const end = bomb(99);
  assert.equal(end.view.elapsed, 0);
  assert.equal(end.view.winner, null);
  assert.equal(acceptsCommand(game, end, 1, { ...move, turn: 1 }), true);
});

test("no first shot up to power 80 sinks a Castle Crash crown, for both starters", () => {
  // The aims and powers that came closest to a win in a wider grid, and the default power.
  const shots = [
    [0, 0, [65, 72, 80]],
    [1, 0, [65, 68, 69, 74]],
    [2, 10, [65, 76, 80]],
    [3, 0, [65, 72, 76, 80]],
  ] as const;
  for (const round of [0, 1] as const)
    for (const [weapon, aim, powers] of shots)
      for (const power of powers) {
        const { view } = shoot(starts[round], { weapon, aim, power });
        assert.equal(sunk(view.bodies, 1 - round), false, `round ${round}, weapon ${weapon}, power ${power}`);
        assert.equal(view.winner, null);
      }
});

test("both Castle Crash starters can win in a few shots at normal power", () => {
  for (const round of [0, 1] as const) {
    let state: State = starts[round];
    for (const shot of [{ weapon: 1 }, { weapon: 3, power: 75 }, { weapon: 3, power: 75 }]) {
      state = shoot(shoot(state, shot), miss);
      if (state.view.winner !== null) break;
    }
    assert.equal(state.view.winner, round);
  }
});

test("a sunk Castle Crash crown gives one last shot, and equal hits make a draw", () => {
  for (const round of [0, 1] as const) {
    const hit = shoot(starts[round], sink);
    assert.equal(sunk(hit.view.bodies, 1 - round), true);
    assert.equal(hit.view.winner, null);
    assert.equal(lastShot(hit.view), true);
    const reply = { ...move, round, turn: hit.view.turn };
    assert.equal(acceptsCommand(game, hit, round, reply), false);
    assert.equal(acceptsCommand(game, hit, 1 - round, reply), true);
    const [red, blue] = [1 - round === 0 ? reply : null, 1 - round === 1 ? reply : null];
    assert.equal(lastShot(game.step(hit, [red, blue]).view), true);
    assert.equal(shoot(hit, miss).view.winner, round);
    const draw = shoot(hit, sink);
    assert.equal(draw.view.winner, 2);
    assert.equal(lastShot(draw.view), false);
    // The second player already had the same number of shots, so their hit ends the round.
    assert.equal(shoot(shoot(starts[round], miss), sink).view.winner, 1 - round);
  }
});

test("Castle Crash decides a round only when the shot lands", () => {
  const drop = (state: State, ...sides: number[]) => {
    const world = RAPIER.World.restoreSnapshot(Buffer.from(state.snapshot, "base64"));
    for (const { kind, side, handle } of state.pieces)
      if (kind === "crown" && sides.includes(side))
        world.getRigidBody(handle).setTranslation({ x: side ? 30 : -30, y: -5, z: 0 }, true);
    const snapshot = Buffer.from(world.takeSnapshot()).toString("base64");
    world.free();
    return { ...state, snapshot };
  };
  // Crowns lost during the first shot, then the result after it.
  for (const [sides, winner] of [
    [[0], 1],
    [[1], null],
    [[0, 1], 2],
  ] as const) {
    const flight = advance(game.step(drop(game.initial(), ...sides), [{ ...move, ...miss }, null]), 98);
    assert.equal(flight.view.elapsed, 99);
    assert.equal(flight.view.winner, null);
    assert.equal(lastShot(flight.view), false);
    const landed = advance(flight, 1);
    assert.equal(landed.view.winner, winner);
    assert.equal(landed.view.elapsed, 0);
  }
});

test("Castle Crash starters alternate and either player can start the next round", () => {
  const end = shoot(shoot(starts[0], miss), sink);
  assert.equal(end.view.winner, 1);
  const reset = { ...move, turn: end.view.turn };
  for (const inputs of [
    [reset, null],
    [null, reset],
  ]) {
    const fresh = game.step(end, inputs);
    assert.deepEqual(fresh.view, { ...game.initial().view, round: 1, turn: 1 });
    assert.equal(acceptsCommand(game, fresh, 0, reset), false);
    assert.equal(acceptsCommand(game, fresh, 0, { ...move, round: 1 }), false);
    assert.equal(acceptsCommand(game, fresh, 0, { ...move, round: 1, turn: 1 }), false);
    assert.equal(acceptsCommand(game, fresh, 1, { ...move, round: 1, turn: 1 }), true);
  }
  assert.equal(initial(0, 2).view.turn, 0);
});

test("the Castle Crash bot starts low, moves toward the crown and sends legal shots", () => {
  for (const round of [0, 1]) {
    const { view } = initial(3, round);
    const shots = [0, 1, 2, 3, 4].map(shot => botShot({ ...view, turn: round + 2 * shot }));
    for (const shot of shots) assert.equal(game.accepts(shot), true);
    const [first, , , aimed] = shots;
    assert(first && aimed);
    assert(Math.abs(first.aim) <= 3 && Math.abs(first.power - 65) <= 3);
    // The crown is higher than the first shot reaches.
    assert(aimed.power > 80);
    assert.deepEqual(botShot({ ...view, turn: round }), first);
    const moved = view.bodies.map(body => (body.kind === "crown" ? { ...body, z: 2 } : body));
    assert.equal(botShot({ ...view, turn: round, bodies: moved }).aim, first.aim);
    const later = botShot({ ...view, turn: round + 6, bodies: moved });
    assert.equal(later.aim, aimed.aim + 20);
    const far = view.bodies.map(body => (body.kind === "crown" ? { ...body, y: -5000, z: 90 } : body));
    assert.equal(game.accepts(botShot({ ...view, turn: round + 8, bodies: far })), true);
  }
});

test("Castle Crash keeps the joint private and replays its impact after a JSON round trip", () => {
  const state = flight(3)(29);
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
  const end = flight(3)(89);
  const copy = JSON.parse(before);
  assert.deepEqual(advance(copy, 60), end);
  assert.equal(JSON.stringify(copy), before);
  const ball = end.view.bodies.at(-2);
  const anchor = end.view.bodies.at(-1);
  assert.ok(ball?.kind === "ball" && anchor?.kind === "anchor");
  assert.ok(Math.hypot(ball.x - anchor.x, ball.y - anchor.y, ball.z - anchor.z) < 1.45);
});

test("Castle Crash rounds the network view and keeps the exact state", () => {
  for (const weapon of [0, 1, 2, 3]) {
    for (let i = 0; i < 99; i += 3) {
      const state = flight(weapon)(i);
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
  await shoot(blue, { ...move, turn: 1, power: 90 }, state => state.winner !== null);
});

test("Castle Crash sends a landing, a win and a rematch on a skipped tick, once each", () => {
  const { due } = roomTimer(game);
  function once(state: State) {
    assert.equal(due(1, state), true);
    assert.equal(due(2, game.step(state, [null, null])), false);
    assert.equal(due(5, state), true);
  }
  once(flight(0)(99));
  const win = shoot(shoot(starts[0], miss), sink);
  assert.equal(win.view.winner, 1);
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
