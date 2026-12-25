import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import {
  bare,
  cellOf,
  columns,
  game,
  initial,
  inResult,
  invariant,
  type Move,
  moves,
  type Painter,
  type Point,
  predict,
  resultTicks,
  roster,
  roundTicks,
  rows,
  type State,
  slots,
  standings,
  tally,
} from "../examples/paint-quay/game.ts";
import { project } from "../examples/paint-quay/match.ts";
import { createPaintQuayRooms } from "../examples/paint-quay/serve.ts";
import { createSteer } from "../examples/paint-quay/steer.ts";
import { acceptsCommand } from "../src/game.ts";
import { createRandom } from "../src/random.ts";
import { peer } from "./room-peer.ts";

const farPots = [
  { x: 18, y: 0 },
  { x: 19, y: 1 },
  { x: 19, y: 13 },
];
/** Put painters on given tiles, with the pots out of the way. */
function scene(places: Point[], more: Partial<State> = {}): State {
  const state = initial(1, places.length);
  const players = state.players.map((player, slot) => ({ ...player, ...places[slot] }));
  return { ...state, players, pots: farPots, ...more };
}
const step = (state: State, ...inputs: (Move | null)[]) =>
  game.step(
    state,
    Array.from({ length: slots }, (_, slot) => inputs[slot] ?? null),
  );
const at = (state: State, slot: number) => {
  const { x, y } = state.players[slot] as Painter;
  return [x, y];
};
const paintedBy = (cells: Point[], slot: number) => {
  const owners = [...bare.repeat(columns * rows)];
  for (const cell of cells) owners[cellOf(cell)] = String(slot);
  return owners.join("");
};

test("eight bots finish a round and every tick replays", () => {
  const { result, trace, summary } = project.playtest();
  assert(result.ok);
  assert.equal(summary.repeatable, true);
  assert.equal(result.state.clock, 0);
  assert.equal(
    standings(result.state).reduce((sum, { score }) => sum + score, 0),
    [...result.state.owners].filter(owner => owner !== bare).length,
  );
  assert(project.replay(JSON.parse(JSON.stringify(trace))).ok);
  const swept = project.sweep?.({ seed: 1, runs: 5 });
  assert(swept?.ok, JSON.stringify(swept?.failures));
});

test("altered commands and idle painters keep every invariant", () => {
  const result = project.fuzz({ runs: 10, seed: 5 });
  assert(result.ok, JSON.stringify(result));
  for (const move of Object.keys(moves)) assert((result.commands?.[move]?.accepted ?? 0) > 0, move);
});

test("a painter paints each tile they enter and stops at the edge", () => {
  const state = scene([
    { x: 1, y: 0 },
    { x: 5, y: 5 },
  ]);
  const next = step(step(state, "left"), "left", "down");
  assert.deepEqual(
    [at(next, 0), at(next, 1)],
    [
      [0, 0],
      [5, 6],
    ],
  );
  // A move into the edge paints nothing, and neither does the start tile.
  assert.deepEqual(tally(next.owners).slice(0, 2), [1, 1]);
  assert.equal(next.owners[0], "0");
  const over = step({ ...next, owners: paintedBy([{ x: 1, y: 0 }], 1) }, "right");
  assert.deepEqual(tally(over.owners).slice(0, 2), [1, 0]);
});

test("the lower slot wins a tile, a painter who stays keeps it, and two painters can swap", () => {
  const both = step(
    scene([
      { x: 6, y: 5 },
      { x: 4, y: 5 },
    ]),
    "left",
    "right",
  );
  assert.deepEqual(
    [at(both, 0), at(both, 1)],
    [
      [5, 5],
      [4, 5],
    ],
  );
  assert.deepEqual(tally(both.owners).slice(0, 2), [1, 0]);

  const swapped = step(
    scene([
      { x: 4, y: 5 },
      { x: 5, y: 5 },
    ]),
    "right",
    "left",
  );
  assert.deepEqual(
    [at(swapped, 0), at(swapped, 1)],
    [
      [5, 5],
      [4, 5],
    ],
  );

  // Slot 2 stands still, so slot 1 has to stay and slot 0 cannot enter the tile of slot 1.
  const line = [3, 4, 5].map(x => ({ x, y: 5 }));
  assert.deepEqual(step(scene(line), "right", "right").players.slice(0, 3), scene(line).players.slice(0, 3));
  const moved = step(scene(line), "right", "right", "right");
  assert.deepEqual(
    [0, 1, 2].map(slot => at(moved, slot)[0]),
    [4, 5, 6],
  );
  // An absent painter blocks nobody.
  const away = scene(line);
  const ghost = step(
    { ...away, players: away.players.map((p, i) => (i === 2 ? { ...p, active: false } : p)) },
    null,
    "right",
  );
  assert.deepEqual(at(ghost, 1), [5, 5]);
});

