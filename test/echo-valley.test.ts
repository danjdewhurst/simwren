import assert from "node:assert/strict";
import { test } from "node:test";
import { blend } from "../examples/echo-valley/display.ts";
import { game, type Move, type State } from "../examples/echo-valley/game.ts";
import { carry, pushOnTrack, shuttle, triggered } from "../src/dynamics3d.ts";
import { createPredictor } from "../src/predict.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

const forward = { x: 0, z: -100, sprint: true };
const right = { x: 100, z: 0, sprint: true };
const left = { x: -100, z: 0, sprint: true };

test("Echo Valley rejects extra fields and unbounded or incomplete moves", () => {
  assert.ok(game.accepts(forward));
  assert.deepEqual(game.normalizeInput?.({ ...forward, x: -0 }), forward);
  for (const value of [
    null,
    [],
    {},
    { ...forward, open: true },
    { ...forward, x: -101 },
    { ...forward, z: 0.1 },
    { ...forward, sprint: 1 },
  ])
    assert.equal(game.accepts(value), false);
});

test("a tracked block respects people in its path and simultaneous pushes", () => {
  const block = { x: 0, z: 0, top: 1.36, width: 1.36, depth: 1.36 };
  const pusher = { point: { x: -1, y: 0, z: 0 }, dx: 0.25, dz: 0 };
  const helper = { ...pusher, dx: 0.125 };
  const blocker = { ...pusher, point: { x: 1.125, y: 0, z: 0 } };
  assert.equal(pushOnTrack(block, "x", 5, [helper, pusher]), 0.25);
  assert.equal(pushOnTrack(block, "x", 5, [pusher, blocker]), 0.125);
  assert.equal(pushOnTrack(block, "x", 5, [blocker, pusher]), 0.125);
  assert.equal(pushOnTrack(block, "x", 0.125, [pusher]), 0.125);
  assert.equal(pushOnTrack(block, "x", 5, [{ ...pusher, point: { ...pusher.point, z: 1 } }]), 0);
});

test("lift reverses and carries only riders, triggers account for height", () => {
  assert.deepEqual(
    Array.from({ length: 7 }, (_, tick) => shuttle(1, 3, tick, 2, 1)),
    [1, 1, 2, 3, 3, 2, 1],
  );
  assert.throws(() => shuttle(0, 3, 0, 0, 1), RangeError);
  const deck = { x: 0, z: 0, width: 2, depth: 2, top: 2 };
  const rider = { x: 0, y: 2, z: 0 };
  const below = { ...rider, y: 0 };
  assert.deepEqual(carry(rider, deck, 1), { ...rider, y: 1 });
  assert.deepEqual(carry(below, deck, 1), below);
  assert.equal(triggered(below, rider, 1), false);
  assert.equal(triggered(below, rider, 2), true);
});

test("player one opens the door for player two at the barrier", () => {
  const initial = game.initial();
  let state = initial;
  for (let tick = 0; tick < 55; tick++) state = game.step(state, [null, forward]);
  assert.equal(state.open, false);
  assert.equal(state.players[1]?.z, 0.75);
  for (let tick = 0; tick < 35; tick++) state = game.step(state, [forward, forward]);
  assert.equal(state.open, true);
  assert.deepEqual(state.crate, state.plate);
  const second = state.players[1];
  assert.ok(second && second.z < 0);
  for (let tick = 90; tick < 186; tick++) state = game.step(state, [null, forward]);
  assert.equal(state.players[1]?.y, 3);
  for (let tick = 0; tick < 16; tick++) state = game.step(state, [null, left]);
  for (let tick = 0; tick < 25 && state.level === 0; tick++) state = game.step(state, [null, forward]);
  assert.equal(state.level, 1);
  assert.deepEqual(state.players, initial.players);
  assert.deepEqual(initial, game.initial());
});

test("solo rescue trace replays both levels, lift rides and the six second reset", () => {
  let state = game.initial();
  const trace = createTraceRecorder<State, Move>("echo-valley", "1", state);
  function step(move: Move | null, count: number) {
    for (let i = 0; i < count; i++) {
      const inputs = [move, null];
      state = game.step(state, inputs);
      trace.record(inputs, state);
    }
  }
  for (const level of [0, 1]) {
    assert.equal(state.level, level);
    assert.equal(state.open, false);
    assert.equal(state.tick, 0);
    if (level === 1) step(right, 16);
    step(forward, 30);
    assert.equal(state.open, true);
    step(level === 0 ? right : left, level === 0 ? 12 : 24);
    step(forward, 165 - state.tick);
    assert.equal(state.players[0]?.y, 1.5);
    assert.equal(state.lift.y, 1.5);
    step(forward, 21);
    assert.equal(state.players[0]?.y, 3);
    step(level === 0 ? left : right, level === 0 ? 20 : 24);
    step(forward, 20);
  }
  assert.equal(state.won, true);
  assert(state.players.every(player => player.motion === "idle"));
  step(null, 119);
  assert.equal(state.resetIn, 1);
  step(null, 1);
  assert.deepEqual(state, game.initial());
  const replay = replayTrace(game, JSON.parse(JSON.stringify(trace.snapshot())), "1");
  assert.equal(replay.ok, true);
});

test("a diagonal departure and contact at the side cannot push the crate", () => {
  const state = game.initial();
  const first = state.players[0];
  assert(first);
  state.players[0] = { ...first, x: 0, z: 8.25 };
  assert.equal(game.step(state, [{ x: 71, z: -71, sprint: true }, null]).crate.z, 7);
  state.players[0] = { ...first, x: 0.11999999999999991, z: 7 };
  assert.equal(game.step(state, [null, null]).crate.z, 7);
  assert.equal(game.step(state, [forward, null]).crate.z, 7);
  state.players[0] = { ...first, x: 0.18, z: 8.25 };
  assert(game.step(state, [{ x: -71, z: -71, sprint: true }, null]).crate.z < 7);
});

