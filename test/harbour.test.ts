import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { bots } from "../examples/harbour/bot.ts";
import {
  type Boat,
  buoys,
  draught,
  game,
  goal,
  harbour,
  hull,
  litBuoy,
  type Move,
  resultTicks,
  rocks,
  startTicks,
  type State,
  swell,
} from "../examples/harbour/game.ts";
import { project } from "../examples/harbour/match.ts";
import { createDisplay } from "../examples/harbour/prediction.ts";
import { createHarbourHost, createHarbourRooms } from "../examples/harbour/serve.ts";
import { createMatch } from "../src/server/match.ts";

const full: Move = { throttle: 100, steer: 0 };

/** A running race with changed boats. */
function race(...boats: Partial<Boat>[]): State {
  const state = game.initial();
  return {
    ...state,
    startIn: 0,
    boats: state.boats.map((boat, slot) => {
      const next = { ...boat, ...boats[slot] };
      return { ...next, y: swell(next.x, next.z) - draught };
    }),
  };
}
function at(state: State, slot: number) {
  const boat = state.boats[slot];
  assert(boat);
  return boat;
}
/** Hold one command for each boat. */
function hold(state: State, inputs: (Move | null)[], ticks: number) {
  let next = state;
  for (let tick = 0; tick < ticks; tick++) next = game.step(next, inputs);
  return next;
}
const angle = (value: number) => Math.atan2(Math.sin(value), Math.cos(value));

test("Harbour Run accepts only whole commands in range and removes a negative zero", () => {
  for (const move of [
    { throttle: 0, steer: 0 },
    { throttle: 100, steer: -100 },
    { throttle: -0, steer: -0 },
  ])
    assert(game.accepts(move));
  for (const move of [
    null,
    [],
    "go",
    {},
    { throttle: 1 },
    { throttle: 101, steer: 0 },
    { throttle: -1, steer: 0 },
    { throttle: 0.5, steer: 0 },
    { throttle: 0, steer: 101 },
    { throttle: 0, steer: Number.NaN },
    { throttle: "1", steer: 0 },
    { throttle: 1, steer: 0, seat: 0 },
  ])
    assert(!game.accepts(move), JSON.stringify(move));
  assert.deepEqual(game.normalizeInput?.({ throttle: -0, steer: -0 }), { throttle: 0, steer: 0 });
});

test("both captains have a seat from the start and wait for the same signal", () => {
  let state = game.initial();
  assert.deepEqual(
    state.boats.map(boat => boat.seats),
    [[0], [0]],
  );
  const [a, b] = state.boats as [Boat, Boat];
  const first = buoys[litBuoy(state) ?? -1];
  assert(first);
  assert.equal(Math.hypot(a.x - first.x, a.z - first.z), Math.hypot(b.x - first.x, b.z - first.z));
  state = hold(state, [full, null], startTicks);
  assert.deepEqual([at(state, 0).x, at(state, 1).x, state.clock], [a.x, b.x, 0]);
  state = hold(state, [full, null], 20);
  assert(at(state, 0).x > a.x + 3);
  assert.equal(at(state, 1).x, b.x);
  assert.equal(state.clock, 20);
});

test("a boat reaches 90% of full speed in about three seconds and turns within the harbour", t => {
  let state = race({ x: -20, z: 20 });
  let ticks = 0;
  for (; at(state, 0).speed < 9.6; ticks++) state = game.step(state, [full, null]);
  t.diagnostic(`90% of full speed after ${(ticks * 0.05).toFixed(2)} s`);
  assert(ticks >= 50 && ticks <= 70, `${ticks} ticks`);
  for (const [throttle, limit] of [
    [100, 11],
    [45, 5.2],
  ] as const) {
    const start = race({ x: 0, z: -4, speed: (throttle / 100) * (8 / 0.75) });
    const next = game.step(start, [{ throttle, steer: 100 }, null]);
    const { x, z, heading } = at(next, 0);
    const radius = Math.hypot(x, z + 4) / heading;
    t.diagnostic(`turn radius at ${throttle}% throttle: ${radius.toFixed(1)} m`);
    assert(radius < limit && radius > limit / 2);
  }
});

