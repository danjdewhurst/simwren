import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { compare, measure, meetsTargets, profiles, targets } from "../examples/seed-dash/latency.ts";
import { game as seedDash, type Field, type Point } from "../examples/seed-dash/game.ts";
import { displayOptions, distance, motion, scene } from "../examples/seed-dash/motion.ts";
import { connect } from "../src/client/connection.ts";
import { connectRoom, type RoomSnapshot } from "../src/client/rooms.ts";
import type { Game, PrivateGame, Snapshot } from "../src/game.ts";
import { createPredictor } from "../src/predict.ts";
import { createRandom } from "../src/random.ts";
import { createHost, createRoomHost } from "../src/server/host.ts";
import { createMatch } from "../src/server/match.ts";

// Each player walks right along a corridor. A wall that only the room knows blocks one cell.
type State = { positions: number[]; wall: number };
type View = { position: number };
type Move = { step: 1 };
const corridor: PrivateGame<State, Move, View> = {
  slots: 1,
  tickMs: 100,
  initial: () => ({ positions: [0], wall: 3 }),
  view: (state, slot) => ({ position: state.positions[slot] ?? 0 }),
  accepts: (value): value is Move =>
    typeof value === "object" && value !== null && "step" in value && value.step === 1,
  legal: (state, slot) => (state.positions[slot] ?? 0) + 1 !== state.wall,
  step: (state, inputs) => ({
    ...state,
    positions: state.positions.map((position, slot) => position + (inputs[slot] ? 1 : 0)),
  }),
};
const walk = {
  tickMs: corridor.tickMs,
  predict: (view: View, _slot: number, input: Move | null) => ({ position: view.position + (input ? 1 : 0) }),
};
const gap = (a: View | undefined, b: View | undefined) => Math.abs((a?.position ?? 0) - (b?.position ?? 0));

/** A room and one client on a fixed network delay, in virtual time. */
function network(upMs: number, downMs: number, options: Parameters<typeof createPredictor<View, Move>>[0]) {
  const match = createMatch(corridor);
  const display = createPredictor<View, Move>(options);
  const queue: { at: number; run: () => void }[] = [];
  // How far each snapshot moves the displayed view at the moment it arrives.
  const jumps: number[] = [];
  let now = 0;
  let handled = 0;
  let sequence = 0;
  const later = (delay: number, run: () => void) => queue.push({ at: now + delay, run });
  function until(time: number) {
    for (;;) {
      queue.sort((a, b) => a.at - b.at);
      const next = queue[0];
      if (!next || next.at > time) break;
      queue.shift();
      now = next.at;
      next.run();
    }
    now = time;
  }
  function tick() {
    match.advance();
    const frame = { ...match.snapshot(0, [true]), tick: match.tick, ack: handled } as Snapshot<View>;
    later(downMs, () => {
      const before = display.view(now);
      display.receive(frame, now);
      jumps.push(gap(before, display.view(now)));
    });
    later(corridor.tickMs, tick);
  }
  later(corridor.tickMs, tick);
  return {
    display,
    jumps,
    until,
    get now() {
      return now;
    },
    move() {
      const sent = ++sequence;
      display.input(sent, { step: 1 }, now);
      later(upMs, () => {
        handled = sent;
        match.queue(0, { step: 1 });
      });
    },
    room: () => match.snapshot(0, [true]).state as View,
  };
}

test("a predicted move shows at once and a rejected move returns to the room's position", () => {
  const net = network(40, 40, walk);
  net.until(1000);
  // Learn the delay from moves that the room accepts.
  for (const time of [1030, 1250, 1470]) {
    net.until(time);
    net.move();
  }
  net.until(2000);
  assert.equal(net.room().position, 3 - 1);
  assert.equal(net.display.view(net.now)?.position, 2);
  // The client cannot see the wall at 3, so it predicts the move.
  net.move();
  assert(Math.abs((net.display.view(net.now + 16)?.position ?? 0) - 3) < 1e-9);
  assert.equal(net.display.stats().pending, 1);
  net.until(2300);
  // The acknowledgement arrives with the unchanged position. No stale prediction remains.
  assert.equal(net.room().position, 2);
  assert.equal(net.display.stats().pending, 0);
  assert.equal(net.display.view(net.now)?.position, 2);
  assert.equal(net.jumps[net.jumps.length - 1], 0);
  assert.equal(Math.max(...net.jumps), 1);
  const response = net.display.stats().responseMs ?? 0;
  assert(response >= 80 && response <= 80 + corridor.tickMs, String(response));
});

test("an earlier tick on the same roster starts a new match", () => {
  // Frames arrive in order on one socket, so a lower tick means the room started again.
  const display = createPredictor<View, Move>(walk);
  const frame = (tick: number, position: number, ack = 0): Snapshot<View> => ({
    slot: 0,
    connected: [true, true],
    state: { position },
    tick,
    ack,
  });
  assert.equal(display.view(0), undefined);
  display.receive(frame(500, 9), 500);
  display.input(1, { step: 1 }, 510);
  assert.equal(display.stats().pending, 1);
  display.receive(frame(0, 0), 520);
  assert.equal(display.latest?.tick, 0);
  assert.equal(display.stats().pending, 0);
  assert.deepEqual(display.view(520), { position: 0 });
  // The new match numbers its commands from 1 again.
  display.input(1, { step: 1 }, 530);
  assert.equal(display.stats().pending, 1);
});

