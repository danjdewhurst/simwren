/** Static terrain in metres. A rectangle extends down indefinitely from its top. */
export interface Surface {
  /** Centre of the rectangle. */
  x: number;
  z: number;
  width: number;
  depth: number;
  /** Height at the centre. */
  top: number;
  /** Height at the negative Z edge minus height at the positive Z edge. Defaults to zero. */
  rise?: number;
}

export interface Character {
  /** Centre of the feet in metres, with positive Y up. */
  x: number;
  y: number;
  z: number;
  /** Vertical velocity in metres per second. */
  vy: number;
  grounded: boolean;
  jumpHeld: boolean;
}

export interface CharacterInput {
  /** World-space movement, with magnitude capped at one. */
  x: number;
  z: number;
  jump: boolean;
  sprint: boolean;
}

const dt = 0.04;
const gravity = 20;
const radius = 0.32;
const stepHeight = 0.32;
const epsilon = 1e-9;

/** Spawn at rest on the ground. The first tick checks support even if the spawn is in the air. */
export function createCharacter(x: number, y: number, z: number): Character {
  return { x, y, z, vy: 0, grounded: true, jumpHeld: false };
}

// Sample the ramp below the centre of the feet, or at the closest edge for an overhang.
function height(surface: Surface, z: number): number {
  const fraction = Math.max(-0.5, Math.min(0.5, (surface.z - z) / surface.depth));
  return surface.top + fraction * (surface.rise ?? 0);
}

function overlaps(x: number, z: number, surface: Surface): boolean {
  return (
    Math.abs(x - surface.x) < surface.width / 2 + radius - epsilon &&
    Math.abs(z - surface.z) < surface.depth / 2 + radius - epsilon
  );
}

function ground(x: number, z: number, surfaces: readonly Surface[]): number {
  let highest = -Infinity;
  for (const surface of surfaces) {
    if (overlaps(x, z, surface)) highest = Math.max(highest, height(surface, z));
  }
  return highest;
}

// At a ramp crest the centre of the feet still trails the leading edge.
// Measure an adjoining riser at the seam, in either direction of travel.
function joinsRamp(lower: Character, upper: Surface, direction: number, surfaces: readonly Surface[]) {
  const seam = upper.z - (direction * upper.depth) / 2;
  return surfaces.some(
    ramp =>
      ramp.rise &&
      overlaps(lower.x, lower.z, ramp) &&
      Math.abs(height(ramp, lower.z) - lower.y) <= epsilon &&
      Math.abs(ramp.z + (direction * ramp.depth) / 2 - seam) <= epsilon &&
      height(upper, seam) - height(ramp, seam) <= stepHeight + epsilon,
  );
}

// Resolve one axis at a time to slide along walls. Even at sprint speed the
// displacement (0.28 m) is less than the footprint radius, so the leading
// edge cannot cross a wall and leave it behind in the same axis step.
function move(
  player: Character,
  axis: "x" | "z",
  distance: number,
  limit: number,
  follow: boolean,
  surfaces: readonly Surface[],
): void {
  if (distance === 0) return;
  let stop = player[axis] + distance;
  const target = { ...player, [axis]: stop };
  for (const surface of surfaces) {
    if (!overlaps(target.x, target.z, surface) || height(surface, target.z) <= limit + epsilon) {
      continue;
    }
    if (overlaps(player.x, player.z, surface)) {
      // Already over a ramp, but its uphill face would intersect the feet.
      return;
    }
    if (follow && axis === "z" && joinsRamp(player, surface, Math.sign(distance), surfaces)) continue;
    const extent = (axis === "x" ? surface.width : surface.depth) / 2 + radius;
    const face = surface[axis] - Math.sign(distance) * extent;
    stop = distance > 0 ? Math.min(stop, face) : Math.max(stop, face);
  }
  player[axis] = stop;
}

/**
 * Advance a fresh character by 40 ms. Use finite coordinates, positive sizes,
 * ramps with |rise| ≤ depth / 2 and stair treads at least 0.28 m deep. The square
 * footprint spans 0.64 m. Grounded characters follow steps up or down to
 * 0.32 m. Walk at 4 m/s, sprint at 7 m/s, press jump to rise 1.6 m.
 */
export function stepCharacter(
  player: Character,
  input: CharacterInput,
  surfaces: readonly Surface[],
): Character {
  const next = { ...player, jumpHeld: input.jump };
  const supported = player.grounded && Math.abs(ground(player.x, player.z, surfaces) - player.y) <= epsilon;
  const jump = supported && input.jump && !player.jumpHeld;
  const follow = supported && !jump;
  const velocity = jump ? 8 : player.vy;
  const dy = velocity * dt - (gravity * dt * dt) / 2;
  const limit = player.y + (follow ? stepHeight : Math.max(0, dy));
  const scale = ((input.sprint ? 7 : 4) * dt) / Math.max(1, Math.sqrt(input.x ** 2 + input.z ** 2));
  move(next, "x", input.x * scale, limit, follow, surfaces);
  move(next, "z", input.z * scale, limit, follow, surfaces);

  const floor = ground(next.x, next.z, surfaces);
  next.grounded = floor >= player.y + (follow ? -stepHeight : dy) - epsilon && dy <= 0;
  if (follow && !next.grounded && Number.isFinite(floor) && next.z !== player.z) {
    const lower = { ...next, y: floor };
    next.grounded = surfaces.some(
      s =>
        overlaps(player.x, player.z, s) &&
        Math.abs(height(s, player.z) - player.y) <= epsilon &&
        !overlaps(next.x, next.z, s) &&
        joinsRamp(lower, s, Math.sign(player.z - next.z), surfaces),
    );
  }
  next.y = next.grounded ? floor : player.y + dy;
  next.vy = next.grounded ? 0 : velocity - gravity * dt;
  return next;
}