test("the engine holds a command for a quarter of a second and then stops", () => {
  let state = hold(race({ x: 0, z: 20 }), [full, null], 20);
  const speeds = [];
  for (let tick = 0; tick < 7; tick++) {
    state = game.step(state, [null, null]);
    speeds.push(at(state, 0).speed);
  }
  const [fifth = 0, sixth = 0, seventh = 0] = speeds.slice(4);
  assert(fifth > at(hold(race({ x: 0, z: 20 }), [full, null], 20), 0).speed);
  assert(sixth < fifth && seventh < sixth, String(speeds));
});

test("a rock or a quay throws a boat back and lets it sail away", t => {
  const [rock] = rocks;
  assert(rock);
  for (const [name, start] of Object.entries({
    rock: { x: rock.x - rock.radius - hull - 3, z: rock.z, heading: 0, speed: 10 },
    quay: { x: 0, z: harbour.radius - hull - 3, heading: Math.PI / 2, speed: 10 },
    boom: { x: harbour.length + harbour.radius - hull - 3, z: 0, heading: 0, speed: 10 },
  })) {
    let state = race(start);
    let impact = 0;
    while (!at(state, 0).bumps) {
      impact = at(state, 0).speed;
      state = game.step(state, [full, null]);
    }
    const back = at(state, 0).speed;
    assert(back < -3.5 && back > -4.5, `${name}: ${impact} became ${back}`);
    let ticks = 0;
    // The captain holds Go and one side.
    for (; at(state, 0).speed < 5; ticks++) {
      state = game.step(state, [{ throttle: 100, steer: 100 }, null]);
      assert(ticks < 60, `${name} holds the boat`);
    }
    t.diagnostic(`${name}: ${impact.toFixed(1)} to ${back.toFixed(1)} m/s, free after ${ticks * 0.05} s`);
  }
});

test("a scrape along the quay keeps most of the speed", () => {
  let state = race({ x: -15, z: 22, heading: 0.4, speed: 10 });
  while (!at(state, 0).bumps) state = game.step(state, [full, null]);
  assert(at(state, 0).speed > 8);
  assert(at(state, 0).heading < 0);
});

test("the bow turns to the chosen side while the boat moves back", () => {
  const start = race({ x: 0, z: 0, speed: -4 });
  assert(at(game.step(start, [{ throttle: 0, steer: 100 }, null]), 0).heading > 0);
});

test("a contact between boats never overlaps, and a stern bump pushes the boat ahead", () => {
  const cases: Record<string, Partial<Boat>[]> = {
    stern: [
      { x: 0, z: 0, speed: 10 },
      { x: 4, z: 0, speed: 4 },
    ],
    bow: [
      { x: -4, z: 0, speed: 10 },
      { x: 4, z: 0, speed: 10, heading: Math.PI },
    ],
    side: [
      { x: 0, z: 0, speed: 10 },
      { x: 5, z: 0, speed: 0, heading: Math.PI / 2 },
    ],
    parallel: [
      { x: 0, z: 0, speed: 9, heading: 0.1 },
      { x: 0, z: 3.4, speed: 9, heading: -0.1 },
    ],
  };
  const after: Record<string, State> = {};
  for (const [name, [a = {}, b = {}]] of Object.entries(cases)) {
    let state = race(a, b);
    for (let tick = 0; tick < 100; tick++) {
      state = game.step(state, [full, full]);
      const [p, q] = state.boats as [Boat, Boat];
      assert(Math.hypot(p.x - q.x, p.z - q.z) >= 2 * hull, `${name} at tick ${tick}`);
      if (p.bumps && !after[name]) after[name] = state;
    }
    // Neither boat holds the other in place.
    const moved = at(state, 0);
    assert(Math.hypot(moved.x - (a.x ?? 0), moved.z - (a.z ?? 0)) > 3, `${name} stays in place`);
  }
  const speed = (name: string, slot: number) => at(after[name] as State, slot).speed;
  assert(speed("stern", 1) > 6 && speed("stern", 0) < speed("stern", 1));
  assert(speed("bow", 0) < -3 && speed("bow", 1) < -3);
  assert(speed("side", 0) < -3);
  assert(speed("parallel", 0) > 8 && speed("parallel", 1) > 8);
});