test("a repeated tick and a stale or invalid sequence add no prediction", () => {
  const display = createPredictor<View, Move>(walk);
  const frame = (tick: number, position: number, ack = 0): Snapshot<View> => ({
    slot: 0,
    connected: [true],
    state: { position },
    tick,
    ack,
  });
  display.receive(frame(5, 5), 500);
  display.input(1, { step: 1 }, 510);
  // A repeated tick replaces the state, as a waiting room does when it publishes without a step.
  display.receive(frame(5, 5, 1), 530);
  assert.equal(display.stats().pending, 0);
  // Inputs with a stale, invalid or refused sequence never become predictions.
  for (const sequence of [false, 0, 1, 1.5] as const) display.input(sequence, { step: 1 }, 540);
  assert.equal(display.stats().pending, 0);

  const legacy = createPredictor<View, Move>(walk);
  legacy.receive({ slot: 0, connected: [true], state: { position: 7 } }, 0);
  legacy.input(1, { step: 1 }, 0);
  assert.deepEqual(legacy.view(1000), { position: 7 });
  assert.equal(legacy.stats().pending, 0);
});

test("a new epoch, roster or match clears every stale prediction", () => {
  const display = createPredictor<View, Move>(walk);
  const base = { slot: 0, connected: [true, true], state: { position: 4 }, tick: 9, ack: 2 };
  for (const [change, next] of [
    ["epoch", { ...base, epoch: 2 }],
    ["slot", { ...base, slot: 1 }],
    ["roster", { ...base, connected: [true, false] }],
    ["match", { ...base, connected: [true, false], tick: 0, ack: 3 }],
    ["tick", { ...base, epoch: 1, tick: 0, ack: 0 }],
  ] as const) {
    display.reset();
    // The first snapshot starts a view and the next tick goes on with it.
    assert.equal(display.receive({ ...base, tick: 8, epoch: 1 } as Snapshot<View>, 0), true, change);
    assert.equal(display.receive({ ...base, epoch: 1 } as Snapshot<View>, 0), false, change);
    display.input(3, { step: 1 }, 10);
    display.input(4, { step: 1 }, 20);
    assert.equal(display.stats().pending, 2, change);
    assert.equal(display.receive(next as Snapshot<View>, 30), true, change);
    assert.equal(display.stats().pending, 0, change);
    assert.deepEqual(display.view(30), next.state, change);
  }
  display.reset();
  assert.equal(display.view(0), undefined);
  assert.equal(display.stats().tick, -1);
});

test("interpolation shows a past tick between two snapshots and holds the latest on a gap", () => {
  const display = createPredictor<View, Move>({
    tickMs: 100,
    blend: (from, to, t) => ({ position: from.position + (to.position - from.position) * t }),
  });
  for (let tick = 1; tick <= 10; tick++)
    display.receive({ slot: 0, connected: [true], state: { position: tick * 2 }, tick }, tick * 100 + 30);
  // One tick behind the room, so position 9.5 lies between snapshots 9 and 10.
  assert.equal(display.view(1080)?.position, 19);
  assert.equal(display.stats().aheadTicks, -0.5);
  // No snapshot for 600 ms. The view stops at the latest state rather than guessing.
  assert.equal(display.view(1700)?.position, 20);
  const plain = createPredictor<View, Move>({ tickMs: 100 });
  plain.receive({ slot: 0, connected: [true], state: { position: 2 }, tick: 1 }, 100);
  assert.deepEqual(plain.view(5000), { position: 2 });
});

/** Feed one snapshot per tick through a seeded ordered link. Return the tick shown at each 60 Hz frame. */
function shownTicks(
  options: { tickMs: number; spike?: boolean },
  seed: number,
  link = { oneWayMs: 80, jitterMs: 40 },
) {
  const random = createRandom(seed).next;
  const { tickMs } = options;
  const display = createPredictor<number, number>({ tickMs, blend: (from, to, t) => from + (to - from) * t });
  const queue: { at: number; tick: number }[] = [];
  const shown: { now: number; tick: number }[] = [];
  let sent = 0;
  let last = 0;
  for (let frame = 0; frame < 1800; frame++) {
    const now = (frame * 1000) / 60;
    while ((sent + 1) * tickMs <= now) {
      const at = ++sent * tickMs;
      const jitter = (random() * 2 - 1) * link.jitterMs + (random() < 0.01 ? 200 : 0);
      const spike = options.spike && at >= 10_000 && at < 12_000 ? 400 : 0;
      last = Math.max(last, at + link.oneWayMs + jitter + spike);
      queue.push({ at: last, tick: sent });
    }
    for (let next = queue[0]; next && next.at <= now; next = queue[0]) {
      queue.shift();
      display.receive({ slot: 0, connected: [true], state: next.tick, tick: next.tick }, next.at);
    }
    const tick = display.view(now);
    if (tick !== undefined) shown.push({ now, tick });
  }
  return shown;
}

test("interpolation never shows an earlier tick on a jittery link", () => {
  for (const tickMs of [40, 50, 125])
    for (const seed of [1, 2]) {
      const shown = shownTicks({ tickMs }, seed);
      assert(shown.length > 1700);
      for (const [index, { now, tick }] of shown.entries()) {
        const previous = shown[index - 1]?.tick ?? 0;
        assert(tick >= previous, `${tickMs} ms, seed ${seed}, ${now} ms: ${previous} to ${tick}`);
      }
    }
});

test("interpolation returns to its usual delay after a delay spike", () => {
  for (const tickMs of [40, 125])
    for (const seed of [1, 2]) {
      const calm = shownTicks({ tickMs }, seed);
      const spiked = shownTicks({ tickMs, spike: true }, seed);
      const at = (run: typeof calm, time: number) => run.find(({ now }) => now >= time)?.tick ?? Number.NaN;
      // The spike shows, so the check below has something to recover from.
      assert(at(spiked, 10_450) < at(calm, 10_450) - 1, `${tickMs} ms, seed ${seed}`);
      // The lateness window holds 32 snapshots. The arrivals of the spike leave it within five seconds.
      const settled = calm.filter(({ now }) => now >= 17_500);
      const later = spiked.filter(({ now }) => now >= 17_500);
      assert.deepEqual(later, settled, `${tickMs} ms, seed ${seed}`);
    }
});

