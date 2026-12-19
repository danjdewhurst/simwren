import assert from "node:assert/strict";
import { arch, cpus, platform } from "node:os";
import { type PerformanceEntry, PerformanceObserver } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import type { PrivateGame } from "../../src/game.ts";
import { createMatch } from "../../src/server/match.ts";
import { replayTrace } from "../../src/testing/replay.ts";
import { createTraceRecorder } from "../../src/testing/trace.ts";

const seed = 293;
type Actor = { x: number; y: number; hp: number };
type State = { players: Actor[]; crowd: Actor[] };
const blocked = (x: number, y: number) => x % 16 === 8 && y % 8 !== 0;
function move(actor: Actor, dx: number, dy: number) {
  const x = actor.x + dx;
  const y = actor.y + dy;
  if (!blocked(x, actor.y)) return { ...actor, x };
  return { ...actor, y: blocked(actor.x, y) ? actor.y : y };
}
export function scenario(slots: number, count: number): PrivateGame<State, number, Actor[]> {
  return {
    slots,
    tickMs: 1000 / 30,
    initial() {
      let n = seed;
      const random = () => {
        n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
        return n >>> 26;
      };
      return {
        players: Array.from({ length: slots }, (_, slot) => ({
          x: 16 + slot * 10,
          y: 24 + slot * 4,
          hp: 100,
        })),
        crowd: Array.from({ length: count }, () => {
          const x = random(),
            y = random();
          return { x: blocked(x, y) ? x + 1 : x, y, hp: 8 };
        }),
      };
    },
    accepts: (v): v is number => v === 1 || v === -1,
    step(state, inputs) {
      const players = state.players.map((p, i) => ({ ...p, y: p.y + (inputs[i] ?? 0) }));
      const crowd = state.crowd.map((actor, i) => {
        if (!actor.hp) return { x: i % 2 ? 0 : 63, y: i % 64, hp: 8 };
        const target = players[i % slots];
        if (!target) throw new RangeError("Missing target");
        const dx = target.x - actor.x,
          dy = target.y - actor.y;
        if (Math.abs(dx) + Math.abs(dy) <= 1) {
          target.hp = Math.max(0, target.hp - 1);
          return { ...actor, hp: actor.hp - 1 };
        }
        if (!dx) return { ...actor, y: actor.y + Math.sign(dy) };
        return move(actor, Math.sign(dx), Math.sign(dy) || 1);
      });
      return { players, crowd };
    },
    view({ players, crowd }, slot) {
      const p = players[slot];
      if (!p) throw new RangeError("Missing player");
      return crowd.filter(a => a.hp > 0 && (a.x - p.x) ** 2 + (a.y - p.y) ** 2 <= 144);
    },
  };
}

function percentiles(samples: number[]) {
  samples.sort((a, b) => a - b);
  const at = (p: number) => samples[Math.ceil(p * samples.length) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

export function collectionTimes(
  events: readonly Pick<PerformanceEntry, "startTime" | "duration">[],
  begin: number,
  finish: number,
) {
  return events
    .map(e => Math.min(finish, e.startTime + e.duration) - Math.max(begin, e.startTime))
    .filter(n => n > 0);
}

export async function measure(slots: number, count: number, ticks: number, capture: boolean) {
  const game = scenario(slots, count);
  const recorder = capture ? createTraceRecorder<State, number>("crowd", "1", game.initial()) : undefined;
  const match = createMatch(game, recorder ? () => ({ ...recorder, finish() {} }) : undefined);
  const connected = Array<boolean>(slots).fill(true);
  const bytes = connected.map(() => 0);
  const step: number[] = [],
    publish: number[] = [],
    total: number[] = [];
  await setImmediate();
  const events: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => {
    for (const e of list.getEntries()) events.push(e);
  });
  observer.observe({ entryTypes: ["gc"] });
  const live: number[] = [];
  const begin = performance.now();
  const heap = process.memoryUsage().heapUsed;
  for (let t = 0; t < ticks; t++) {
    const start = performance.now();
    for (let i = 0; i < slots; i++) match.queue(i, t % 16 < 8 ? 1 : -1);
    match.advance();
    const mid = performance.now();
    for (let i = 0; i < slots; i++) {
      const frame = JSON.stringify({ ...match.snapshot(i, connected), tick: match.tick, ack: match.tick });
      bytes[i] = (bytes[i] ?? 0) + Buffer.byteLength(frame);
    }
    const end = performance.now();
    step.push(mid - start);
    publish.push(end - mid);
    total.push(end - start);
    live.push(match.state.crowd.reduce((n, a) => n + Number(a.hp > 0), 0));
  }
  const finish = performance.now();
  const heapDeltaBytes = process.memoryUsage().heapUsed - heap;
  await setImmediate();
  await setImmediate();
  for (const e of observer.takeRecords()) events.push(e);
  observer.disconnect();
  const gc = collectionTimes(events, begin, finish);
  if (recorder) {
    const trace = recorder.snapshot();
    assert.equal(trace.steps.length, ticks);
    assert.equal(replayTrace(game, trace, "1").ok, true);
  }
  return {
    state: match.state,
    metrics: {
      slots,
      count,
      ticks,
      capture,
      stepMs: percentiles(step),
      publishMs: percentiles(publish),
      totalMs: percentiles(total),
      missed: total.filter(t => t > game.tickMs).length,
      heapDeltaBytes,
      live,
      gcCount: gc.length,
      gcMs: gc.reduce((a, b) => a + b, 0),
      bytes,
    },
  };
}
if (import.meta.filename === process.argv[1]) {
  console.log(
    JSON.stringify({
      cpu: cpus()[0]?.model,
      arch: arch(),
      platform: platform(),
      node: process.version,
      seed,
      hz: 30,
    }),
  );
  for (const slots of [1, 4])
    for (const count of [128, 1024, 4096]) {
      await measure(slots, count, 10, true);
      const normal = await measure(slots, count, 90, false);
      const recorded = await measure(slots, count, 90, true);
      assert.deepEqual(normal.state, recorded.state);
      for (const run of [normal, recorded]) console.log(JSON.stringify(run.metrics));
    }
}
