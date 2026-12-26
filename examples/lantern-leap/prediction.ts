import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { game, move, type Player, type State } from "./game.ts";
import type { Move } from "./motion.ts";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A view between two ticks. A fall or a new level moves a runner at once, so never slide there. */
export function blend(from: State, to: State, t: number): State {
  // The end point also has the sparks, the lanterns and the result of `to`.
  if (t >= 1) return to;
  const jumps =
    from.level !== to.level ||
    from.clock > to.clock ||
    from.players.some(({ falls }, i) => falls !== to.players[i]?.falls);
  if (jumps) return from;
  return {
    ...from,
    clock: lerp(from.clock, to.clock, t),
    players: from.players.map((a, i) => {
      const b = to.players[i] ?? a;
      return { ...a, x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
    }),
  };
}

/** A correction fades with this time constant, in milliseconds. */
const fade = 80;

/**
 * Predict the runner of this page and the clock of the thornbacks, and draw the partner between two snapshots.
 * So a thornback on the screen stands where the room checks it against this runner.
 */
export function createDisplay() {
  const local = createPredictor<State, Move>({
    tickMs: game.tickMs,
    maxAheadMs: 500,
    predict: (state, slot, input) => ({
      ...state,
      clock: state.clock + Number(!state.over),
      players: state.players.map((player, i) => (i === slot ? move(state, slot, input) : player)),
    }),
    blend,
  });
  const remote = createPredictor<State, Move>({ tickMs: game.tickMs, blend });
  /** The distance from the predicted runner to the drawn one, at the time `at`. */
  let error = { x: 0, y: 0, at: 0 };
  let presses = 0;
  let sent: Move | undefined;

  const predicted = (now: number): Player | undefined => local.view(now)?.players[local.latest?.slot ?? -1];
  function own(now: number): Player | undefined {
    const player = predicted(now);
    if (!player) return undefined;
    const left = Math.exp(Math.min(0, error.at - now) / fade);
    return { ...player, x: player.x + error.x * left, y: player.y + error.y * left };
  }
  /** Change the prediction, but let the drawn runner glide to its new path. A new match returns true. */
  function glide(change: () => boolean, now: number) {
    const before = own(now);
    const { level } = local.latest?.state ?? {};
    const started = change();
    error = { x: 0, y: 0, at: now };
    const after = own(now);
    if (started || !before || !after || level !== local.latest?.state.level || before.falls !== after.falls)
      return;
    error = { x: before.x - after.x, y: before.y - after.y, at: now };
  }
  function reset() {
    local.reset();
    remote.reset();
    error = { x: 0, y: 0, at: 0 };
    sent = undefined;
  }
  return {
    reset,
    receive(snapshot: Snapshot<State>, now: number) {
      // The partner starts a new level at another place. The predictor does not know the levels.
      if (local.latest?.state.level !== snapshot.state.level) remote.reset();
      glide(() => {
        const started = local.receive(snapshot, now);
        // The commands start again in another seat, connection, roster or match.
        if (started) {
          presses = snapshot.state.players[snapshot.slot]?.hold.presses ?? 0;
          sent = undefined;
        }
        return started;
      }, now);
      remote.receive(snapshot, now);
    },
    /** Count one press of the jump button. */
    press() {
      presses = (presses + 1) % 256;
    },
    /** Send the held input if it changed. A new match gets it once more, so the room knows that this page is here. */
    steer({ x, jump }: Pick<Move, "x" | "jump">, send: (move: Move) => number | false, now: number) {
      if (!local.latest) return;
      if (sent && sent.x === x && sent.jump === jump && sent.presses === presses) return;
      const next: Move = { x, jump, presses };
      // A paused room refuses commands. Then try again later.
      const sequence = send(next);
      if (sequence === false) return;
      sent = next;
      glide(() => {
        local.input(sequence, next, now);
        return false;
      }, now);
    },
    /** Falls, sparks, lanterns and levels come only from the latest snapshot. */
    view(now: number): State | undefined {
      const state = local.latest?.state;
      const view = local.view(now);
      const player = own(now);
      if (!state || !view || !player) return undefined;
      const others = remote.view(now)?.players ?? state.players;
      return {
        ...state,
        clock: view.clock,
        players: others.map((other, i) => (i === local.latest?.slot ? player : other)),
      };
    },
    /** The own runner without the fade, for a measurement. */
    predicted,
  };
}