test("a new match or a reset interpolates from its own first ticks", () => {
  const display = createPredictor<number, number>({
    tickMs: 100,
    blend: (from, to, t) => from + (to - from) * t,
  });
  const receive = (tick: number, at: number, epoch = 1) =>
    display.receive({ slot: 0, connected: [true], state: tick, tick, epoch } as Snapshot<number>, at);
  const play = (first: number, start: number, epoch?: number) => {
    for (let tick = 0; tick < 5; tick++) receive(first + tick, start + tick * 100, epoch);
    // Half a tick past the last snapshot, one tick behind the room. A floor from an earlier match shows a later tick.
    assert.equal(display.view(start + 450), first + 3.5);
  };
  play(500, 0);
  // An older time keeps the tick on display.
  assert.equal(display.view(400), 503.5);
  play(1, 1000);
  play(3, 2000, 2);
  display.reset();
  play(2, 3000, 2);
});

test("prediction keeps the game's input policy and stops at the look-ahead limit", () => {
  const steps: (number | null)[] = [];
  const display = createPredictor<number, number>({
    tickMs: 50,
    inputPolicy: "first",
    maxAheadMs: 200,
    predict: (view, _slot, input) => {
      steps.push(input);
      return view + (input ?? 0);
    },
  });
  display.receive({ slot: 0, connected: [true], state: 0, tick: 1, ack: 0 }, 50);
  display.input(1, 1, 50);
  display.input(2, 10, 51);
  // The first command of the tick wins, as in the room. Four ticks at most past the snapshot.
  assert.equal(display.view(60_000), 1);
  assert.deepEqual(steps, [1, null, null, null]);
  assert.equal(display.stats().aheadTicks, 4);
  assert.throws(() => createPredictor({ tickMs: 0 }), RangeError);
  assert.throws(() => createPredictor({ tickMs: 50, maxAheadMs: -1 }), RangeError);
});

test("the look-ahead never passes a limit that is not a whole number of ticks", () => {
  const position = (maxAheadMs: number, blended: boolean) => {
    const display = createPredictor<number, number>({
      tickMs: 100,
      maxAheadMs,
      predict: view => view + 1,
      ...(blended ? { blend: (from: number, to: number, t: number) => from + (to - from) * t } : {}),
    });
    display.receive({ slot: 0, connected: [true], state: 0, tick: 1, ack: 0 }, 100);
    const view = display.view(60_000);
    assert.equal(display.stats().aheadTicks, view);
    return view;
  };
  // Blending can stop between two ticks. Without it, the display shows whole ticks only.
  assert.deepEqual(
    [0, 25, 150, 200].map(limit => position(limit, true)),
    [0, 0.25, 1.5, 2],
  );
  assert.deepEqual(
    [0, 1, 150, 200].map(limit => position(limit, false)),
    [0, 0, 1, 2],
  );
});

test("a missed first snapshot does not look like a slow cadence", () => {
  const display = createPredictor<number, number>({ tickMs: 100, predict: view => view + 1 });
  const receive = (tick: number, ack: number) =>
    display.receive({ slot: 0, connected: [true], state: 0, tick, ack }, tick * 100);
  receive(10, 0);
  display.input(1, 1, 1000);
  display.input(2, 1, 1000);
  receive(15, 2);
  // Half a tick of default lead shows one whole tick ahead.
  display.view(1500);
  assert.equal(display.stats().aheadTicks, 0.5);
});

test("interpolation moves between the first snapshots of a slow cadence", () => {
  const display = createPredictor<number, number>({
    tickMs: 10,
    blend: (from, to, t) => from + (to - from) * t,
  });
  const receive = (tick: number) =>
    display.receive({ slot: 0, connected: [true], state: tick, tick }, tick * 10);
  receive(10);
  for (const tick of [20, 30, 40]) {
    receive(tick);
    // The display enters each new gap from its start instead of jumping to its end.
    const shown = [0, 25, 50, 75].map(ms => display.view(tick * 10 + ms));
    assert.deepEqual(shown, [tick - 10, tick - 7.5, tick - 5, tick - 2.5]);
  }
});

test("a command stays pending until the room acknowledges it, however long that takes", () => {
  const display = createPredictor<number, number>({
    tickMs: 100,
    maxAheadMs: 100,
    predict: (view, _slot, input) => view + (input ?? 0),
  });
  const receive = (tick: number, state: number, ack: number) =>
    display.receive({ slot: 0, connected: [true], state, tick, ack }, tick * 100);
  receive(1, 0, 0);
  display.input(1, 5, 100);
  for (let tick = 2; tick <= 40; tick++) {
    receive(tick, 0, 0);
    assert.equal(display.stats().pending, 1);
    assert.equal(display.view(tick * 100 + 60), 5);
  }
  receive(41, 5, 1);
  assert.equal(display.stats().pending, 0);
  assert.equal(display.stats().responseMs, 4000);
  assert.equal(display.view(4160), 5);
});

test("the default input policy predicts the last command of a tick", () => {
  const display = createPredictor<number, number>({
    tickMs: 50,
    predict: (view, _slot, input) => view + (input ?? 0),
  });
  display.receive({ slot: 0, connected: [true], state: 0, tick: 1, ack: 0 }, 50);
  display.input(1, 1, 50);
  display.input(2, 10, 51);
  assert.equal(display.view(60), 10);
});

test("prediction with blending shows the blend of the two predicted ticks around the look-ahead", () => {
  const display = createPredictor<number, number>({
    tickMs: 100,
    predict: (view, _slot, input) => view + 1 + (input ?? 0),
    blend: (from, to, t) => from + (to - from) * t,
  });
  display.receive({ slot: 0, connected: [true], state: 0, tick: 1, ack: 0 }, 0);
  display.input(1, 10, 0);
  // Half a tick of lead plus a quarter tick since the snapshot: 0.75 of the way from tick 1 to tick 2.
  assert.equal(display.view(25), 11 * 0.75);
  assert.equal(display.stats().aheadTicks, 0.75);
  assert.equal(display.view(125), 11 + 0.75);
});

