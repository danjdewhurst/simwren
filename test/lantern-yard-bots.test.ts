import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { courier } from "../examples/lantern-yard/bot.ts";
import { game, type Move, type State } from "../examples/lantern-yard/game.ts";
import { project, rulesRevision } from "../examples/lantern-yard/match.ts";
import { goalOf, roundTicks, tickMs } from "../examples/lantern-yard/timing.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import type { Result } from "./lantern-yard-duel.ts";
import { body, change, duel, idle, run, type Spot } from "./lantern-yard-fixture.ts";

// The physics of these duels takes most of the time, so they run on other threads beside the tests of this file.
const duels = Promise.all(
  [0, 4, 8, 12].map(async first => {
    const workerData = [0, 1, 2, 3].map(offset => first + offset);
    const worker = new Worker(new URL("./lantern-yard-duel.ts", import.meta.url), { workerData });
    const [results] = (await once(worker, "message")) as [Result[]];
    return results;
  }),
);

test("after a wild round each courier still crosses the yard and throws", {
  timeout: 240_000,
}, t => {
  const corners: Spot[] = [
    [-8, -5],
    [8, 5],
    [-8, 5],
    [8, -5],
  ];
  let longest = 0;
  for (let seed = 1; seed <= 16; seed++) {
    let random = seed;
    const roll = (sides: number) => {
      random = (Math.imul(random, 48271) >>> 0) % 2147483647;
      return Math.floor((random / 2147483647) * sides);
    };
    let state = duel;
    let ways = [idle, idle];
    for (let tick = 1; tick < 400; tick++) {
      if (tick % 15 === 1) ways = ways.map(() => ({ ...idle, x: roll(3) - 1, z: roll(3) - 1 }));
      const press = () => (roll(4) ? 0 : tick);
      state = game.step(
        change(state, { scores: [0, 0] }),
        ways.map(way => ({ ...way, jump: press(), throw: press() })),
      );
    }
    for (const slot of [0, 1]) {
      const [x, z] = corners[(seed + slot) % 4] as Spot;
      let closest = Infinity;
      let still = 0;
      let ticks = 0;
      for (; ; ticks++) {
        const player = body(state.view.players[slot]);
        const [dx, dz] = [x - player.x, z - player.z];
        const gap = Math.hypot(dx, dz);
        if (gap < 1.6) break;
        assert(ticks < 500, `Seed ${seed}: courier ${slot} is stuck at ${player.x}, ${player.z}`);
        still = gap < closest - 0.1 ? 0 : still + 1;
        closest = Math.min(closest, gap);
        const way = [Math.abs(dx) > 0.3 ? Math.sign(dx) : 0, Math.abs(dz) > 0.3 ? Math.sign(dz) : 0];
        // Jump at an obstacle first. Then walk around it.
        const around = still % 50 > 25 ? [-(way[1] || 1), way[0] || 1] : way;
        const move = {
          x: (around[0] ?? 0) + 0,
          z: (around[1] ?? 0) + 0,
          jump: still > 4 ? state.view.tick : 0,
          throw: 0,
        };
        state = game.step(change(state, { clock: 100 }), slot ? [null, move] : [move, null]);
      }
      longest = Math.max(longest, ticks);
      // Whatever holds the oldest ball, the next throw takes it back.
      // A courier that starts in its corner first waits for the end of its last throw.
      state = run(state, [null, null], 10);
      const press = { ...idle, throw: state.view.tick };
      const thrown = game.step(state, slot ? [null, press] : [press, null]);
      const ready = thrown.pilots[slot]?.ready;
      assert(
        thrown.shots.at(-1)?.by === slot && ready === thrown.view.tick + 10,
        `Seed ${seed}: courier ${slot} cannot throw`,
      );
    }
  }
  t.diagnostic(`the slowest walk across the yard took ${(longest * tickMs) / 1000} s`);
});

test("a full duel replays from JSON, a solo bot finishes, and fuzz finds no broken rule", {
  timeout: 240_000,
}, t => {
  const bots = [courier(0, 4), courier(1, 4)];
  let state = game.initial();
  const recorder = createTraceRecorder<State, Move>("lantern-yard", rulesRevision, state);
  for (let tick = 0; !state.view.restIn; tick++) {
    const frame = bots.map((bot, slot) => bot(game.view(state, slot), tick));
    state = game.step(state, frame);
    recorder.record(frame, state);
  }
  assert.notEqual(state.view.winner, null);
  assert(replayTrace(game, JSON.parse(JSON.stringify(recorder.snapshot())), rulesRevision).ok);

  const times = [0, 1, 2, 3].map(seed => {
    const bot = courier(0, seed);
    let next = game.initial();
    for (let tick = 0; !next.view.restIn; tick++)
      next = game.step(next, [bot(game.view(next, 0), tick), null]);
    assert.deepEqual([next.view.winner, next.view.scores], [0, [goalOf(next.view), 0]]);
    return ((roundTicks - next.view.clock) * tickMs) / 1000;
  });
  t.diagnostic(`solo bot hit ten lanterns after ${times.join(", ")} s`);

  const { result, summary } = project.playtest();
  assert(result.ok && summary.repeatable, JSON.stringify(summary));
  const fuzz = project.fuzz({ runs: 12 });
  assert(fuzz.ok, JSON.stringify({ ...fuzz, trace: undefined }));
});

test("bots finish every duel with a hit every few seconds, and no seat or side wins too often", {
  timeout: 240_000,
}, async t => {
  const results = (await duels).flat();
  assert.equal(results.length, 32);
  const times = results.map(({ seconds }) => seconds).sort((a, b) => a - b);
  const hits = results.reduce((sum, result) => sum + result.hits, 0);
  const pace = times.reduce((a, b) => a + b) / hits;
  const seat = results.filter(({ winner }) => winner === 0).length;
  const side = results.filter(result => result.side === 0).length;
  t.diagnostic(`${results.length} duels: median ${times[16]} s, longest ${times.at(-1)} s`);
  t.diagnostic(`a hit every ${pace.toFixed(1)} s, Coral won ${seat}, the right side won ${side}`);
  assert(pace > 1.5 && pace < 8, `A hit every ${pace} s`);
  // An even game leaves this range in about 1 of 1000 sets of 32 duels.
  for (const wins of [seat, side]) assert(wins >= 7 && wins <= 25, `${wins} of 32`);
});
