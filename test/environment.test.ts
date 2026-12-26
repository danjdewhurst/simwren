import assert from "node:assert/strict";
import { once, on } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { environmentAt } from "../src/environment.ts";
import type { Snapshot } from "../src/game.ts";
import { parseLevel } from "../src/level3d.ts";
import { parseProject, projectLevel } from "../src/project3d.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { projectGame, type State, type Command } from "../examples/studio/game.ts";
import { sample } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";

const calendar = { ticksPerDay: 8, daysPerSeason: 1, weatherTicks: 3, seed: 42, westWind: 3, eastWind: -6 };
const level = { ...sample, environment: calendar };

test("calendar validates project data and emits tick-local events", () => {
  const at = (tick: number) => environmentAt(calendar, tick);
  assert.deepEqual(at(0).events, []);
  assert.deepEqual(
    [0, 2, 4, 6].map(t => at(t).phase),
    ["dawn", "day", "dusk", "night"],
  );
  assert.deepEqual(at(8).events, ["day", "season", "phase"]);
  assert.deepEqual(
    [0, 8, 16, 24, 32].map(t => at(t).season),
    ["spring", "summer", "autumn", "winter", "spring"],
  );
  const forecasts = Array.from({ length: 32 }, (_, i) => at(i));
  assert(forecasts.some(s => s.events.includes("weather")));
  assert(forecasts.some(s => s.events.includes("wind")));
  assert(forecasts.every(s => s.wind.west > 0 && s.wind.east < 0));
  assert.deepEqual(at(2).wind, at(0).wind);
  assert.notDeepEqual(at(0), environmentAt({ ...calendar, seed: 0 }, 0));
  assert.deepEqual(projectLevel(parseProject(JSON.parse(JSON.stringify(level)))).environment, calendar);
  for (const tick of [-1, 0.5, Infinity, 2 ** 53]) assert.throws(() => at(tick), RangeError);
  for (const invalid of [
    { ticksPerDay: 3 },
    { daysPerSeason: 0 },
    { weatherTicks: 1.2 },
    { seed: 2 ** 32 },
    { westWind: 11 },
    { eastWind: -11 },
  ]) {
    assert.throws(() => parseLevel({ ...level, environment: { ...calendar, ...invalid } }), /environment/);
  }
  assert.throws(() => parseProject({ ...parseProject(sample), environment: calendar }), /inside levels/);
});

test("restore at dusk, advance without effects and reset without changing ordinary games", () => {
  const plain = projectGame(parseProject(sample));
  assert(!("environment" in plain.initial()));
  const project = parseProject(level);
  const game = projectGame(project);
  const reduced = projectGame(
    parseProject({
      ...level,
      appearance: { sun: "west", shadows: "off", fog: "clear", particles: "snow", reduced: true },
    }),
  );
  const frame = [null, null];
  let state = game.initial();
  let restored = reduced.initial();
  for (let tick = 1; tick <= 40; tick++) {
    const copy = structuredClone(state);
    state = game.step(state, frame);
    if (tick === 6) restored = JSON.parse(JSON.stringify(copy));
    restored = reduced.step(restored, frame);
    assert.deepEqual(restored, state);
    assert.deepEqual(state.environment, environmentAt(calendar, tick));
  }
  assert.deepEqual(game.step(state, ["retry", null]), game.initial());
  assert.deepEqual(game.step(state, ["restart", null]), game.initial());
  assert(!game.accepts({ x: 0, z: 0, environment: { tick: 100 } }));
});