test("a paused room or a repeated tick shows the room's state without look-ahead", () => {
  const display = createPredictor<View, Move>(walk);
  const frame = { slot: 0, connected: [true, true], state: { position: 5 }, tick: 5, ack: 0, epoch: 1 };
  display.receive({ ...frame, phase: "playing" }, 500);
  display.input(1, { step: 1 }, 510);
  assert.equal(display.view(700)?.position, 6);
  display.receive({ ...frame, epoch: 2, phase: "paused" }, 720);
  display.input(1, { step: 1 }, 730);
  assert.deepEqual(display.view(1500), { position: 5 });
  assert.equal(display.stats().aheadTicks, 0);

  // A single room that waits for a full roster publishes the same tick again.
  const waiting = createPredictor<View, Move>(walk);
  const solo = { slot: 0, connected: [true, false], state: { position: 5 }, tick: 5, ack: 0 };
  waiting.receive(solo, 500);
  waiting.receive(solo, 600);
  waiting.input(1, { step: 1 }, 610);
  assert.deepEqual(waiting.view(1500), { position: 5 });
  assert.equal(waiting.stats().aheadTicks, 0);

  // A running match with distant snapshots repeats the last one to show that the connection is alive.
  const quiet = createPredictor<View, Move>(walk);
  const full = { ...solo, connected: [true, true], tick: 200 };
  quiet.receive({ ...full, tick: 0 }, 0);
  quiet.receive(full, 20_000);
  assert.equal(quiet.view(35_000)?.position, 5);
  assert.equal(quiet.stats().aheadTicks, 10);
  quiet.receive(full, 35_000);
  assert.equal(quiet.view(35_020)?.position, 5);
  assert.equal(quiet.stats().aheadTicks, 10);
  // The same match then waits, because a player left. The new roster and its repeats hold the display.
  for (const at of [36_000, 36_100]) quiet.receive({ ...solo, tick: 200 }, at);
  assert.deepEqual(quiet.view(37_000), { position: 5 });
  assert.equal(quiet.stats().aheadTicks, 0);

  // After a reset the room publishes tick 0 once before the timer repeats it, so the first tick-0 frame waits too.
  const reset = createPredictor<View, Move>(walk);
  reset.receive({ ...solo, tick: 0 }, 500);
  reset.input(1, { step: 1 }, 510);
  assert.deepEqual(reset.view(620), { position: 5 });
  assert.equal(reset.stats().aheadTicks, 0);
  reset.receive({ ...solo, tick: 1, ack: 1, state: { position: 6 } }, 625);
  reset.input(2, { step: 1 }, 630);
  assert.equal(reset.view(700)?.position, 7);
});

test("a snapshot with a tick but no ack interpolates and never predicts", () => {
  const display = createPredictor<View, Move>({
    ...walk,
    blend: (from, to, t) => ({ position: from.position + (to.position - from.position) * t }),
  });
  display.receive({ slot: 0, connected: [true], state: { position: 5 }, tick: 5 }, 500);
  display.input(1, { step: 1 }, 510);
  assert.equal(display.stats().pending, 0);
  assert.deepEqual(display.view(900), { position: 5 });
  display.receive({ slot: 0, connected: [true], state: { position: 6 }, tick: 6 }, 600);
  assert.deepEqual(display.view(650), { position: 5.5 });
});

test("interpolation across a missed snapshot blends the nearest snapshots", () => {
  const display = createPredictor<View, Move>({
    tickMs: 100,
    blend: (from, to, t) => ({ position: from.position + (to.position - from.position) * t }),
  });
  const receive = (tick: number, at: number) =>
    display.receive({ slot: 0, connected: [true], state: { position: tick * 2 }, tick }, at);
  // Two snapshots arrive 0.6 ticks late, so the display waits 1.6 ticks. Tick 11 never arrives.
  for (let tick = 1; tick <= 10; tick++) receive(tick, tick * 100 + (tick === 3 ? 60 : 0));
  receive(12, 1260);
  receive(13, 1300);
  // Tick 11.4 lies 0.7 of the way from tick 10 to tick 12.
  const shown = display.view(1300)?.position ?? 0;
  assert(Math.abs(display.stats().aheadTicks + 1.6) < 1e-9, String(display.stats().aheadTicks));
  assert(Math.abs(shown - 22.8) < 1e-9, String(shown));
});

test("a command handled across a missed snapshot adds no lead sample", () => {
  const display = createPredictor<View, Move>(walk);
  const frame = (tick: number, ack: number): Snapshot<View> => ({
    slot: 0,
    connected: [true],
    state: { position: 0 },
    tick,
    ack,
  });
  display.receive(frame(10, 0), 1000);
  display.receive(frame(11, 0), 1100);
  display.input(1, { step: 1 }, 1100);
  display.input(2, { step: 1 }, 1100);
  // Ticks 12 to 14 never arrive. The room could have handled both commands at tick 12.
  display.receive(frame(15, 2), 1500);
  display.view(1500);
  assert.equal(display.stats().aheadTicks, 0.5);
});

test("a reduced snapshot rate still skips a lead sample across a missed snapshot", () => {
  const display = createPredictor<View, Move>(walk);
  const frame = (tick: number, ack: number): Snapshot<View> => ({
    slot: 0,
    connected: [true],
    state: { position: 0 },
    tick,
    ack,
  });
  for (const tick of [2, 4, 6, 8]) display.receive(frame(tick, 0), tick * 100);
  display.input(1, { step: 1 }, 800);
  display.input(2, { step: 1 }, 800);
  // Ticks 10 to 14 never arrive, so the handling tick has four times the usual doubt.
  display.receive(frame(16, 2), 1600);
  display.view(1600);
  assert.equal(display.stats().aheadTicks, 0.5);
  // Both commands took one or two ticks: each delay lies between 0 and 2 ticks, so the lead becomes 1.
  display.input(3, { step: 1 }, 1600);
  display.input(4, { step: 1 }, 1600);
  display.receive(frame(18, 4), 1800);
  display.view(1800);
  assert.equal(display.stats().aheadTicks, 1);
});