/** Send one snapshot per tick through the client's predictor and collect the view of every 10 ms frame. */
function watch(states: State[], connected: (index: number) => boolean[] = () => [true, false]) {
  const display = createPredictor<State, Move>({ tickMs: game.tickMs, blend });
  const views: State[] = [];
  let tick = 0;
  states.forEach((state, index) => {
    const seats = connected(index);
    // The host starts a new match at tick 0 when a player joins or leaves.
    tick = index && seats.join() === connected(index - 1).join() ? tick + 1 : 0;
    display.receive({ state, slot: 0, connected: seats, tick, ack: 0 }, index * game.tickMs);
    for (let ms = 0; ms < game.tickMs; ms += 10) {
      const view = display.view(index * game.tickMs + ms);
      assert(view);
      views.push(view);
    }
  });
  return views;
}

function play(state: State, move: Move | null, ticks: number) {
  const states = [state];
  for (let i = 0; i < ticks; i++) {
    state = game.step(state, [move, null]);
    states.push(state);
  }
  return states;
}

test("the display moves the fox, crate and bird on every frame between ticks", () => {
  const states = play(game.initial(), forward, 28);
  const copy = structuredClone(states);
  const views = watch(states);
  assert.deepEqual(states, copy);
  // Skip the first ticks, when the display waits for a second snapshot, and the walk up to the crate.
  const moving = views.slice(14 * 5, 24 * 5);
  moving.slice(1).forEach((view, i) => {
    const before = moving[i];
    assert(before);
    for (const step of [
      (before.players[0]?.z ?? 0) - (view.players[0]?.z ?? 0),
      before.crate.z - view.crate.z,
      (view.animal.x - before.animal.x) * 3.75,
    ])
      assert(Math.abs(step - 0.05) < 1e-9, `${step} at frame ${i}`);
    assert(Math.abs(view.tick - before.tick - 0.2) < 1e-9);
  });
  const run = moving[2]?.players[0];
  assert.equal(run?.motion, "run");
});

test("the gate opens when the drawn crate arrives on the plate", () => {
  const states = play(game.initial(), forward, 60);
  const opened = states.findIndex(state => state.open);
  assert(opened > 0);
  const views = watch(states);
  const arrived = states[opened]?.crate.z ?? 0;
  const first = views.findIndex(view => view.open);
  assert(first > 0 && (views[first]?.crate.z ?? 99) <= arrived);
  assert((views[first - 1]?.crate.z ?? 0) > arrived);
});

test("a rider's feet stay on the drawn lift", () => {
  const start = game.initial();
  const player = start.players[0];
  assert(player);
  start.players[0] = { ...player, x: start.lift.x, y: 0, z: start.lift.z };
  const views = watch(play(start, null, 70));
  for (const view of views) assert.equal(view.players[0]?.y, view.lift.y);
  assert(new Set(views.map(view => view.lift.y)).size > 140);
});

test("a new valley, a new round and a roster change snap into place", () => {
  // Four ticks of running from the bird, or a few ticks before the countdown ends.
  const near = (level: 0 | 1, resetIn = 0): State => {
    const state: State = { ...game.initial(), level, tick: 200 };
    const [first, second] = state.players;
    assert(first && second);
    const { animal } = game.step(state, [null, null]);
    const players = [{ ...first, x: animal.x, y: 3, z: -10 }, second];
    return { ...state, animal, players, won: resetIn > 0, resetIn };
  };
  const rescue = play(near(0), forward, 4);
  const arrived = rescue.at(-1);
  assert(arrived);
  rescue.push(...play(arrived, null, 4).slice(1));
  const restart = play(near(1, 5), null, 10);
  assert.deepEqual([rescue.at(-1)?.level, restart.at(-1)?.level], [1, 0]);
  const home = game.initial();
  const cases: [State[], ((index: number) => boolean[])?][] = [
    [rescue],
    [restart],
    // A player joins at index 5. The host then starts a new match.
    [[...play(near(0), null, 4), ...play(home, null, 5)], index => [true, index >= 5]],
  ];
  for (const [states, connected] of cases) {
    const views = watch(states, connected);
    const zs = views.map(view => view.players[0]?.z ?? 0);
    // Every fox stands beside the bird or at the entrance, never on the way between them.
    assert(zs.some(z => z < -9) && zs.at(-1) === 11);
    assert(zs.every(z => z < -9 || z === 11));
    // The scenery changes on the same frame as the fox.
    const arrival = zs.indexOf(11);
    assert.equal(views[arrival]?.level, states.at(-1)?.level);
    assert((views[arrival]?.tick ?? 99) < 5);
  }
});

test("a jump of more than two metres in one valley snaps, a run after a lost snapshot does not", () => {
  const from = game.initial();
  const shift = (metres: number) => {
    const [first, second] = from.players;
    assert(first && second);
    return { ...from, tick: 2, players: [first, { ...second, z: second.z - metres }] };
  };
  const far = shift(2.1);
  assert.equal(blend(from, far, 0.1), far);
  assert.equal(blend(from, shift(0.5), 0.5).players[1]?.z, 10.75);
  const earlier = { ...from, tick: 1 };
  assert.equal(blend({ ...from, tick: 9 }, earlier, 0.5), earlier);
});