test("the closer boat takes a shared buoy and an exact tie changes with the round", () => {
  const buoy = buoys[0];
  assert(buoy);
  const near = race({ x: buoy.x - 1.7, z: buoy.z }, { x: buoy.x + 1.9, z: buoy.z });
  assert.deepEqual(game.step(near, [null, null]).scores, [1, 0]);
  for (const [round, scores] of [
    [1, [0, 1]],
    [4, [1, 0]],
  ] as const) {
    const tie = race({ x: buoy.x, z: buoy.z - 2 }, { x: buoy.x, z: buoy.z + 2 });
    assert.deepEqual(game.step({ ...tie, round }, [null, null]).scores, scores);
  }
});

test("three buoys win a solo race, and a new race starts after five seconds", t => {
  const [captain] = bots;
  assert(captain);
  let state = game.initial();
  const times: string[] = [];
  let taken = 0;
  while (state.winner === null) {
    state = game.step(state, [captain(state), null]);
    if (state.scores[0] !== taken) times.push((state.clock * 0.05).toFixed(1));
    taken = state.scores[0] ?? 0;
    assert(state.clock < 1000, "The bot did not finish");
  }
  t.diagnostic(`solo bot reached the buoys after ${times.join(", ")} s`);
  assert.deepEqual([state.scores, state.winner, state.resetIn], [[goal, 0], 0, resultTicks]);
  assert.equal(litBuoy(state), undefined);
  const clock = state.clock;
  state = hold(state, [full, full], resultTicks - 1);
  assert.deepEqual([state.round, state.clock, state.resetIn], [1, clock, 1]);
  assert(Math.abs(at(state, 0).speed) < 1, "A winner coasts");
  const next = game.step(state, [null, null]);
  assert.deepEqual([next.round, next.scores, next.winner, next.startIn], [2, [0, 0], null, startTicks]);
  // The boats changed sides.
  assert.equal(at(next, 0).z, at(game.initial(), 1).z);
});

test("the waves stay below the level that hides a buoy, and every buoy is in open water", () => {
  let top = 0;
  for (let x = -50; x <= 50; x++) for (let z = -28; z <= 28; z++) top = Math.max(top, Math.abs(swell(x, z)));
  assert(top < 0.3);
  for (const { x, z } of buoys) {
    assert(rocks.every(rock => Math.hypot(rock.x - x, rock.z - z) > rock.radius + 2 * hull + 2));
    const along = Math.max(0, Math.abs(x) - harbour.length);
    assert(Math.hypot(along, z) < harbour.radius - 2 * hull);
  }
});

test("two bots finish a race that replays from JSON, and fuzz finds no broken rule", {
  timeout: 120_000,
}, t => {
  const { result, trace, summary } = project.playtest();
  assert(result.ok && summary.repeatable, JSON.stringify(summary));
  t.diagnostic(JSON.stringify(summary.report));
  assert(project.replay(JSON.parse(JSON.stringify(trace))).ok);
  const fuzz = project.fuzz({ runs: 40 });
  assert(fuzz.ok, JSON.stringify({ ...fuzz, trace: undefined }));
});

/** How far one snapshot moves the predicted boat. The drawn boat hides this change, so do not measure it there. */
function correct(display: ReturnType<typeof createDisplay>, receive: () => void, now: number) {
  const before = display.predicted(now);
  receive();
  const after = display.predicted(now);
  return before && after ? Math.hypot(after.x - before.x, after.z - before.z) : 0;
}