test("a pot splashes nine tiles, fewer at the edge, and a new pot appears", () => {
  const pots = [
    { x: 5, y: 5 },
    { x: 0, y: 0 },
    { x: 19, y: 13 },
  ];
  const next = step(
    scene(
      [
        { x: 4, y: 5 },
        { x: 0, y: 1 },
      ],
      { pots },
    ),
    "right",
    "up",
  );
  assert.deepEqual(tally(next.owners).slice(0, 2), [9, 4]);
  assert.equal(next.pots.length, 3);
  assert.deepEqual(next.pots[0], pots[2]);
  assert.equal(invariant(next), undefined);
  // Two splashes overlap. The lower slot gets the shared tiles.
  const near = [
    { x: 5, y: 5 },
    { x: 7, y: 5 },
    { x: 19, y: 13 },
  ];
  const shared = step(
    scene(
      [
        { x: 4, y: 5 },
        { x: 8, y: 5 },
      ],
      { pots: near },
    ),
    "right",
    "left",
  );
  assert.deepEqual(tally(shared.owners).slice(0, 2), [9, 6]);
});

const change = (state: State, slot: number, name: "joined" | "resumed" | "disconnected") =>
  roster(state, slot, name, 0);

test("a round that started ends on time after a drop, and the clock then waits for a rival", () => {
  const pair = [
    { x: 4, y: 4 },
    { x: 9, y: 9 },
  ];
  let state = change(step(scene(pair), "right", "right"), 1, "disconnected");
  assert.equal(state.clock, roundTicks - 1);
  // The painter who stays can walk, but only until the clock ends.
  let ticks = 0;
  for (; !state.rest && ticks < roundTicks; ticks++) state = step(state, ticks % 2 ? "left" : "right");
  assert.deepEqual([ticks, state.clock], [roundTicks - 1, 0]);
  assert.equal(tally(state.owners)[1], 1);
  for (let tick = 0; tick < resultTicks; tick++) state = step(state);
  assert.deepEqual([state.round, state.rest], [2, 0]);
  state = step(step(state, "right"), "right");
  assert.deepEqual([state.clock, tally(state.owners)[0]], [roundTicks, 2]);
  // The rival returns to a fair start.
  const again = change(state, 1, "resumed");
  assert.deepEqual([again.round, again.clock, tally(again.owners)[0]], [2, roundTicks, 0]);
  assert.equal(step(again).clock, roundTicks - 1);

  // A return or a new player near the end does not extend the round.
  const late = change(scene(pair, { clock: 2, owners: paintedBy([{ x: 1, y: 1 }], 0) }), 1, "disconnected");
  for (const name of ["resumed", "joined"] as const) {
    const back = change(late, 1, name);
    assert.deepEqual([back.clock, tally(back.owners)[0]], [2, 1], name);
    assert.equal(step(step(back)).rest, resultTicks, name);
  }
  // The rules also end a round that nobody plays. A live room stops its ticks then.
  const empty = change(late, 0, "disconnected");
  assert.equal(step(step(empty)).rest, resultTicks);
  assert.equal(step(initial()).clock, roundTicks);
});

test("a seat change during the result keeps the result and gives no win to a new player", () => {
  const places = [1, 2, 3].map(y => ({ x: 4, y }));
  const owners = `1110${bare.repeat(columns * rows - 4)}`;
  const end = step(scene(places, { clock: 1, owners }));
  const lines = (state: State) => state.result.map(({ slot, score, place }) => [slot, score, place]);
  const shown = [
    [1, 3, 1],
    [0, 1, 2],
    [2, 0, 3],
  ];
  assert.deepEqual(lines(end), shown);
  // The winner and the painter without a tile drop. New players take their seats and one more joins.
  const dropped = change(change(end, 1, "disconnected"), 2, "disconnected");
  assert.deepEqual(lines(dropped), shown);
  assert.equal(inResult(change(dropped, 1, "resumed"), 1), true);
  let state = change(change(change(dropped, 1, "joined"), 2, "joined"), 3, "joined");
  assert.deepEqual([lines(state), state.owners], [shown, owners]);
  assert.deepEqual(
    [0, 1, 2, 3].map(slot => inResult(state, slot)),
    [true, false, false, false],
  );
  assert.equal(invariant(state), undefined);
  for (let tick = 0; tick < resultTicks; tick++) state = step(state);
  assert.deepEqual([state.round, state.result, state.owners], [2, [], bare.repeat(columns * rows)]);
});