test("the clock follows a longer network delay within one second", () => {
  const display = createPredictor<View, Move>(walk);
  const frame = (tick: number): Snapshot<View> => ({
    slot: 0,
    connected: [true],
    state: { position: 0 },
    tick,
    ack: 0,
  });
  for (let tick = 1; tick <= 60; tick++) display.receive(frame(tick), tick * 100 + 20);
  // The delay grows from 20 ms to 220 ms. Ten snapshots later, the display no longer runs two ticks ahead.
  for (let tick = 61; tick <= 70; tick++) display.receive(frame(tick), tick * 100 + 220);
  display.view(7220);
  assert.equal(display.stats().aheadTicks, 0.5);
});

test("the clock keeps the look-ahead in range and its rate clamped under jitter, stalls and skew", () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const frame = (tick: number): Snapshot<View> => ({
    slot: 0,
    connected: [true],
    state: { position: 0 },
    tick,
    ack: 0,
  });
  // A server tick of 100 ms, 250 ms (slow) and 40 ms (fast), against a client tickMs of 100. The rate follows a
  // slow server down, with 0.8 of its real rate for the jitter. A fast one never speeds it up by more than 1.25.
  for (const scale of [1, 2.5, 0.4]) {
    const display = createPredictor<View, Move>(walk);
    const rates: number[] = [];
    let arrival = 0;
    for (let tick = 1; tick <= 200; tick++) {
      let at = tick * 100 * scale + 60 + (random() * 2 - 1) * 40;
      // A stall holds ticks 80 to 89, then they arrive in one burst with tick 90.
      if (tick >= 80 && tick < 90) at = 90 * 100 * scale + 60;
      arrival = Math.max(arrival, at);
      display.receive(frame(tick), arrival);
      const ahead = [0, 20].map(wait => {
        display.view(arrival + wait);
        return display.stats().aheadTicks;
      });
      for (const value of ahead) assert(value >= 0 && value <= 10, `${scale} ${tick} ${value}`);
      const [first = 0, second = 0] = ahead;
      if (first > 0 && second < 10) rates.push((second - first) / 0.2);
    }
    assert(rates.length > 100, String(scale));
    const slowest = 0.8 / Math.max(1, scale);
    for (const rate of rates) assert(rate >= slowest - 1e-9 && rate <= 1.25 + 1e-9, `${scale} ${rate}`);
  }
});

/** A walker with 60 ms each way. The player starts, stops and turns every `tapMs`. Return each correction. */
function walker(options: {
  tapMs: number;
  /** The real length of the room's tick. The game asks for 50 ms. */
  roomMs?: number;
  /** Hold all messages in both directions from the first time to the second. */
  held?: readonly [number, number];
  /** The extra delay of each command. */
  lateMs?: (sequence: number) => number;
}) {
  type Walk = { x: number; speed: number };
  const { tapMs, roomMs = 50, held, lateMs = () => 0 } = options;
  const rules: Game<Walk, number> = {
    slots: 1,
    tickMs: 50,
    initial: () => ({ x: 0, speed: 0 }),
    accepts: (value): value is number => typeof value === "number",
    step: ({ x, speed }, [input]) => ({ x: x + (input ?? speed), speed: input ?? speed }),
  };
  const match = createMatch(rules);
  const display = createPredictor<Walk, number>({
    tickMs: 50,
    predict: (view, _slot, input) => rules.step(view, [input]),
    blend: (from, to, t) => ({ ...to, x: from.x + (to.x - from.x) * t }),
  });
  const arrivals = new Map<number, (() => void)[]>();
  const corrections: { at: number; by: number; ahead: number }[] = [];
  let [ack, sent] = [0, 0];
  for (let now = 0; now < 30_000; now++) {
    const deliver = (run: () => void, late = 0) => {
      const at = (held && now >= held[0] && now < held[1] ? held[1] : now) + 60 + late;
      arrivals.set(at, [...(arrivals.get(at) ?? []), run]);
    };
    for (const run of arrivals.get(now) ?? []) run();
    if (now && now % roomMs === 0) {
      match.advance();
      const frame = { ...match.snapshot(0, [true]), tick: match.tick, ack } as Snapshot<Walk>;
      deliver(() => {
        const before = display.view(now)?.x ?? 0;
        display.receive(frame, now);
        const by = Math.abs((display.view(now)?.x ?? 0) - before);
        corrections.push({ at: now, by, ahead: display.stats().aheadTicks });
      });
    }
    if (now > 1000 && now % tapMs === 13) {
      const sequence = ++sent;
      const speed = [1, 0, -1, 0][sequence % 4] ?? 0;
      display.input(sequence, speed, now);
      deliver(() => {
        ack = sequence;
        match.queue(0, speed);
      }, lateMs(sequence));
    }
  }
  return (from: number, to: number) => {
    const part = corrections.filter(({ at }) => at >= from && at < to);
    assert(part.length > 5, String(part.length));
    const ahead = part.map(entry => entry.ahead);
    return {
      by: Math.max(...part.map(({ by }) => by)),
      ahead: Math.max(...ahead),
      leastAhead: Math.min(...ahead),
    };
  };
}

test("a stop does not overrun on a host that ticks slower than the game asks", () => {
  for (const roomMs of [50, 60, 75, 100, 150, 400]) {
    const { by, ahead } = walker({ tapMs: 700, roomMs })(10_000, 30_000);
    // A round trip takes 120 ms and the command waits for one tick. One tick of doubt remains.
    assert(by <= 1.1, `${roomMs} ms: ${by} steps`);
    assert(ahead <= 120 / roomMs + 2, `${roomMs} ms: ${ahead} ticks ahead`);
  }
});

