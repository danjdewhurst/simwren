import { existsSync, realpathSync } from "node:fs";
import { createMatch } from "../../src/server/match.ts";
import { game, type Move, type Player, type State } from "./game.ts";
import { createDisplay } from "./prediction.ts";

const profiles = [
  { name: "lan", oneWayMs: 5, jitterMs: 0 },
  { name: "wan", oneWayMs: 85, jitterMs: 0 },
  { name: "jitter", oneWayMs: 85, jitterMs: 35 },
];
const starts = 20;
const interval = 1301; // Vary the press phase relative to server ticks and display frames.
const firstPress = 1000;
const end = firstPress + starts * interval;

function summary(samples: number[]) {
  samples.sort((a, b) => a - b);
  const percentile = (p: number) => Number((samples[Math.ceil(p * samples.length) - 1] ?? 0).toFixed(4));
  return { count: samples.length, p95: percentile(0.95), max: percentile(1) };
}

function measure({ oneWayMs, jitterMs }: (typeof profiles)[number]) {
  const room = createMatch<State, Move, State>(game);
  const display = createDisplay();
  const arrivals = new Map<number, (() => void)[]>();
  let now = 0;
  // Each direction has its own repeatable delay sequence. Late packets hold up later packets.
  function link(seed: number) {
    let last = 0;
    return (receive: () => void) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const jitter = Math.round(((2 * seed) / 2 ** 32 - 1) * jitterMs);
      last = Math.max(last, now + oneWayMs + jitter);
      const queue = arrivals.get(last) ?? [];
      queue.push(receive);
      arrivals.set(last, queue);
    };
  }
  const up = link(1);
  const down = link(2);
  let sequence = 0;
  let ack = 0;
  const samples = () => ({ response: [] as number[], jumps: [] as number[], moved: false });
  const snapshot = samples();
  const prediction = samples();
  // All movement is along X on flat ground.
  const local = (state: State) => (state.players[0] as Player).x;
  let latest = local(game.initial());
  const predicted = () => {
    const state = display.view(now);
    if (!state) throw new Error(`Missing Wildwood display at ${now} ms`);
    return local(state);
  };
  let press = -interval;
  let origin = latest;
  let direction = 1;
  let frame = 0;
  for (; now < end; now++) {
    if (now >= firstPress && (now - firstPress) % interval === 0) {
      press = now;
      snapshot.moved = prediction.moved = false;
      origin = latest;
      direction = -direction;
    }
    for (const receive of arrivals.get(now) ?? []) receive();
    arrivals.delete(now);
    if (now % game.tickMs === 0) {
      if (now) room.advance();
      const next = { ...room.snapshot(0, [true, false]), tick: room.tick, ack };
      down(() => {
        // Compare at exactly the same instant, before the next command can affect the display.
        const before = next.tick ? predicted() : latest;
        display.receive(next, now);
        const jump = Math.abs(local(next.state) - latest);
        const correction = Math.abs(predicted() - before);
        if (jump > 1e-9) snapshot.jumps.push(jump);
        if (correction > 1e-9) prediction.jumps.push(correction);
        latest = local(next.state);
        if (now - press >= 320) return;
        const move = { x: direction * 100, z: 0, jump: 0, sprint: false };
        const sent = ++sequence;
        display.input(sent, move, now);
        up(() => {
          ack = sent;
          room.queue(0, move);
        });
      });
    }
    if (now === Math.round((frame * 1000) / 60)) {
      frame++;
      if (now < firstPress) continue;
      const record = (mode: typeof snapshot, x: number) => {
        if (!mode.moved && (x - origin) * direction > 1e-9) {
          mode.response.push(now - press);
          mode.moved = true;
        }
      };
      record(snapshot, latest);
      record(prediction, predicted());
    }
  }
  const final = local(room.snapshot(0, [true, false]).state);
  const report = (samples: typeof snapshot, x: number) => ({
    responseMs: summary(samples.response),
    snapshotJumpMetres: summary(samples.jumps),
    settledErrorMetres: Math.abs(x - final),
  });
  return { snapshot: report(snapshot, latest), prediction: report(prediction, predicted()) };
}

export function compare() {
  return { starts, profiles: profiles.map(profile => ({ ...profile, ...measure(profile) })) };
}

// Early Node 24 releases lack import.meta.main.
const main = process.argv[1];
if (import.meta.main ?? (main && existsSync(main) && import.meta.filename === realpathSync(main))) {
  console.log(JSON.stringify(compare(), null, 2));
}
