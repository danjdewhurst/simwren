import { atan2 } from "../../src/trig.ts";
import { tickMs } from "./timing.ts";

type Spot = { x: number; y: number; z: number };

export const gravity = 20;
/** A ball leaves the hands this far above the middle of the courier. */
export const hands = 1.12;
/** The speed of a ball over the ground, in m/s. */
const pace = 12;
/** A throw turns to a target within this angle and this distance. */
const help = Math.PI / 12;
const range = 10;

/**
 * The velocity of a throw, and the index of the target that it turns to, or -1. A courier faces only eight ways, so
 * a throw close to a target bends to the place where the target is now. It does not lead a target that walks.
 * The rules and the aim line in the browser use the same function.
 */
export function aim(from: Spot & { dx: number; dz: number }, targets: readonly (Spot | undefined)[]) {
  let best = -1;
  let nearest = help;
  targets.forEach((target, i) => {
    if (!target) return;
    const [x, z] = [target.x - from.x, target.z - from.z];
    const gap = Math.hypot(x, z);
    const off = Math.abs(atan2(x * from.dz - z * from.dx, x * from.dx + z * from.dz));
    if (gap < 0.1 || gap > range || off >= nearest) return;
    best = i;
    nearest = off;
  });
  const target = targets[best];
  if (!target) return { x: from.dx * pace, y: 3, z: from.dz * pace, target: -1 };
  const [x, z] = [target.x - from.x, target.z - from.z];
  const gap = Math.hypot(x, z);
  const time = gap / pace;
  // Rapier changes the speed before the position, so a ball falls slightly more than in the exact formula.
  const drop = (gravity / 2) * time * (time + tickMs / 1000);
  const rise = (target.y - from.y - hands + drop) / time;
  return { x: (x / gap) * pace, y: Math.max(-6, Math.min(6, rise)), z: (z / gap) * pace, target: best };
}