test("one stall that holds several commands spoils the look-ahead for less than a second", () => {
  // The third stall holds seven commands of the sixteen that the predictor remembers.
  for (const [tapMs, stallMs] of [
    [300, 1000],
    [500, 1500],
    [300, 2000],
  ] as const) {
    const label = `${tapMs} ms, ${stallMs} ms`;
    const end = 10_000 + stallMs;
    const part = walker({ tapMs, held: [10_000, end] });
    const calm = part(8000, 10_000);
    assert(calm.by <= 1.1 && calm.ahead < 4, `${label}: ${JSON.stringify(calm)}`);
    const after = part(end + 1000, end + 10_000);
    assert(after.by <= 1.1 && after.ahead < 4.5, `${label}: ${JSON.stringify(after)}`);
  }
});

test("ordinary jitter of more than one tick does not move the look-ahead", () => {
  // First one command in three is 80 ms late, then two in three. The usual range of the delay stays the same.
  const lateMs = (sequence: number) => (sequence % 3 < (sequence < 50 ? 1 : 2) ? 80 : 0);
  const { ahead, leastAhead } = walker({ tapMs: 300, lateMs })(8000, 30_000);
  assert(ahead - leastAhead < 0.5, `${leastAhead} to ${ahead} ticks ahead`);
});

test("receive never runs the game's predict or blend, and stats hold only the display counters", () => {
  let calls = 0;
  const display = createPredictor<View, Move>({
    ...walk,
    predict: (view, slot, input) => {
      calls++;
      return walk.predict(view, slot, input);
    },
    blend: (from, to, t) => {
      calls++;
      return { position: from.position + (to.position - from.position) * t };
    },
  });
  for (let tick = 1; tick <= 20; tick++) {
    display.receive({ slot: 0, connected: [true], state: { position: tick }, tick, ack: 0 }, tick * 100);
    display.input(tick, { step: 1 }, tick * 100 + 10);
  }
  assert.equal(calls, 0);
  assert.deepEqual(Object.keys(display.stats()).sort(), ["aheadTicks", "pending", "responseMs", "tick"]);
});

test("the predictor runs without Array.prototype.toSorted, as in Safari 15", t => {
  const toSorted = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
  assert(toSorted);
  Reflect.deleteProperty(Array.prototype, "toSorted");
  t.after(() => Object.defineProperty(Array.prototype, "toSorted", toSorted));
  const net = network(40, 40, {
    ...walk,
    blend: (from, to, t) => ({ position: from.position + (to.position - from.position) * t }),
  });
  for (const time of [1030, 1250, 1470, 1690]) {
    net.until(time);
    net.move();
    net.display.view(net.now);
  }
  net.until(2500);
  assert.equal(net.display.view(net.now)?.position, 2);
  assert(net.display.stats().responseMs !== undefined);
});

test("Seed Dash reads its display mode from the address and honours reduced motion", () => {
  const { tickMs, predict, blend } = motion;
  for (const [mode, reduce, options, label] of [
    [null, false, { tickMs, predict, blend }, "Prediction on"],
    ["unknown", false, { tickMs, predict, blend }, "Prediction on"],
    ["off", false, { tickMs }, "Prediction off"],
    ["smooth", false, { tickMs, blend }, "Smoothing only"],
    // Reduced motion keeps prediction but moves in whole tiles, unless the address names a mode.
    [null, true, { tickMs, predict }, "Prediction on, no smoothing"],
    ["unknown", true, { tickMs, predict }, "Prediction on, no smoothing"],
    ["predict", true, { tickMs, predict, blend }, "Prediction on"],
    ["smooth", true, { tickMs, blend }, "Smoothing only"],
    ["off", true, { tickMs }, "Prediction off"],
  ] as const)
    assert.deepEqual(displayOptions(mode, reduce), { options, label }, `${mode} ${reduce}`);
});

test("Seed Dash takes scores and the result from the room, not the prediction", () => {
  const room = seedDash.initial();
  const shown = {
    ...room,
    birds: room.birds.map((bird, slot) => (slot ? bird : { ...bird, x: 6, score: 1 })),
    winner: 0,
  };
  const frame = scene({ slot: 0, connected: [true, true], state: room }, shown);
  assert.deepEqual(frame.labels, ["Coral (you) · 0", "Sky · 0"]);
  assert.equal(frame.message, "Two players · Race for the gold seed.");
  assert.deepEqual(frame.birds, shown.birds);
  assert.deepEqual(frame.seed, room.seed);
  const named = { slot: 0, connected: [true, true], state: { ...room, winner: 1 }, names: [null, "Bo"] };
  assert.deepEqual(scene(named, room).labels, ["Coral (you) · 0", "Bo · 0"]);
  assert.equal(scene(named, room).message, "Bo wins! New round soon.");
  assert.deepEqual(scene({ slot: 1, connected: [false, true], state: room }, room).labels, [
    "Coral · —",
    "Sky (you) · 0",
  ]);
});

