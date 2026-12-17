import { type Box, overlaps, type Point, radius } from "./world3d.ts";

/** Repeat a linear trip with equal pauses at each end. Times are whole simulation ticks. */
export function shuttle(
  from: number,
  to: number,
  tick: number,
  travelTicks: number,
  pauseTicks: number,
): number {
  const half = travelTicks + pauseTicks;
  if (
    ![tick, travelTicks, pauseTicks, half * 2].every(Number.isSafeInteger) ||
    tick < 0 ||
    travelTicks < 1 ||
    pauseTicks < 0
  )
    throw new RangeError("Use nonnegative whole ticks and at least one tick of travel");
  const phase = tick % (2 * half);
  const progress = Math.max(0, (phase % half) - pauseTicks) / travelTicks;
  return phase < half ? from + (to - from) * progress : to + (from - to) * progress;
}

/** Test the foot point against a closed spherical trigger. */
export function triggered(point: Point, centre: Point, radius: number): boolean {
  return Math.hypot(point.x - centre.x, point.y - centre.y, point.z - centre.z) <= radius;
}

/** Move riders with a vertical platform before horizontal travel. */
export function carry(point: Point, platform: Box, top: number): Point {
  const riding = point.y === platform.top && overlaps(point.x, point.z, platform);
  return riding ? { ...point, y: top } : { ...point };
}

/**
 * Return the next centre coordinate on an unobstructed, one-way track.
 * Actors provide intended travel this tick. The strongest push wins and
 * a person in front of the block limits travel, regardless of slot order.
 */
export function pushOnTrack(
  block: Box,
  axis: "x" | "z",
  target: number,
  actors: readonly { point: Point; dx: number; dz: number }[],
): number {
  const direction = Math.sign(target - block[axis]);

  const reach = (axis === "x" ? block.width : block.depth) / 2 + radius;

  let push = 0;
  let room = Math.abs(target - block[axis]);
  for (const { point, dx, dz } of actors) {
    // Match travel's X-before-Z order. Supply the resolved lateral X displacement.
    const aligned = axis === "z" ? overlaps(point.x + dx, block.z, block) : overlaps(block.x, point.z, block);
    if (point.y >= block.top || !aligned) continue;
    const offset = (point[axis] - block[axis]) * direction;
    if (offset > 0) room = Math.min(room, Math.max(0, offset - reach));
    else {
      const distance = (axis === "x" ? dx : dz) * direction;
      if (distance > 0) push = Math.max(push, distance - Math.max(0, -offset - reach));
    }
  }
  return block[axis] + direction * Math.min(room, push);
}
