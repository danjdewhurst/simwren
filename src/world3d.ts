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
      terrain(world, p.x, p.z).slope > maxSlope ||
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
 * half-width can step up 0.32 m onto a box. Drops settle immediately. Extra boxes last one call.
 */
export function travel(
  world: World,
  point: Point,
  dx: number,
  dz: number,
  extra: readonly Box[] = [],
): Point {
  const boxes = [...world.placements, ...extra];
  let result = { ...point };
  function support(x: number, z: number) {
    const ground = terrain(world, x, z);
    let top = -Infinity;
    for (const box of boxes) {
      if (overlaps(x, z, box)) top = Math.max(top, box.top);
    }
    if (top < ground.y && ground.slope > world.maxSlope) return;
    if (top > result.y + stepHeight + epsilon) return;
    return Math.max(ground.y, top);
  }
  function attempt(x: number, z: number) {
    if (!inside(world, x, z)) return;
    const y = support(x, z);
    if (y === undefined) return;

    // A substep can cross one grid line and one diagonal (u + v integral).
    // Sample between cuts so even a narrow corner of a steep triangle blocks travel.
    const u = result.x - world.origin.x;
    const v = result.z - world.origin.z;
    const delta = x - result.x + (z - result.z);
    const cuts = [1];
    for (const start of [x === result.x ? v : u, u + v]) {
      const boundary = delta > 0 ? Math.floor(start) + 1 : Math.ceil(start) - 1;
      const t = (boundary - start) / delta;
      if (t > 0 && t < 1) cuts.push(t);
    }
    if (cuts.length > 1) {
      let previous = 0;
      for (const t of cuts.sort((a, b) => a - b)) {
        if (t - previous < epsilon) continue;
        const mid = (previous + t) / 2;
        if (support(result.x + (x - result.x) * mid, result.z + (z - result.z) * mid) === undefined) return;
        previous = t;
      }
    }
    result = { x, y, z };
  }
  // Even the thinnest wall spans a full footprint in centre coordinates.
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / radius));
  if (!Number.isSafeInteger(steps)) throw new RangeError("Invalid travel distance");
  for (let i = 0; i < steps; i++) {
    const previous = result;
    if (dx) attempt(result.x + dx / steps, result.z);
    if (dz || !dx) attempt(result.x, result.z + dz / steps);
    if (previous.x === result.x && previous.z === result.z) break;
  }
  return result;
}