test("the latency report compares the baseline with prediction under each profile", () => {
  const report = compare({ durationMs: 30_000 });
  assert.deepEqual(report.targets, targets);
  assert.deepEqual(
    report.profiles.map(profile => profile.name),
    Object.keys(profiles),
  );
  for (const { name, runs, sanity } of report.profiles) {
    // Harness checks: the display mode never changes what the room decides. Replay reproduces the final state.
    assert(sanity.sameServerState, name);
    for (const run of runs) assert(run.sanity.replayed, `${name} ${run.mode}`);
    const [off, smooth, predicted] = runs;
    assert(off && smooth && predicted);
    assert.equal(off.meetsTargets, false, name);
    assert.equal(smooth.meetsTargets, false, name);
    assert(predicted.meetsTargets, `${name} ${JSON.stringify(predicted.players)}`);
    const baselines = off.players;
    for (const [index, player] of predicted.players.entries()) {
      const baseline: (typeof baselines)[number] | undefined = baselines[index];
      const smoothed: (typeof baselines)[number] | undefined = smooth.players[index];
      assert(baseline && smoothed, name);
      // Smooth shows only room states, so it has no error. It shows them later than off, in smaller steps.
      assert.equal(smoothed.errorTiles.max, 0, name);
      assert.equal(smoothed.settledError, 0, name);
      assert(smoothed.shownAgeMs > baseline.shownAgeMs, name);
      assert(smoothed.stepTiles.p95 < baseline.stepTiles.p95, name);
      assert(smoothed.stepTiles.p95 <= targets.stepP95Tiles, name);
      assert(baseline.stepTiles.p95 > targets.stepP95Tiles, name);
      // Prediction runs ahead of the room. Its error covers both birds.
      assert(player.shownAgeMs < 0, name);
      assert(player.opponentErrorTiles.mean > 0, name);
      assert(player.responseMs.p95 < baseline.responseMs.p95 / 4, name);
      // The rules ignore taps while a round ends. Every other tap must show.
      assert(player.counted >= player.taps * 0.85, name);
      assert(player.shown >= player.counted, name);
      assert.equal(player.settledError, 0, name);
      assert.equal(baseline.errorTiles.max, 0, name);
    }
  }
  // Scores change, and some rounds end in a win, so the comparison covers scoring and new rounds.
  const wins = report.profiles.flatMap(profile => profile.runs[0]?.final.wins ?? []);
  assert(wins.reduce((sum, value) => sum + value, 0) >= 3);
  // Same seeds give the same report.
  const again = measure(profiles.mobile, "predict", { durationMs: 30_000 });
  assert.deepEqual({ ...again, meetsTargets: meetsTargets(again) }, report.profiles[1]?.runs[2]);
  // A run too short for any tap still reports finite numbers.
  const empty = measure(profiles.lan, "predict", { durationMs: 500 });
  assert.equal(meetsTargets(empty), false, "a run without taps cannot meet the response target");
  for (const player of empty.players) {
    assert.equal(player.taps, 0);
    assert.deepEqual(player.responseMs, { p50: 0, p95: 0, max: 0 });
    assert.deepEqual(player.stepTiles, { mean: 0, p95: 0, max: 0 });
    assert.equal(player.snapshotJumpTiles.max, 0);
  }
});

test("the latency report counts taps that never show as missed responses", () => {
  // A resend of three seconds holds back the snapshots, so the display cannot answer some taps.
  const run = measure({ ...profiles.lan, loss: 0.02, retransmitMs: 3000 }, "predict", { durationMs: 20_000 });
  const [player] = run.players;
  assert(player);
  assert(player.shown < player.counted * 0.95, JSON.stringify(player));
  // Every other target is met, and the taps that did show were quick.
  assert(player.responseMs.p95 <= targets.responseP95Ms);
  for (const { errorTiles, settledError, stepTiles } of run.players) {
    assert(errorTiles.mean <= targets.errorMeanTiles);
    assert(settledError <= targets.settledErrorTiles);
    assert(stepTiles.p95 <= targets.stepP95Tiles);
  }
  assert.equal(meetsTargets(run), false);
});

test("long resend stalls delay some predictions, but the display still settles on the room's state", () => {
  // One message in five waits 600 ms for a resend. Prediction stops one second past the latest snapshot.
  const stalled = { ...profiles.mobile, loss: 0.2, retransmitMs: 600 };
  const run = measure(stalled, "predict", { durationMs: 20_000, seed: 3 });
  const baseline = measure(stalled, "off", { durationMs: 20_000, seed: 3 });
  assert(run.sanity.replayed);
  assert.deepEqual(run.final, baseline.final);
  for (const [index, player] of run.players.entries()) {
    assert.equal(player.settledError, 0);
    assert(player.responseMs.p50 < (baseline.players[index]?.responseMs.p50 ?? 0) / 4);
  }
});

function locationAt(t: TestContext, port: number) {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://127.0.0.1:" + port + "/"),
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "location");
  });
}

