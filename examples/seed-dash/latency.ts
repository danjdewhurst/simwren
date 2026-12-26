import { simulate } from "../../src/game.ts";
import { createRandom } from "../../src/random.ts";
import { createPredictor } from "../../src/predict.ts";
import { createMatch } from "../../src/server/match.ts";
import { game, type Field, type Point } from "./game.ts";
import { displayOptions, distance, motion, type Mode } from "./motion.ts";

/** One network path per direction. TCP keeps order, so a late message also holds back the next one. */
export interface Profile {
  /** Mean one-way delay. */
  oneWayMs: number;
  /** Each message gets a uniform extra delay from -jitterMs to +jitterMs. */
  jitterMs: number;
  /** Share of messages that TCP must send again. */
  loss: number;
  /** Extra delay of a message that TCP sends again. */
  retransmitMs: number;
  /** Server tick length as a multiple of game.tickMs. 1.02 is a server clock 2% slower than the client. */
  tickScale: number;
}

export const profiles = {
  lan: { oneWayMs: 5, jitterMs: 2, loss: 0, retransmitMs: 0, tickScale: 1 },
  mobile: { oneWayMs: 80, jitterMs: 40, loss: 0.01, retransmitMs: 200, tickScale: 1 },
  skewed: { oneWayMs: 80, jitterMs: 40, loss: 0.01, retransmitMs: 200, tickScale: 1.02 },
} satisfies Record<string, Profile>;

export type { Mode };

/**
 * Targets for the local bird, set before the comparison. A tile is 24 pixels and one tick of movement.
 * The room stays authoritative, so the server state must match in every mode.
 */
export const targets = {
  /** 95% of taps show on screen within three 60 Hz frames. */
  responseP95Ms: 50,
  /** Per frame, the shown bird stays within a quarter tile of the room's bird at the shown tick, on average. */
  errorMeanTiles: 0.25,
  /** After the last tap, the shown bird stops on the room's position. */
  settledErrorTiles: 0,
  /** In 95% of the frames where the shown bird moves, it moves at most half a tile. */
  stepP95Tiles: 0.5,
};

