import { simulate } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { createMatch } from "../../src/server/match.ts";
import { game, type Field, type Point } from "./game.ts";
import { motion } from "./motion.ts";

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

export type Mode = "off" | "smooth" | "predict";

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
};

function random(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(values: readonly number[], share: number) {
  if (!values.length) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
const round = (value: number) => Math.round(value * 100) / 100;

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
    const draw = random(seed * 977 + id);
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
  const tickMs = game.tickMs * profile.tickScale;
  const tapsEnd = durationMs - 3000;

  const clients = [0, 1].map(slot => {
    const up = link(slot * 2 + 1);
    const down = link(slot * 2 + 2);
    const display = createPredictor<Field, Point>({
      tickMs: game.tickMs,
      ...(mode === "predict" ? { predict: motion.predict } : {}),
      ...(mode === "off" ? {} : { blend: motion.blend }),
      distance: motion.distance,
    });
    const taps: { at: number; target: Point; shownAt?: number }[] = [];
    const shown: { position: number; view: Field }[] = [];
    const ages: number[] = [];
    const jumps: number[] = [];
    let sequence = 0;
    return { slot, up, down, display, taps, shown, ages, jumps, next: () => ++sequence };
  });

  // The room keeps the latest command per slot and handles commands in sequence order.
  for (const client of clients) {
    const draw = random(seed * 7919 + client.slot);
    let previous: Point = { x: -1, y: -1 };
    for (let time = 500 + client.slot * 137; time < tapsEnd; time += 300 + draw() * 600) {
      const tap: { at: number; target: Point; shownAt?: number } = { at: time, target: previous };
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
          match.queue(client.slot, target);
        });
      });
    }
  }

  const ownAt = (client: (typeof clients)[number]) => client.display.view(now)?.birds[client.slot];
  function tick() {
    match.advance((_, after, inputs) => {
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
        // A later tap replaces this one. The rules also ignore taps while a round ends.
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
    replayed: JSON.stringify(simulate(game, frames)) === JSON.stringify(final),
    players: clients.map(client => {
      // A later tap can replace an earlier one before it shows. Count only taps that showed.
      const shown = client.taps.flatMap(tap => (tap.shownAt === undefined ? [] : [tap.shownAt - tap.at]));
      const errors = client.shown.flatMap(({ position, view }) =>
        Math.ceil(position) < server.length ? [motion.distance(view, truth(position), client.slot)] : [],
      );
      // Three seconds after the last tap, the display should match the room at the shown tick.
      const last = client.shown[client.shown.length - 1];
      const stats = client.display.stats();
      return {
        slot: client.slot,
        taps: client.taps.length,
        shown: shown.length,
        responseMs: {
          p50: round(percentile(shown, 0.5)),
          p95: round(percentile(shown, 0.95)),
          max: round(Math.max(...shown)),
        },
        roomResponseMs: round(stats.responseMs ?? 0),
        errorTiles: {
          mean: round(errors.reduce((sum, value) => sum + value, 0) / errors.length),
          p95: round(percentile(errors, 0.95)),
          max: round(Math.max(...errors)),
        },
        jumpTiles: { p95: round(percentile(client.jumps, 0.95)), max: round(Math.max(...client.jumps)) },
        corrections: stats.corrections,
        shownAgeMs: round(client.ages.reduce((sum, value) => sum + value, 0) / client.ages.length),
        settledError: last
          ? round(motion.distance(last.view, truth(last.position), client.slot))
          : Number.NaN,
      };
    }),
  };
}

export function meetsTargets(report: ReturnType<typeof measure>) {
  return report.players.every(
    player =>
      player.responseMs.p95 <= targets.responseP95Ms &&
      player.errorTiles.mean <= targets.errorMeanTiles &&
      player.settledError <= targets.settledErrorTiles,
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
        sameServerState: runs.every(run => JSON.stringify(run.final) === JSON.stringify(runs[0]?.final)),
        runs: runs.map(run => ({ ...run, meetsTargets: meetsTargets(run) })),
      };
    }),
  };
}

if (import.meta.main) console.log(JSON.stringify(compare(), null, 2));