test("two clients, a replacement and headless replay agree through season changes", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { server, sockets } = createStudioHost(level);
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
  const port = address.port;
  const signal = AbortSignal.timeout(8000);
  let last = 0;
  function connect() {
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/play");
    const messages = on(socket, "message", { signal });
    return {
      socket,
      async read(min = 0): Promise<Snapshot<State>> {
        for (;;) {
          // The host steps only here, so a read that waits for a later tick can never miss one.
          if (last < min) {
            t.mock.timers.tick(50);
            last++;
          }
          const { value } = await messages.next();
          assert(value);
          const s: Snapshot<State> = JSON.parse(value[0].toString());
          if ((s.tick ?? -1) >= min) return s;
        }
      },
    };
  }
  const first = connect();
  const initial = await first.read();
  const trace = createTraceRecorder<State, Command>("studio", "calendar-1", initial.state);
  // Join after at least one tick so the first peer snapshot is also a replay frame.
  const firstFrame = await first.read(1);
  const second = connect();
  const joined = await second.read();
  assert.equal(joined.slot, 1);
  const boundary = (Math.floor((joined.tick ?? 0) / 8) + 1) * 8;
  async function compare(peer: ReturnType<typeof connect>, start: number, end: number) {
    for (let i = start; i <= end; i++) {
      const a = i === 1 ? firstFrame : await first.read(i);
      assert.equal(a.tick, i);
      assert.deepEqual(a.state.environment, environmentAt(calendar, i));
      trace.record([null, null], a.state);
      if (i < (joined.tick ?? 0)) continue;
      const other = i === joined.tick ? joined : await peer.read(i);
      assert.equal(other.tick, i);
      assert.deepEqual(other.state, a.state);
    }
  }
  await compare(second, 1, boundary);
  second.socket.close();
  await once(second.socket, "close", { signal });
  const late = connect();
  const arrival = await late.read();
  assert.equal(arrival.slot, 1);
  const tick = arrival.tick ?? 0;
  assert(tick >= boundary);
  assert.deepEqual(arrival.state.environment, environmentAt(calendar, tick));
  for (let i = boundary + 1; i <= tick; i++) {
    const s = await first.read(i);
    trace.record([null, null], s.state);
    if (i === tick) assert.deepEqual(s.state, arrival.state);
  }
  await compare(late, tick + 1, tick + 8);
  assert(
    replayTrace(projectGame(parseProject(level)), JSON.parse(JSON.stringify(trace.snapshot())), "calendar-1")
      .ok,
  );
});

test("wind and tick zero round trip through JSON and traces", () => {
  const config = { ...calendar, westWind: -0, eastWind: -0, seed: -0 };
  const sky = environmentAt(config, -0);
  assert.deepEqual(sky, JSON.parse(JSON.stringify(sky)));
  const game = projectGame(parseProject({ ...level, environment: config }));
  const state = game.initial();
  const trace = createTraceRecorder<State, Command>("studio", "zero", state);
  trace.record([null, null], game.step(state, [null, null]));
  assert(replayTrace(game, JSON.parse(JSON.stringify(trace.snapshot())), "zero").ok);
});

test("neighbouring seeds give unrelated forecasts", () => {
  const wind = (seed: number, interval: number) =>
    JSON.stringify(environmentAt({ ...calendar, seed }, interval * calendar.weatherTicks).wind);
  let swapped = 0;
  for (let seed = 0; seed < 200; seed += 2)
    for (let interval = 0; interval < 10; interval++)
      swapped += Number(wind(seed + 1, interval) === wind(seed, interval ^ 1));
  // Nine kinds of wind are possible, so about 111 of the 1000 pairs agree by chance.
  assert(swapped > 50 && swapped < 200, String(swapped));
});

test("forecast seeds control weather and frozen outcomes emit no further events", () => {
  const forecast = (seed: number) =>
    Array.from({ length: 6 }, (_, i) => environmentAt({ ...calendar, seed }, i * 3).weather);
  assert.deepEqual(forecast(42), ["mist", "clear", "snow", "clear", "mist", "mist"]);
  assert.deepEqual(forecast(0), ["snow", "mist", "snow", "mist", "mist", "clear"]);
  assert(environmentAt(calendar, 3).events.includes("weather"));
  assert(!environmentAt(calendar, 15).events.includes("weather"));
  const game = projectGame(parseProject(level));
  for (const won of [false, true]) {
    const state = game.initial();
    state.won = won;
    if (!won) state.custom = { variables: {}, channels: {}, lost: true };
    state.environment = environmentAt(calendar, 8);
    const next = game.step(state, [null, null]);
    assert.deepEqual(next.environment, { ...state.environment, events: [] });
  }
});