function percentile(values: readonly number[], share: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
interface Tap {
  at: number;
  target: Point;
  shownAt?: number;
  /** The room applied this tap while a finished round was on hold, so the rules ignored it. */
  ignored?: boolean;
}

const round = (value: number) => Math.round(value * 100) / 100;
// Each summary is 0 for an empty list, so a short run still gives a valid report.
const mean = (values: readonly number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
const summary = (values: readonly number[]) => ({
  mean: round(mean(values)),
  p95: round(percentile(values, 0.95)),
  max: round(values.length ? Math.max(...values) : 0),
});

/**
 * Play two scripted Seed Dash clients through a simulated network in virtual time.
 * The server, the network and the taps use the same seeds in every mode, so only the display changes.
 */
export function measure(profile: Profile, mode: Mode, { seed = 1, durationMs = 60_000 } = {}) {
  const events: { at: number; order: number; run: () => void }[] = [];
  let order = 0;
  let now = 0;
  const at = (time: number, run: () => void) => {
    const event = { at: time, order: order++, run };
    const index = events.findIndex(other => other.at > time);
    events.splice(index === -1 ? events.length : index, 0, event);
  };
  function link(id: number) {
    const draw = createRandom((seed * 977 + id) >>> 0).next;
    let last = 0;
    return (deliver: () => void) => {
      const jitter = (draw() * 2 - 1) * profile.jitterMs;
      const lost = draw() < profile.loss ? profile.retransmitMs : 0;
      last = Math.max(last, now + profile.oneWayMs + jitter + lost);
      at(last, deliver);
    };
  }

  const match = createMatch(game);
  const frames: (Point | null)[][] = [];
  const server: Field[] = [match.snapshot(0, [true, true]).state as Field];
  const handled = [0, 0];
  const queued: (Tap | undefined)[] = [];
  const tickMs = game.tickMs * profile.tickScale;
  const tapsEnd = durationMs - 3000;

  const clients = [0, 1].map(slot => {
    const up = link(slot * 2 + 1);
    const down = link(slot * 2 + 2);
    // The same display options as the browser client.
    const display = createPredictor<Field, Point>(displayOptions(mode).options);
    const taps: Tap[] = [];
    const shown: { position: number; view: Field }[] = [];
    const ages: number[] = [];
    const jumps: number[] = [];
    const steps: number[] = [];
    let sequence = 0;
    return { slot, up, down, display, taps, shown, ages, jumps, steps, next: () => ++sequence };
  });

  // The room keeps the latest command per slot and handles commands in sequence order.
  for (const client of clients) {
    const draw = createRandom((seed * 7919 + client.slot) >>> 0).next;
    let previous: Point = { x: -1, y: -1 };
    for (let time = 500 + client.slot * 137; time < tapsEnd; time += 300 + draw() * 600) {
      const tap: Tap = { at: time, target: previous };
      client.taps.push(tap);
      at(time, () => {
        // Half the taps chase the room's current seed, so scores change. The choice never depends on the display.
        const seed = (server[server.length - 1] as Field).seed;
        let target: Point = draw() < 0.5 ? seed : previous;
        while (target.x === previous.x && target.y === previous.y)
          target = { x: Math.floor(draw() * 13), y: Math.floor(draw() * 9) };
        previous = tap.target = target;
        const sequence = client.next();
        client.display.input(sequence, target, now);
        client.up(() => {
          if (sequence <= (handled[client.slot] ?? 0)) return;
          handled[client.slot] = sequence;
          queued[client.slot] = tap;
          match.queue(client.slot, target);
        });
      });
    }
  }

  const ownAt = (client: (typeof clients)[number]) => client.display.view(now)?.birds[client.slot];
  function tick() {
    match.advance((before, after, inputs) => {
      if (before.winner !== null)
        for (const [slot, tap] of queued.entries()) if (inputs[slot] && tap) tap.ignored = true;
      frames.push(inputs.slice());
      server.push(after);
    });
    for (const client of clients) {
      const frame = {
        ...match.snapshot(client.slot, [true, true]),
        tick: match.tick,
        ack: handled[client.slot] ?? 0,
      };
      client.down(() => {
        const before = ownAt(client);
        client.display.receive(frame as typeof frame & { state: Field }, now);
        const after = ownAt(client);
        if (before && after) client.jumps.push(Math.abs(before.x - after.x) + Math.abs(before.y - after.y));
      });
    }
    // The room runs a little past the last frame, so the record covers every tick a display showed.
    if (now + tickMs < durationMs + 2000) at(now + tickMs, tick);
  }
  at(tickMs, tick);

  // The room's view at a fractional tick, blended the same way as the display.
  function truth(position: number) {
    const whole = Math.min(Math.floor(position), server.length - 1);
    const from = server[whole] as Field;
    const to = server[whole + 1];
    return to && position > whole ? motion.blend(from, to, position - whole) : from;
  }
  function frame() {
    for (const client of clients) {
      const shown = client.display.view(now);
      if (!shown) continue;
      const { tick: latest, aheadTicks } = client.display.stats();
      const position = latest + aheadTicks;
      for (const [index, tap] of client.taps.entries()) {
        const bird = shown.birds[client.slot];
        // A later tap replaces this one.
        const replaced = (client.taps[index + 1]?.at ?? Infinity) <= now;
        if (
          tap.at <= now &&
          !replaced &&
          tap.shownAt === undefined &&
          bird?.target.x === tap.target.x &&
          bird.target.y === tap.target.y
        )
          tap.shownAt = now;
      }
      const serverTick = now / tickMs;
      client.ages.push((serverTick - position) * tickMs);
      // How far the shown bird moved since the previous frame. A whole tile in one frame looks like a jump.
      const previous = client.shown[client.shown.length - 1];
      const step = previous ? distance(previous.view, shown, client.slot) : 0;
      if (step > 0) client.steps.push(step);
      client.shown.push({ position, view: shown });
    }
    if (now + 1000 / 60 < durationMs) at(now + 1000 / 60, frame);
  }
  at(0, frame);

  while (events.length) {
    const event = events.shift();
    if (!event) break;
    now = event.at;
    event.run();
  }

  const final = server[server.length - 1] as Field;
  return {
    mode,
    final: {
      tick: match.tick,
      scores: final.birds.map(bird => bird.score),
      // Rounds each player won. A win freezes the field, then starts a new round at 0 points.
      wins: final.birds.map(
        (_, slot) =>
          server.filter((state, tick) => state.winner === slot && server[tick - 1]?.winner === null).length,
      ),
      birds: final.birds,
    },
    // A check of the harness, not of the display: the recorded frames replay to the same final state.
    sanity: { replayed: JSON.stringify(simulate(game, frames)) === JSON.stringify(final) },
    players: clients.map(client => {
      // A later tap can replace an earlier one before it shows. The response times cover only taps that showed.
      const responses = (taps: readonly Tap[]) =>
        taps.flatMap(tap => (tap.shownAt === undefined ? [] : [tap.shownAt - tap.at]));
      const shown = responses(client.taps);
      const counted = client.taps.filter(tap => !tap.ignored);
      // Compare each frame with the room at the tick on display. Off and smooth show only room states,
      // so their error is 0 by construction. They pay with shownAgeMs instead.
      const errors = (slot: number) =>
        client.shown.flatMap(({ position, view }) =>
          Math.ceil(position) < server.length ? [distance(view, truth(position), slot)] : [],
        );
      // Three seconds after the last tap, the display should match the room at the shown tick.
      const last = client.shown[client.shown.length - 1];
      const stats = client.display.stats();
      const moved = client.jumps.filter(jump => jump > 0.01);
      return {
        slot: client.slot,
        taps: client.taps.length,
        shown: shown.length,
        /** Taps that the rules did not ignore. The response target covers all of them, shown or not. */
        counted: counted.length,
        /** Counted taps that showed within the target time. */
        onTime: responses(counted).filter(time => time <= targets.responseP95Ms).length,
        /** From a tap to the first frame whose bird has the tap as its destination. */
        responseMs: {
          p50: round(percentile(shown, 0.5)),
          p95: round(percentile(shown, 0.95)),
          max: round(shown.length ? Math.max(...shown) : 0),
        },
        /** From a tap to the snapshot that handled it: the room's command delay. */
        roomResponseMs: round(stats.responseMs ?? 0),
        /** How far behind the room's current tick the display runs. Negative values run ahead. */
        shownAgeMs: round(mean(client.ages)),
        errorTiles: summary(errors(client.slot)),
        opponentErrorTiles: summary(errors(1 - client.slot)),
        /** The shown bird's movement from one frame to the next, over frames where it moves. */
        stepTiles: summary(client.steps),
        /** The shown bird's movement when a snapshot arrives, over snapshots that move it. */
        snapshotJumpTiles: { count: moved.length, ...summary(moved) },
        settledError: last ? round(distance(last.view, truth(last.position), client.slot)) : Number.NaN,
      };
    }),
  };
}

export function meetsTargets(report: ReturnType<typeof measure>) {
  return report.players.every(
    player =>
      // A run without responses shows nothing about the display, so it does not meet the target.
      player.onTime > 0 &&
      player.onTime >= player.counted * 0.95 &&
      player.errorTiles.mean <= targets.errorMeanTiles &&
      player.settledError <= targets.settledErrorTiles &&
      player.stepTiles.p95 <= targets.stepP95Tiles,
  );
}

/** Compare the baseline with each display mode under every profile. */
export function compare({ seed = 1, durationMs = 60_000 } = {}) {
  return {
    targets,
    profiles: Object.entries(profiles).map(([name, profile]) => {
      const runs = (["off", "smooth", "predict"] as const).map(mode =>
        measure(profile, mode, { seed, durationMs }),
      );
      return {
        name,
        profile,
        // A check of the harness: the display mode never changes what the room decides.
        sanity: {
          sameServerState: runs.every(run => JSON.stringify(run.final) === JSON.stringify(runs[0]?.final)),
        },
        runs: runs.map(run => ({ ...run, meetsTargets: meetsTargets(run) })),
      };
    }),
  };
}

if (import.meta.main) console.log(JSON.stringify(compare(), null, 2));
