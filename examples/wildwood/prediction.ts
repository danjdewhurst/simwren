import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { game, move, type Move, type Player, type State } from "./game.ts";

function blend(from: Player, to: Player, t: number): Player {
  // A respawn crosses the map in one tick. Never fly the camera through the course.
  if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > 2) return t < 1 ? from : to;
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return { ...to, x: lerp(from.x, to.x), y: lerp(from.y, to.y), z: lerp(from.z, to.z) };
}

export function createDisplay() {
  const local = createPredictor<State, Move>({
    tickMs: game.tickMs,
    maxAheadMs: 240,
    // Commands leave on snapshot boundaries. Centre the estimated arrival
    // interval so a one-tick walk spans the whole frame interval.
    predictionDelayMs: game.tickMs / 2,
    predict(state, slot, input) {
      return { ...state, players: state.players.map((p, i) => (i === slot ? move(p, input, slot) : p)) };
    },
    blend(a, b, t) {
      return { ...a, players: a.players.map((p, i) => blend(p, b.players[i] ?? p, t)) };
    },
  });
  const remote = createPredictor<Player[], Move>({
    tickMs: game.tickMs,
    blend: (a, b, t) => a.map((p, i) => blend(p, b[i] ?? p, t)),
  });
  function reset() {
    local.reset();
    remote.reset();
  }
  return {
    reset,
    receive(snapshot: Snapshot<State>, now: number) {
      // A round restart keeps the same socket, tick counter and roster.
      if (local.latest?.state.won !== snapshot.state.won) reset();
      local.receive(snapshot, now);
      remote.receive({ ...snapshot, state: snapshot.state.players }, now);
    },
    input(sent: number | false, command: Move, now: number) {
      if (!local.latest?.state.won) local.input(sent, command, now);
    },
    view(now: number): State | undefined {
      const frame = local.latest;
      if (!frame || frame.state.won) return frame?.state;
      const predicted = local.view(now);
      const others = remote.view(now);
      return {
        ...frame.state,
        players: frame.state.players.map(
          (p, i) => (i === frame.slot ? predicted?.players[i] : others?.[i]) ?? p,
        ),
      };
    },
  };
}