/** Two bots race in virtual time. Measure each correction of the local boat and each step on the screen. */
function measure(oneWayMs: number, jitterMs: number) {
  const room = createMatch<State, Move, State>(game);
  const display = createDisplay();
  const arrivals = new Map<number, (() => void)[]>();
  let now = 0;
  function link(seed: number) {
    let last = 0;
    return (receive: () => void) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      // A late packet holds up the next one, as TCP does.
      last = Math.max(last, now + 1 + oneWayMs + Math.round(((2 * seed) / 2 ** 32 - 1) * jitterMs));
      arrivals.set(last, [...(arrivals.get(last) ?? []), receive]);
    };
  }
  const [up, down] = [link(1), link(2)];
  let sequence = 0;
  let ack = 0;
  const corrections: number[] = [];
  let jump = 0;
  let step = 0;
  let bumps = 0;
  let shown: { boat: Boat; round: number } | undefined;
  for (; now < 60_000; now++) {
    for (const receive of arrivals.get(now) ?? []) receive();
    arrivals.delete(now);
    if (now % game.tickMs === 0) {
      if (now) room.advance();
      const next = { ...room.snapshot(0, [true, true]), tick: room.tick, ack };
      bumps = Math.max(bumps, ...next.state.boats.map(boat => boat.bumps));
      const rival = bots[1]?.(next.state);
      if (rival) room.queue(1, rival);
      down(() => {
        const before = display.view(now);
        const moved = correct(display, () => display.receive(next, now), now);
        const after = display.view(now);
        if (before && after && before.round === after.round) {
          const [a, b] = [at(before, 0), at(after, 0)];
          jump = Math.max(jump, Math.hypot(a.x - b.x, a.z - b.z));
          corrections.push(moved);
        }
        const move = after && bots[0]?.(after);
        if (!move) return;
        const send = (command: Move) => {
          const sent = ++sequence;
          up(() => {
            ack = sent;
            room.queue(0, command);
          });
          return sent;
        };
        display.steer(move, send, now);
      });
    }
    // Draw 60 frames for each second.
    if (now % 50 !== 0 && now % 50 !== 17 && now % 50 !== 33) continue;
    const view = display.view(now);
    if (!view) continue;
    const boat = at(view, 0);
    if (shown?.round === view.round)
      step = Math.max(step, Math.hypot(boat.x - shown.boat.x, boat.z - shown.boat.z));
    shown = { boat, round: view.round };
  }
  corrections.sort((a, b) => a - b);
  const part = (p: number) => corrections[Math.ceil(p * corrections.length) - 1] ?? 0;
  return { p95: part(0.95), max: part(1), jump, step, count: corrections.length };
}

test("the local boat does not jump at 0, 100 and 200 ms delay", { timeout: 120_000 }, t => {
  for (const [delay, jitter, p95, max] of [
    [0, 0, 0.02, 0.1],
    [100, 0, 0.02, 0.8],
    [200, 0, 0.02, 1.2],
    [100, 35, 0.25, 1.2],
  ] as const) {
    const result = measure(delay, jitter);
    const text = (value: number) => value.toFixed(3);
    t.diagnostic(
      `${delay} ms each way, jitter ${jitter} ms: correction p95 ${text(result.p95)} m, max ${text(result.max)} m, shown jump ${text(result.jump)} m, largest frame step ${text(result.step)} m`,
    );
    assert(result.count > 1000);
    assert(result.p95 <= p95 && result.max <= max, JSON.stringify(result));
    // The correction fades, so a snapshot never moves the drawn boat. Full speed is 0.18 m for each frame.
    assert(result.jump < 1e-9, JSON.stringify(result));
    assert(result.step < 0.3, JSON.stringify(result));
  }
});

test("the display interpolates the rival, predicts only the own boat and leaves scores to the room", () => {
  const display = createDisplay();
  const buoy = buoys[0];
  assert(buoy);
  let state = race({ x: buoy.x - 4, z: buoy.z, speed: 10 }, { x: -30, z: 20, speed: 10 });
  const frame = { slot: 0, connected: [true, true], ack: 0 };
  display.receive({ ...frame, state, tick: 10 }, 0);
  display.steer(full, () => 1, 0);
  const ahead = display.view(120);
  assert(ahead && at(ahead, 0).x > at(state, 0).x + 0.5);
  assert.deepEqual(ahead.scores, [0, 0]);
  assert.equal(at(ahead, 1).x, at(state, 1).x);
  const before = state;
  state = game.step(state, [full, full]);
  display.receive({ ...frame, state, tick: 11, ack: 1 }, 50);
  const rival = at(display.view(75) as State, 1).x;
  assert(rival > at(before, 1).x && rival < at(state, 1).x);
  // A new race shows at once.
  const next = { ...game.initial(), round: 2 };
  display.receive({ ...frame, state: next, tick: 12, ack: 1 }, 100);
  assert.equal(at(display.view(100) as State, 0).x, at(next, 0).x);
  assert.equal(angle(at(display.view(100) as State, 0).heading), 0);
  display.reset();
  assert.equal(display.view(110), undefined);
});

