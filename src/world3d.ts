import type { Surface } from "./character.ts";

/** Centre of the feet in metres, positive Y up. */
export type Point = { x: number; y: number; z: number };
type Position = Pick<Point, "x" | "z">;
/** Horizontal centre, full extents and absolute top in metres. Solid below the top. */
export type Box = Omit<Surface, "rise">;

export interface World {
  readonly id: string;
  /** Location of heights[0][0]. Each row adds one metre along Z, each column along X. */
  readonly origin: Readonly<Position>;
  readonly heights: readonly (readonly number[])[];
  /** Maximum terrain gradient (rise per metre). */
  readonly maxSlope: number;
  readonly placements: readonly Readonly<Box & { kind: string }>[];
  readonly spawns: readonly Readonly<Position>[];
}

/** Half-width of the square footprint in metres. */
export const radius = 0.32;
const stepHeight = 0.32;
const epsilon = 1e-9;

function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`Expected an object at ${path}`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`Expected an array at ${path}`);
  return value;
}

function name(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`Expected a name at ${path}`);
  return value;
}

function finite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError(`Expected a number at ${path}`);
  return value || 0;
}

function position(value: unknown, path: string): Position {
  const p = object(value, path);
  return Object.freeze({ x: finite(p.x, `${path}.x`), z: finite(p.z, `${path}.z`) });
}

/** Parse and freeze a detached copy. Invalid data throws TypeError or RangeError. */
export function defineWorld(value: unknown): World {
  const data = object(value, "world");
  const heights = Array.from(list(data.heights, "heights"), (row, z) =>
    Object.freeze(Array.from(list(row, `heights[${z}]`), (y, x) => finite(y, `heights[${z}][${x}]`))),
  );
  if (heights.length < 2 || heights.some(row => row.length < 2 || row.length !== heights[0]?.length)) {
    throw new RangeError("Expected a rectangular heightmap at least 2 by 2");
  }
  const maxSlope = finite(data.maxSlope, "maxSlope");
  if (maxSlope < 0) throw new RangeError("maxSlope must be nonnegative");
  const placements = Array.from(list(data.placements, "placements"), (item, i) => {
    const path = `placements[${i}]`;
    const box = object(item, path);
    const width = finite(box.width, `${path}.width`);
    const depth = finite(box.depth, `${path}.depth`);
    if (width <= 0 || depth <= 0) throw new RangeError(`Expected positive dimensions at ${path}`);
    return Object.freeze({
      ...position(box, path),
      width,
      depth,
      top: finite(box.top, `${path}.top`),
      kind: name(box.kind, `${path}.kind`),
    });
  });
  const spawns = Array.from(list(data.spawns, "spawns"), (p, i) => position(p, `spawns[${i}]`));
  if (!spawns.length) throw new RangeError("Expected at least one spawn");
  const world = Object.freeze({
    id: name(data.id, "id"),
    origin: position(data.origin, "origin"),
    maxSlope,
    heights: Object.freeze(heights),
    placements: Object.freeze(placements),
    spawns: Object.freeze(spawns),
  });
  for (const [i, p] of placements.entries()) {
    if (p.top <= heightAt(world, p.x, p.z)) throw new RangeError(`placements[${i}] must rise above ground`);
  }
  for (const [i, p] of spawns.entries()) {
    if (
      !inside(world, p.x, p.z) ||
      steep(world, terrain(world, p.x, p.z)) ||
      placements.some(box => overlaps(p.x, p.z, box))
    ) {
      throw new RangeError(`Expected walkable terrain at spawns[${i}]`);
    }
  }
  return world;
}

function terrain(world: World, x: number, z: number) {
  const u = x - world.origin.x;
  const v = z - world.origin.z;
  const rows = world.heights;
  const last = (rows[0]?.length ?? 0) - 1;
  if (!(u >= 0 && v >= 0 && u <= last && v <= rows.length - 1)) {
    throw new RangeError(`Outside heightmap at (${x}, ${z})`);
  }
  const i = Math.min(last - 1, Math.floor(u));
  const j = Math.min(rows.length - 2, Math.floor(v));
  const a = rows[j]?.[i];
  const b = rows[j]?.[i + 1];
  const c = rows[j + 1]?.[i];
  const d = rows[j + 1]?.[i + 1];
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    throw new RangeError("Incomplete heightmap cell");
  }
  const f = u - i;
  const g = v - j;
  return f + g <= 1
    ? { y: a + f * (b - a) + g * (c - a), slope: Math.hypot(b - a, c - a) }
    : { y: d + (1 - f) * (c - d) + (1 - g) * (b - d), slope: Math.hypot(d - c, d - b) };
}

// Decimal heights can put a slope that equals the limit a rounding error above it.
function steep(world: World, ground: { slope: number }) {
  return ground.slope > world.maxSlope + epsilon;
}

/** Terrain only. Split each unit square from (1,0) to (0,1). Includes outer vertices. */
export function heightAt(world: World, x: number, z: number): number {
  return terrain(world, x, z).y;
}

