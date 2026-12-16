import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { compare, measure, meetsTargets, profiles, targets } from "../examples/seed-dash/latency.ts";
import { game as seedDash, type Field, type Point } from "../examples/seed-dash/game.ts";
import { connect } from "../src/client/connection.ts";
import { connectRoom, type RoomSnapshot } from "../src/client/rooms.ts";
import type { PrivateGame, Snapshot } from "../src/game.ts";
import { createPredictor } from "../src/predict.ts";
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
  distance: (a: View, b: View) => Math.abs(a.position - b.position),
};

/** A room and one client on a fixed network delay, in virtual time. */
function network(upMs: number, downMs: number, options: Parameters<typeof createPredictor<View, Move>>[0]) {
  const match = createMatch(corridor);
  const display = createPredictor<View, Move>(options);
  const queue: { at: number; run: () => void }[] = [];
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
    later(downMs, () => display.receive(frame, now));
    later(corridor.tickMs, tick);
  }
  later(corridor.tickMs, tick);
  return {
    display,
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
  assert.equal(net.display.stats().lastCorrection, 0);
  assert.equal(net.display.stats().maxCorrection, 1);
  assert(net.display.stats().corrections >= 1);
  const response = net.display.stats().responseMs ?? 0;
  assert(response >= 80 && response <= 80 + corridor.tickMs, String(response));
});

test("an older snapshot changes nothing and a snapshot without counters shows the room's state", () => {
  const display = createPredictor<View, Move>(walk);
  const frame = (tick: number, position: number, ack = 0): Snapshot<View> => ({
    slot: 0,
    connected: [true],
    state: { position },
    tick,
    ack,
  });
  assert.equal(display.view(0), undefined);
  assert(display.receive(frame(5, 5), 500));
  display.input(1, { step: 1 }, 510);
  assert(!display.receive(frame(4, 4), 520));
  assert.equal(display.latest?.tick, 5);
  assert.equal(display.stats().pending, 1);
  // A repeated tick replaces the state, as a paused room does when it publishes without a step.
  assert(display.receive(frame(5, 5, 1), 530));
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
  ] as const) {
    display.reset();
    display.receive({ ...base, epoch: 1 } as Snapshot<View>, 0);
    display.input(3, { step: 1 }, 10);
    display.input(4, { step: 1 }, 20);
    assert.equal(display.stats().pending, 2, change);
    assert(display.receive(next as Snapshot<View>, 30), change);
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

test("the latency report compares the baseline with prediction under each profile", () => {
  const report = compare();
  assert.deepEqual(report.targets, targets);
  assert.deepEqual(
    report.profiles.map(profile => profile.name),
    Object.keys(profiles),
  );
  for (const { name, runs, sameServerState } of report.profiles) {
    // The display mode never changes what the room decides. Replay reproduces the final state.
    assert(sameServerState, name);
    for (const run of runs) assert(run.replayed, `${name} ${run.mode}`);
    const [off, smooth, predicted] = runs;
    assert(off && smooth && predicted);
    assert.equal(off.meetsTargets, false, name);
    assert.equal(smooth.meetsTargets, false, name);
    assert(predicted.meetsTargets, `${name} ${JSON.stringify(predicted.players)}`);
    const baselines = off.players;
    for (const [index, player] of predicted.players.entries()) {
      const baseline: (typeof baselines)[number] | undefined = baselines[index];
      assert(baseline, name);
      assert(player.responseMs.p95 < baseline.responseMs.p95 / 4, name);
      // The rules ignore taps while a round ends, and a quick second tap replaces the first.
      assert(player.shown >= player.taps * 0.85, name);
      assert.equal(player.settledError, 0, name);
      assert.equal(baseline.errorTiles.max, 0, name);
    }
  }
  // Scores change, and some rounds end in a win, so the comparison covers scoring and new rounds.
  const wins = report.profiles.flatMap(profile => profile.runs[0]?.final.wins ?? []);
  assert(wins.reduce((sum, value) => sum + value, 0) >= 3);
  // Same seeds give the same report.
  assert.deepEqual(
    measure(profiles.mobile, "predict", { durationMs: 10_000 }),
    measure(profiles.mobile, "predict", { durationMs: 10_000 }),
  );
  assert(!meetsTargets(measure(profiles.mobile, "off", { durationMs: 10_000 })));
});

test("long resend stalls delay some predictions, but the display still settles on the room's state", () => {
  // One message in five waits 600 ms for a resend. Prediction stops one second past the latest snapshot.
  const stalled = { ...profiles.mobile, loss: 0.2, retransmitMs: 600 };
  const run = measure(stalled, "predict", { durationMs: 20_000, seed: 3 });
  const baseline = measure(stalled, "off", { durationMs: 20_000, seed: 3 });
  assert(run.replayed);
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

test("a resumed private seat starts a new epoch and clears its predictions", { timeout: 6000 }, async t => {
  const host = createRoomHost({ ...seedDash, tickMs: 20 }, {});
  await listen(t, host);
  function player(request: Parameters<typeof connectRoom>[0]) {
    const changed = new EventTarget();
    const display = createPredictor<Field, Point>({ tickMs: 20, predict: view => view });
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
  a.client.close();
  const paused = await b.until(frame => frame.phase === "paused");
  assert(paused.epoch > playing.epoch);
  assert.equal(b.display.stats().pending, 0);
  const c = player({ type: "resume", token: a.token() });
  const resumed = await c.until(frame => frame.phase === "playing");
  assert.equal(resumed.ack, 0);
  assert.equal(c.client.send({ x: 1, y: 1 }), 1);
  b.client.close();
  c.client.close();
});