test("a correction that changes direction counts in full", () => {
  const display = createDisplay();
  const frame = { slot: 0, connected: [true, true], ack: 0, tick: 10 };
  const move = (x: number) => correct(display, () => display.receive({ ...frame, state: race({ x }) }, 0), 0);
  move(0);
  // The error on the screen is 2 m after both, but the second correction moves the boat 4 m.
  assert.equal(move(2), 2);
  assert.equal(move(-2), 4);
  assert.equal(at(display.view(0) as State, 0).x, 0);
});

test("a refused command is not predicted, and a refused stop goes out again", () => {
  const display = createDisplay();
  const state = race();
  const frame = { slot: 0, connected: [true, true], state, ack: 0 };
  const stop: Move = { throttle: 0, steer: 0 };
  display.receive({ ...frame, tick: 10 }, 0);
  let open = true;
  let sequence = 0;
  const tried: number[] = [];
  const steer = (move: Move, now: number) => {
    tried.length = 0;
    display.steer(
      move,
      ({ throttle }) => {
        tried.push(throttle);
        return open && ++sequence;
      },
      now,
    );
    return tried;
  };
  // An idle boat sends nothing.
  assert.deepEqual(steer(stop, 0), []);
  // The room refuses Go, so the boat stays and there is nothing to stop.
  open = false;
  assert.deepEqual(steer(full, 0), [100]);
  assert.equal(at(display.view(140) as State, 0).x, at(state, 0).x);
  assert.deepEqual(steer(stop, 0), []);
  // The room accepts Go and then refuses the stop. Send the stop until the room accepts it, and only once.
  open = true;
  assert.deepEqual(steer(full, 0), [100]);
  const moved = at(display.view(140) as State, 0).x;
  assert(moved > at(state, 0).x);
  open = false;
  for (let i = 0; i < 3; i++) assert.deepEqual(steer(stop, 0), [0]);
  assert.equal(at(display.view(140) as State, 0).x, moved);
  open = true;
  assert.deepEqual(steer(stop, 0), [0]);
  assert.deepEqual(steer(stop, 0), []);
});

test("a new connection, place or roster shows the boat at once without the old path", () => {
  // The rival is within 6 m, because the display never fades a longer way.
  const state = race({ x: 0 }, { x: 3, z: 1 });
  const shifted = race({ x: 2 }, { x: 3, z: 1 });
  const frame = { slot: 0, connected: [true, true], ack: 0, epoch: 1 };
  const changes: [string, Partial<typeof frame>][] = [
    ["none", {}],
    ["epoch", { epoch: 2 }],
    ["slot", { slot: 1 }],
    ["roster", { connected: [true, false] }],
  ];
  for (const [name, change] of changes) {
    for (const tick of [11, 12]) {
      const display = createDisplay();
      display.receive({ ...frame, state, tick: 10 }, 0);
      // The room puts the boat 2 m ahead, so the display holds an error that fades.
      display.receive({ ...frame, state: shifted, tick: 11 }, 50);
      const held = at(display.view(50) as State, 0).x;
      assert(at(shifted, 0).x - held > 1, "The test needs an error");
      const next = { ...frame, ...change, state: shifted, tick };
      display.receive(next, 50);
      const { x } = at(display.view(50) as State, next.slot);
      const label = `${name} at tick ${tick}`;
      if (name === "none") assert(Math.abs(x - held) < 1e-9, label);
      else assert.equal(x, at(shifted, next.slot).x, label);
    }
  }
});

test("both hosts serve the browser modules and no other file", { timeout: 30_000 }, async t => {
  const shared = ["", "client.js", "scene.js", "town.js", "game.js", "prediction.js", "src/predict.js"];
  const rooms = createHarbourRooms();
  t.after(() => rooms.rooms.stop());
  for (const host of [createHarbourHost(), rooms]) {
    host.server.listen(0, "127.0.0.1");
    await once(host.server, "listening");
    t.after(() => {
      host.sockets.close();
      host.server.close();
    });
    const address = host.server.address();
    assert(address && typeof address === "object");
    const get = (file: string) => fetch(`http://127.0.0.1:${address.port}/${file}`, { signal: t.signal });
    for (const file of [...shared, "src/vehicles.js", "src/client/ui.js"]) {
      const response = await get(file);
      assert.equal(response.status, 200, file);
      assert.doesNotMatch(await response.text(), /from "node:/, file);
    }
    for (const file of ["serve.js", "bot.js", "match.js", "package.json"])
      assert.equal((await get(file)).status, 404, file);
  }
});
