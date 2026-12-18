import { heightAt, type World } from "../../src/world3d.ts";

// At ±100 m, decimal samples can round a one-metre step slightly above one.
export const stepLimit = 1 + 100 * Number.EPSILON;
export const size = 16,
  width = 128,
  depth = 96;
export type Site = { x: number; z: number };
export type Brush = "Raise" | "Lower" | "River" | "Forest" | "Clear";
type Cover = "grass" | "river" | "pine";
export type Landscape = { version: 1; seed: number; heights: number[][]; cover: Cover[][] };

function grid<T>(fn: (x: number, z: number) => T) {
  return Array.from({ length: depth + 1 }, (_, z) => Array.from({ length: width + 1 }, (_, x) => fn(x, z)));
}
function noise(seed: number, x: number, z: number) {
  let n = seed ^ Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function relief(seed: number, x: number, z: number, scale: number) {
  const i = Math.floor(x / scale),
    j = Math.floor(z / scale);
  const blend = (a: number, b: number, t: number) => a + (b - a) * t * t * (3 - 2 * t);
  const row = (r: number) => blend(noise(seed, i, r), noise(seed, i + 1, r), x / scale - i);
  return blend(row(j), row(j + 1), z / scale - j);
}
function validSeed(seed: unknown): seed is number {
  return typeof seed === "number" && Number.isInteger(seed) && seed >= 0 && seed <= 4294967295;
}
export function generate(seed: number): Landscape {
  if (!validSeed(seed)) throw new RangeError("Use a whole seed from 0 to 4294967295.");
  return {
    version: 1,
    seed,
    heights: grid(
      (x, z) =>
        Math.round(
          100 * (14 * relief(seed, x, z, 32) + 4 * relief(seed ^ 57, x, z, 12) + relief(seed ^ 99, x, z, 5)),
        ) / 100,
    ),
    cover: grid<Cover>(() => "grass"),
  };
}
export function parseLandscape(value: unknown): Landscape {
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("seed" in value) ||
    !validSeed(value.seed)
  )
    throw new TypeError("Choose a version 1 landscape with a valid seed.");
  function read<T>(rows: unknown, valid: (v: unknown) => v is T): T[][] {
    if (!Array.isArray(rows) || rows.length !== depth + 1)
      throw new RangeError("Expected 97 landscape rows.");
    return grid((x, z) => {
      const row = rows[z];
      if (!Array.isArray(row) || row.length !== width + 1 || !valid(row[x]))
        throw new TypeError(`Invalid landscape sample at ${x}, ${z}.`);
      return row[x];
    });
  }
  return {
    version: 1,
    seed: value.seed,
    heights: read(
      "heights" in value && value.heights,
      (v): v is number => typeof v === "number" && Math.abs(v) <= 100,
    ),
    cover: read(
      "cover" in value && value.cover,
      (v): v is Cover => v === "grass" || v === "river" || v === "pine",
    ),
  };
}
export function isSite(p: unknown): p is Site {
  return (
    !!p &&
    typeof p === "object" &&
    "x" in p &&
    "z" in p &&
    typeof p.x === "number" &&
    typeof p.z === "number" &&
    Number.isInteger(p.x) &&
    Number.isInteger(p.z) &&
    p.x >= 0 &&
    p.x <= width &&
    p.z >= 0 &&
    p.z <= depth
  );
}
// One canonical vertex per world coordinate, even at four-tile corners.
export function paint(map: Landscape, tool: Brush, p: Site, radius: number): Landscape {
  if (!isSite(p) || !Number.isInteger(radius) || radius < 1 || radius > 12)
    throw new RangeError("Choose a map point and radius 1–12.");
  const heights = map.heights.slice(),
    cover = map.cover.slice();
  for (let z = Math.max(0, p.z - radius); z <= Math.min(depth, p.z + radius); z++) {
    const row = heights[z]?.slice(),
      kind = cover[z]?.slice();
    if (!row || !kind) throw new RangeError("Missing landscape row");
    heights[z] = row;
    cover[z] = kind;
    for (let x = Math.max(0, p.x - radius); x <= Math.min(width, p.x + radius); x++) {
      const d = Math.sqrt((p.x - x) ** 2 + (p.z - z) ** 2);
      const h = row[x];
      if (d > radius || h === undefined) continue;
      if (tool === "River") {
        if (kind[x] !== "river") row[x] = Math.max(-100, Math.round((h - 2) * 100) / 100);
        kind[x] = "river";
      } else if (tool === "Clear") kind[x] = "grass";
      else if (tool === "Forest") {
        if (kind[x] !== "river" && noise(map.seed ^ 12345, x, z) < 0.32) kind[x] = "pine";
      } else
        row[x] = Math.max(
          -100,
          Math.min(100, Math.round(100 * h + (tool === "Raise" ? 100 : -100) * (1 - d / (radius + 1))) / 100),
        );
    }
  }
  return { ...map, heights, cover };
}
export function tile(map: Landscape, column: number, row: number) {
  const x = column * size,
    z = row * size;
  if (!Number.isInteger(column) || !Number.isInteger(row) || x < 0 || z < 0 || x >= width || z >= depth)
    throw new RangeError("Tile outside landscape");
  const world: World = {
    id: `tile-${column}-${row}`,
    origin: { x, z },
    heights: map.heights.slice(z, z + size + 1).map(line => line.slice(x, x + size + 1)),
    placements: [],
    spawns: [],
    maxSlope: 1,
  };
  return { world, cover: map.cover.slice(z, z + size + 1).map(line => line.slice(x, x + size + 1)) };
}
export function sample(map: Landscape, { x, z }: Site) {
  const vertex = map.heights[z]?.[x];
  if (vertex !== undefined) return vertex;
  return heightAt(
    { id: "terrain", origin: { x: 0, z: 0 }, heights: map.heights, placements: [], spawns: [], maxSlope: 1 },
    x,
    z,
  );
}
