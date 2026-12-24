import type { Point } from "../../src/world3d.ts";
import type { State } from "./game.ts";

/** Smooth the drawn world between two snapshots. Lift and riders share one formula, so feet stay on the deck. */
export function blend(from: State, to: State, t: number): State {
  // A new valley or round starts elsewhere. Never slide the foxes or the camera across the map.
  const jumped = to.players.some((player, i) => {
    const old = from.players[i];
    return !old || Math.hypot(player.x - old.x, player.y - old.y, player.z - old.z) > 2;
  });
  if (jumped || to.level !== from.level || to.tick < from.tick) return to;
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const between = (a: Point, b: Point) => ({ x: lerp(a.x, b.x), y: lerp(a.y, b.y), z: lerp(a.z, b.z) });
  return {
    ...to,
    // The scene bobs the bird by tick, so a fraction keeps that smooth too.
    tick: lerp(from.tick, to.tick),
    players: to.players.map((player, i) => ({ ...player, ...between(from.players[i] ?? player, player) })),
    crate: between(from.crate, to.crate),
    // The gate opens when the drawn crate arrives on the plate, not one tick earlier.
    open: from.open,
    lift: between(from.lift, to.lift),
    animal: between(from.animal, to.animal),
  };
}