/** Start a scene with fresh grounded positions in spawn order. */
export function enterWorld(world: World): Point[] {
  return world.spawns.map(({ x, z }) => ({ x, y: heightAt(world, x, z), z }));
}

function inside(world: World, x: number, z: number) {
  const u = x - world.origin.x;
  const v = z - world.origin.z;
  return (
    u >= radius &&
    v >= radius &&
    u <= (world.heights[0]?.length ?? 0) - 1 - radius &&
    v <= world.heights.length - 1 - radius
  );
}

/** True if a footprint intersects the box interior, independent of height. */
export function overlaps(x: number, z: number, box: Box) {
  return (
    Math.abs(x - box.x) < box.width / 2 + radius - epsilon &&
    Math.abs(z - box.z) < box.depth / 2 + radius - epsilon
  );
}

/**
 * Walk a displacement in metres, X then Z per substep. A square footprint with 0.32 m
 * half-width can step up 0.32 m onto a box. Drops settle immediately. After a drop onto a slope
 * above the limit, the point can move along or down that slope. Extra boxes last one call.
 */
export function travel(
  world: World,
  point: Point,
  dx: number,
  dz: number,
  extra: readonly Box[] = [],
): Point {
  // Axis resolution can stop short but cannot leave the swept footprint.
  const boxes = [...world.placements, ...extra].filter(
    box =>
      box.x + box.width / 2 >= point.x + Math.min(0, dx) - radius &&
      box.x - box.width / 2 <= point.x + Math.max(0, dx) + radius &&
      box.z + box.depth / 2 >= point.z + Math.min(0, dz) - radius &&
      box.z - box.depth / 2 <= point.z + Math.max(0, dz) + radius,
  );
  let result = { ...point };
  function topAt(x: number, z: number, limit = Infinity) {
    let top = -Infinity;
    for (const box of boxes) {
      if (box.top <= limit && overlaps(x, z, box)) top = Math.max(top, box.top);
    }
    return top;
  }
  function support(x: number, z: number, feet: number) {
    const ground = terrain(world, x, z);
    const reach = feet + stepHeight + epsilon;
    const top = topAt(x, z);
    return {
      // A box too high to step onto can close over the point. Lower boxes still carry it.
      y: Math.max(ground.y, top > reach ? topAt(x, z, reach) : top),
      blocked: top > reach,
      steep: steep(world, ground) && top + epsilon < ground.y,
    };
  }
  function attempt(x: number, z: number) {
    if (!inside(world, x, z)) return;
    // A box can cover only part of a steep triangle. Split at both
    // terrain seams and the edges where the footprint gains or loses support.
    const u = result.x - world.origin.x;
    const v = result.z - world.origin.z;
    const delta = x - result.x + (z - result.z);
    const cuts = [1];
    for (const start of [x === result.x ? v : u, u + v]) {
      const boundary = delta > 0 ? Math.floor(start) + 1 : Math.ceil(start) - 1;
      const t = (boundary - start) / delta;
      if (t > 0 && t < 1) cuts.push(t);
    }
    const alongX = x !== result.x;
    for (const box of boxes) {
      const extent = (alongX ? box.width : box.depth) / 2 + radius - epsilon;
      const offset = alongX ? box.x - result.x : box.z - result.z;
      for (const edge of [offset - extent, offset + extent]) {
        const t = edge / delta;
        if (t > 0 && t < 1) cuts.push(t);
      }
    }
    // A removed box can leave the point on a steep slope. Let it leave without a climb.
    const slipping = support(result.x, result.z, result.y).steep;
    let previous = 0,
      feet = result.y;
    for (const t of cuts.sort((a, b) => a - b)) {
      if (t - previous < epsilon) continue;
      const mid = (previous + t) / 2;
      const atX = (f: number) => result.x + (x - result.x) * f;
      const atZ = (f: number) => result.z + (z - result.z) * f;
      const top = topAt(atX(mid), atZ(mid));
      if (top > feet + stepHeight + epsilon) return;
      // Within this span the ground is linear and the supporting boxes are
      // constant. Both ends must be covered to cross an unwalkable slope.
      const start = heightAt(world, atX(previous), atZ(previous));
      const end = heightAt(world, atX(t), atZ(t));
      if (
        steep(world, terrain(world, atX(mid), atZ(mid))) &&
        Math.max(start, end) > top + epsilon &&
        !(slipping && end <= start + epsilon)
      )
        return;
      feet = Math.max(top, end);
      previous = t;
    }
    const next = support(x, z, feet);
    if (next.blocked || (next.steep && !slipping)) return;
    result = { x, y: next.y, z };
  }
  // Even the thinnest wall spans a full footprint in centre coordinates.
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / radius));
  if (!Number.isSafeInteger(steps) || steps > 4096)
    throw new RangeError("Travel requires 4096 substeps or fewer");
  result.y = support(point.x, point.z, point.y).y;
  for (let i = 0; i < steps; i++) {
    const previous = result;
    if (dx) attempt(result.x + dx / steps, result.z);
    if (dz) attempt(result.x, result.z + dz / steps);
    if (previous.x === result.x && previous.z === result.z) break;
  }
  return result;
}