test("the clock waits for a second painter, then the result leads to an empty quay", () => {
  assert.equal(step(scene([{ x: 4, y: 4 }]), "up").clock, roundTicks);
  const last = scene(
    [
      { x: 4, y: 4 },
      { x: 9, y: 9 },
    ],
    { clock: 1 },
  );
  let state = step(last, "up");
  assert.deepEqual([state.clock, state.rest, state.round], [0, resultTicks, 1]);
  assert.equal(acceptsCommand(game, state, 0, "up"), false);
  const { owners } = state;
  for (let tick = 1; tick < resultTicks; tick++) state = step(state);
  assert.deepEqual([state.rest, state.owners], [1, owners]);
  state = step(state);
  assert.deepEqual([state.clock, state.rest, state.round], [roundTicks, 0, 2]);
  assert.equal(state.owners, bare.repeat(columns * rows));
  assert.deepEqual(state.players.map(({ active }) => active).slice(0, 3), [true, true, false]);
});

test("equal scores share a place and an idle rival still gets a line", () => {
  const owners = `0011${bare.repeat(columns * rows - 4)}`;
  const list = standings({
    ...scene([
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ]),
    owners,
  });
  assert.deepEqual(
    list.map(({ slot, place }) => [slot, place]),
    [
      [0, 1],
      [1, 1],
      [2, 3],
    ],
  );
});

test("only an active painter can send one of four moves, and the view hides the random position", () => {
  const state = scene([{ x: 4, y: 4 }]);
  for (const value of [null, "", "jump", "toString", "__proto__", 1, [], ["up"], {}])
    assert.equal(game.accepts(value), false, JSON.stringify(value));
  assert.equal(acceptsCommand(game, state, 0, "up"), true);
  assert.equal(acceptsCommand(game, state, 1, "up"), false);
  assert.equal("random" in game.view(state, 0), false);
});

test("the predicted step matches the rules and refuses a move that the room refuses", () => {
  const state = scene([
    { x: 4, y: 4 },
    { x: 9, y: 9 },
  ]);
  const view = game.view(state, 0);
  const next = step(state, "right");
  assert.deepEqual(predict(view, 0, "right"), { ...game.view(next, 0), clock: view.clock });
  assert.equal(predict(view, 5, "right"), view);
  assert.equal(predict({ ...view, rest: 3 }, 0, "right").players, view.players);
});

test("seat changes keep paint for a return and remove it for a new player", () => {
  let state = change(initial(), 0, "joined");
  state = step(state, "right");
  assert.equal(tally(state.owners)[0], 1);
  // Practice paint gives no head start.
  state = change(state, 1, "joined");
  assert.deepEqual([tally(state.owners)[0], state.clock], [0, roundTicks]);
  state = change(step(state, "right", "left"), 2, "joined");
  assert.deepEqual([tally(state.owners).slice(0, 3), state.clock], [[1, 1, 0], roundTicks - 1]);

  const place = at(state, 1);
  const away = change(state, 1, "disconnected");
  assert.equal(tally(away.owners)[1], 1);
  assert.deepEqual(at(change(away, 1, "resumed"), 1), place);
  // Another painter took the tile, so the returning one starts at a free place.
  const [x = 0, y = 0] = place;
  const taken = { ...away, players: away.players.map((p, i) => (i === 0 ? { ...p, x, y } : p)) };
  const back = change(taken, 1, "resumed");
  assert.notDeepEqual(at(back, 1), place);
  assert.equal(invariant(back), undefined);
  assert.equal(tally(back.owners)[1], 1);
  const replaced = change(away, 1, "joined");
  assert.deepEqual(tally(replaced.owners).slice(0, 3), [1, 0, 0]);
  assert.throws(() => change(state, 8, "joined"), /Unknown Paint the Quay seat/);
});