async function listen(
  t: TestContext,
  host: ReturnType<typeof createHost> | ReturnType<typeof createRoomHost>,
) {
  const { server, sockets } = host;
  t.after(() => {
    if ("rooms" in host) host.rooms.stop();
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  locationAt(t, address.port);
}

test("both room hosts acknowledge each command, including a rejected one", { timeout: 6000 }, async t => {
  const rules = { ...seedDash, tickMs: 20, legal: (_: Field, __: number, input: Point) => input.x !== 0 };
  await listen(t, createHost(rules, {}));
  const changed = new EventTarget();
  let latest: Snapshot<Field> | undefined;
  const display = createPredictor<Field, Point>({ tickMs: 20 });
  const client = connect<Field, Point>(
    snapshot => {
      latest = snapshot;
      display.receive(snapshot, performance.now());
      changed.dispatchEvent(new Event("draw"));
    },
    () => {},
  );
  const until = async (done: (frame: Snapshot<Field>) => boolean) => {
    while (!latest || !done(latest)) await once(changed, "draw", { signal: t.signal });
    return latest;
  };
  await until(frame => frame.tick !== undefined);
  const first = client.send({ x: 6, y: 4 });
  const rejected = client.send({ x: 0, y: 0 });
  assert.equal(first, 1);
  assert.equal(rejected, 2);
  display.input(first, { x: 6, y: 4 }, performance.now());
  display.input(rejected, { x: 0, y: 0 }, performance.now());
  const handled = await until(frame => (frame.ack ?? 0) >= 2);
  assert.equal(handled.state.birds[0]?.target.x, 6);
  assert.equal(display.stats().pending, 0);
  client.close();
});

test("a new connection in a reused single-room slot starts again at ack 0", { timeout: 6000 }, async t => {
  await listen(t, createHost({ ...seedDash, tickMs: 20 }, {}));
  async function socket() {
    const peer = new WebSocket(new URL("/play", location.href));
    const frames: Snapshot<Field>[] = [];
    const changed = new EventTarget();
    peer.onmessage = event => {
      frames.push(JSON.parse(String(event.data)));
      changed.dispatchEvent(new Event("frame"));
    };
    await once(peer, "open", { signal: t.signal });
    return {
      peer,
      frames,
      async until(done: (frame: Snapshot<Field>) => boolean) {
        for (;;) {
          const frame = frames[frames.length - 1];
          if (frame && done(frame)) return frame;
          await once(changed, "frame", { signal: t.signal });
        }
      },
    };
  }
  const first = await socket();
  await first.until(() => true);
  first.peer.send(JSON.stringify({ x: 2, y: 2 }));
  first.peer.send(JSON.stringify({ x: 3, y: 3 }));
  assert.equal((await first.until(frame => frame.ack === 2)).slot, 0);
  const closed = once(first.peer, "close", { signal: t.signal });
  first.peer.close();
  await closed;
  const second = await socket();
  const frame = await second.until(() => true);
  assert.equal(frame.slot, 0);
  assert.equal(frame.ack, 0);
  second.peer.close();
});

test("a resumed private seat starts a new epoch and clears its predictions", { timeout: 6000 }, async t => {
  const host = createRoomHost({ ...seedDash, tickMs: 20 }, {});
  await listen(t, host);
  function player(
    request: Parameters<typeof connectRoom>[0],
    display = createPredictor<Field, Point>({ tickMs: 20, predict: motion.predict }),
  ) {
    const changed = new EventTarget();
    let latest: RoomSnapshot<Field> | undefined;
    let token = "";
    let invite: string | undefined;
    const client = connectRoom<Field, Point>(request, {
      seat(seat) {
        token = seat.token;
        invite = seat.invite;
      },
      draw(frame) {
        latest = frame;
        display.receive(frame, performance.now());
        changed.dispatchEvent(new Event("draw"));
      },
      closed: () => changed.dispatchEvent(new Event("draw")),
    });
    return {
      client,
      display,
      token: () => token,
      invite: () => invite,
      async until(done: (frame: RoomSnapshot<Field>) => boolean) {
        while (!latest || !done(latest)) await once(changed, "draw", { signal: t.signal });
        return latest;
      },
    };
  }
  const a = player({ type: "create" });
  await a.until(frame => frame.phase === "waiting");
  // A paused or waiting room shows its state without look-ahead.
  a.display.view(performance.now() + 500);
  assert.equal(a.display.stats().aheadTicks, 0);
  const invite = a.invite();
  assert(invite);
  const b = player({ type: "join", invite });
  const playing = await b.until(frame => frame.phase === "playing");
  const sent = b.client.send({ x: 2, y: 2 });
  assert.equal(sent, 1);
  b.display.input(sent, { x: 2, y: 2 }, performance.now());
  const handled = await b.until(frame => (frame.ack ?? 0) >= 1);
  assert.equal(handled.epoch, playing.epoch);
  assert.equal(b.display.stats().pending, 0);
  // A command that the room never handles stays pending until the epoch changes.
  b.display.input(2, { x: 3, y: 3 }, performance.now());
  assert.equal(b.display.stats().pending, 1);
  // The same predictor serves this player across a close and a resume. Three commands never reach the room.
  for (const sequence of [1, 2, 3]) a.display.input(sequence, { x: 5, y: 0 }, performance.now());
  assert.equal(a.display.stats().pending, 3);
  a.client.close();
  const paused = await b.until(frame => frame.phase === "paused");
  assert(paused.epoch > playing.epoch);
  assert.equal(b.display.stats().pending, 0);
  const c = player({ type: "resume", token: a.token() }, a.display);
  const resumed = await c.until(frame => frame.phase === "playing");
  assert.equal(resumed.ack, 0);
  assert.equal(a.display.stats().pending, 0);
  // The new connection numbers its commands from 1 again, and the predictor accepts them.
  const own = resumed.state.birds[resumed.slot];
  assert(own);
  const target = { x: own.x, y: own.y ? 0 : 8 };
  const again = c.client.send(target);
  assert.equal(again, 1);
  const now = performance.now();
  a.display.input(again, target, now);
  assert.equal(a.display.stats().pending, 1);
  const latest = a.display.latest;
  const moved = a.display.view(now);
  assert(latest && moved);
  assert(distance(moved, latest.state, latest.slot) >= 1);
  b.client.close();
  c.client.close();
});

test("prediction delay changes presentation without rescheduling commands", () => {
  const options = {
    tickMs: 40,
    predict: (n: number, _slot: number, input: number | null) => n + (input ?? 0),
    blend: (a: number, b: number, t: number) => a + (b - a) * t,
  };
  for (const predictionDelayMs of [-1, NaN, Infinity])
    assert.throws(() => createPredictor({ ...options, predictionDelayMs }), RangeError);
  for (const predictionDelayMs of [0, 20, 100]) {
    const predictor = createPredictor({ ...options, predictionDelayMs });
    predictor.receive({ state: 0, tick: 3, ack: 0, connected: [true], slot: 0 }, 0);
    predictor.input(1, 1, 0);
    assert.equal(predictor.view(10), Math.max(0, 0.75 - predictionDelayMs / 40));
    assert.equal(predictor.view(40 + predictionDelayMs), 1);
  }
});

test("the display delay stays at half a game tick when the host runs slow", () => {
  const predictor = createPredictor<number, number>({
    tickMs: 40,
    predictionDelayMs: 20,
    predict: n => n + 1,
    blend: (a, b, t) => a + (b - a) * t,
  });
  for (let tick = 1; tick <= 12; tick++) {
    predictor.receive({ state: tick, tick, ack: 0, slot: 0, connected: [true] }, tick * 50);
  }
  assert.equal(predictor.view(625), 12.5);
});

test("the latency trial accepts seeds above the 32-bit range of its generators", () => {
  const report = measure(profiles.lan, "predict", { seed: 1_000_000, durationMs: 4000 });
  assert(report.sanity.replayed);
});
