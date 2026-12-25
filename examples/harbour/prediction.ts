import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { type Boat, game, type Move, sail, type State } from "./game.ts";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A view between two ticks. A new race starts elsewhere, so never slide a boat across the harbour. */
export function blend(from: State, to: State, t: number): State {
  if (from.round !== to.round) return t < 1 ? from : to;
  return {
    ...from,
    boats: from.boats.map((a, i) => {
      const b = to.boats[i] ?? a;
      return {
        ...a,
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        z: lerp(a.z, b.z, t),
        heading: lerp(a.heading, b.heading, t),
        speed: lerp(a.speed, b.speed, t),
      };
    }),
  };
}

/** A correction fades with this time constant, in milliseconds. */
const fade = 200;
/** Show a larger correction at once, in metres. */
const far = 6;

/** Another seat, connection, roster or race starts a new path. The predictor resets on the first three too. */
const identity = (snapshot: Snapshot<State> & { epoch?: unknown }) =>
  JSON.stringify([snapshot.slot, snapshot.epoch, snapshot.connected, snapshot.state.round]);

/** Predict the boat of this page and draw the rival between two snapshots. */
export function createDisplay() {
  const local = createPredictor<State, Move>({
    tickMs: game.tickMs,
    maxAheadMs: 500,
    // Commands leave when a snapshot arrives. Half a tick spreads their movement over the whole interval.
    predictionDelayMs: game.tickMs / 2,
    predict: (state, slot, input) => ({
      ...state,
      ...sail(
        state,
        state.boats.map((_, i) => (i === slot ? input : null)),
      ),
    }),
    blend,
  });
  const remote = createPredictor<State, Move>({ tickMs: game.tickMs, blend });
  /** The distance from the predicted boat to the drawn one, at the time `at`. */
  let error = { x: 0, z: 0, heading: 0, at: 0 };
  /** The room still holds a command, so it needs a neutral one to stop. */
  let moving = false;
  const predicted = (now: number) => local.view(now)?.boats[local.latest?.slot ?? -1];
  function reset() {
    local.reset();
    remote.reset();
    error = { x: 0, z: 0, heading: 0, at: 0 };
  }
  function own(now: number): Boat | undefined {
    const boat = predicted(now);
    if (!boat) return undefined;
    const left = Math.exp(Math.min(0, error.at - now) / fade);
    return {
      ...boat,
      x: boat.x + error.x * left,
      z: boat.z + error.z * left,
      heading: boat.heading + error.heading * left,
    };
  }
  return {
    reset,
    receive(snapshot: Snapshot<State>, now: number) {
      const { latest } = local;
      // An earlier tick is a new match.
      const older = (snapshot.tick ?? -1) < (latest?.tick ?? 0);
      if (latest && (older || identity(latest) !== identity(snapshot))) reset();
      const before = own(now);
      local.receive(snapshot, now);
      remote.receive(snapshot, now);
      error = { x: 0, z: 0, heading: 0, at: now };
      const after = own(now);
      if (!before || !after) return;
      if (Math.hypot(before.x - after.x, before.z - after.z) > far) return;
      error = {
        x: before.x - after.x,
        z: before.z - after.z,
        heading: before.heading - after.heading,
        at: now,
      };
    },
    /** Send a command if the room needs it, and predict it only if `send` accepts it. */
    steer(move: Move, send: (move: Move) => number | false, now: number) {
      const active = !!move.throttle || !!move.steer;
      // Send the first idle command too, because the rules hold the last one for a short time.
      if (!active && !moving) return;
      const sent = send(move);
      // A paused room refuses commands. Then try the idle command again at the next snapshot.
      if (sent === false) return;
      moving = active;
      local.input(sent, move, now);
    },
    view(now: number): State | undefined {
      const state = local.latest?.state;
      const boat = own(now);
      if (!state || !boat) return undefined;
      const others = remote.view(now)?.boats ?? state.boats;
      return { ...state, boats: others.map((other, i) => (i === local.latest?.slot ? boat : other)) };
    },
    /** The own boat without the fade, for a measurement. */
    predicted,
  };
}