test("random seat changes over several rounds keep every invariant", () => {
  const random = createRandom(9);
  let state = initial(3);
  // A short clock gives many rounds.
  const names = Object.keys(moves) as Move[];
  for (let tick = 0; tick < 4000; tick++) {
    if (random.integer(20) === 0) {
      const slot = random.integer(slots);
      const active = state.players[slot]?.active;
      const before = JSON.stringify(state);
      const next = roster(state, slot, active ? "disconnected" : random.pick(["joined", "resumed"]), tick);
      assert.equal(JSON.stringify(state), before);
      state = next;
      assert.equal(invariant(state), undefined, `seat change before tick ${tick}`);
    }
    state = step(
      { ...state, clock: Math.min(state.clock, state.rest ? 0 : 90) },
      ...state.players.map((player, slot) =>
        player.active && !state.rest && slot !== 7 ? random.pick([...names, null]) : null,
      ),
    );
    assert.equal(invariant(state), undefined, `tick ${tick}`);
  }
  assert(state.round > 10);
});

test("the newer key wins and a stick follows its longer axis", () => {
  const steer = createSteer();
  assert.equal(steer({ x: 0, y: 0 }), null);
  assert.equal(steer({ x: 1, y: 0 }), "right");
  assert.equal(steer({ x: 0.7, y: 0.7 }), "down");
  assert.equal(steer({ x: 0.7, y: 0.7 }), "down");
  assert.equal(steer({ x: 0, y: 1 }), "down");
  assert.equal(steer({ x: -0.7, y: 0.7 }), "left");
  assert.equal(steer({ x: -0.3, y: -0.8 }), "up");
  assert.equal(steer({ x: 0.8, y: -0.3 }), "right");
  // Keys that go down in the same tick give no order, so the painter turns off the last single direction.
  steer({ x: 1, y: 0 });
  assert.equal(steer({ x: 0.7, y: 0.7 }), "down");
  steer({ x: 0, y: 1 });
  assert.equal(steer({ x: 0.7, y: 0.7 }), "right");
  assert.equal(createSteer()({ x: 0.7, y: 0.7 }), "down");
});

test("players drop in, a ninth waits outside and a lost seat goes to a new player", async t => {
  const { server, sockets, rooms } = createPaintQuayRooms({ reconnectMs: 100 });
  t.after(async () => {
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const endpoint = `ws://127.0.0.1:${address.port}/play`;
  const active = (frame: { state: unknown }) =>
    (frame.state as State).players.filter(player => player.active).length;
  const creator = peer(endpoint, { type: "create" });
  const alone = await creator.until(frame => frame.phase === "playing");
  assert.equal("random" in (alone.state as object), false);
  const { invite } = creator.seat;
  assert(invite);
  const guests = [];
  for (let count = 2; count <= slots; count++) {
    guests.push(peer(endpoint, { type: "join", invite }));
    await creator.until(frame => active(frame) === count);
  }
  assert.equal(await peer(endpoint, { type: "join", invite }).closed, 4001);
  guests[2]?.socket.close();
  await creator.until(frame => active(frame) === slots - 1);
  // The seat stays reserved for 100 ms, so try again until the host frees it.
  const limit = Date.now() + 10_000;
  for (;;) {
    const next = peer(endpoint, { type: "join", invite });
    const joined = await Promise.race([
      next.closed.then(() => false),
      next.until(() => true).then(() => true),
    ]);
    if (joined) {
      assert.equal(next.seat.slot, 3);
      break;
    }
    assert(Date.now() < limit, "The seat did not become free");
    await new Promise(resolve => setTimeout(resolve, 50));
  }
});

test("the rooms command serves Paint the Quay and only its browser files", { timeout: 30_000 }, async t => {
  const args = ["examples/cli.ts", "rooms", "--game", "paint-quay", "--port", "0", "--json"];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
  const exited = once(child, "close");
  t.after(() => child.kill("SIGKILL"));
  const [line] = await once(createInterface({ input: child.stdout }), "line", { signal: t.signal });
  const { url, rooms } = JSON.parse(line);
  assert.equal(rooms, "private");
  const files = [
    "",
    "client.js",
    "game.js",
    "bot.js",
    "art.js",
    "steer.js",
    "src/random.js",
    "src/predict.js",
  ];
  for (const file of [...files, "src/client/ui.js", "src/client/connection.js", "src/client/rooms.js"]) {
    const response = await fetch(url + file, { signal: t.signal });
    assert.equal(response.status, 200, file);
    assert.doesNotMatch(await response.text(), /from "node:/, file);
  }
  for (const file of ["serve.js", "match.js", "package.json"])
    assert.equal((await fetch(url + file, { signal: t.signal })).status, 404, file);
  child.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
});
