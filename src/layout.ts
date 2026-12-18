import { parseLevel, type Asset, type Cell, type Placement, type Level } from "./level3d.ts";

export type LayoutPlan = {
  seed: number;
  rooms: number;
  plots: number;
  paths: "tree" | "grid";
  wall: string;
  house: string;
  landmarks: readonly string[];
  budget: number;
};
type Site = Cell & { kind: "room" | "plot" };
export type LayoutResult =
  | { ok: false; seed: number; constraint: string }
  | {
      ok: true;
      seed: number;
      level: Level;
      sites: Site[];
      paths: [number, number][];
      landmarks: Placement[];
      encounters: Cell[];
    };

function adjacent(a: number, b: number) {
  return Math.abs((a % 3) - (b % 3)) + Math.abs(Math.floor(a / 3) - Math.floor(b / 3)) === 1;
}
function center(i: number) {
  return { x: 4 + 6 * (i % 3), z: 3 + 5 * Math.floor(i / 3) };
}

/** Grow a connected set of sites. Every edge reserves a clear centre line through both gates. */
export function generateLayout(plan: LayoutPlan, assets: readonly Asset[]): LayoutResult {
  const seed = plan?.seed;
  const fail = (constraint: string): LayoutResult => ({ ok: false, seed, constraint });
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    return fail("Use a seed from 0 to 4294967295.");
  const { rooms, plots, paths, wall, house, landmarks, budget } = plan;
  if (!Number.isInteger(rooms) || !Number.isInteger(plots))
    return fail("Use whole numbers for rooms and plots.");
  const count = rooms + plots;
  if (rooms < 0 || plots < 0 || count < 1 || count > 9) return fail("Choose 1–9 rooms and plots in total.");
  if (paths !== "tree" && paths !== "grid") return fail("Choose tree or grid paths.");
  if (!Number.isInteger(budget) || budget < 0 || budget > count)
    return fail("Allow at most one encounter per site.");
  if (!Array.isArray(landmarks) || landmarks.length > count)
    return fail("Allow at most one required landmark per site.");
  if (!Array.isArray(assets) || assets.length > 16) return fail("Supply a Studio model library.");
  for (const id of [...(rooms || budget ? [wall] : []), ...(plots ? [house] : []), ...landmarks]) {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(id))
      return fail("Use a valid Studio model ID of 1–32 characters.");
    const model = assets.find(a => a?.id === id);
    if (!model || model.width > 1 || model.depth > 1)
      return fail("Choose an existing model up to 1 × 1 m for " + id + ".");
  }
  let state = seed;
  function pick<T>(items: T[]): T {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return items[Math.floor((state / 4294967296) * items.length)] as T;
  }
  const cells = Array.from({ length: 9 }, (_, i) => i);
  const chosen = [pick(cells)];
  const edges: [number, number][] = [];
  while (chosen.length < count) {
    const frontier = chosen.flatMap(a =>
      cells.filter(b => !chosen.includes(b) && adjacent(a, b)).map(b => ({ a, b })),
    );
    const { a, b } = pick(frontier);
    edges.push([chosen.indexOf(a), chosen.length]);
    chosen.push(b);
  }
  if (paths === "grid") {
    edges.length = 0;
    for (const [i, a] of chosen.entries())
      for (const [j, b] of chosen.entries()) if (i < j && adjacent(a, b)) edges.push([i, j]);
  }
  const sites = chosen.map((id, i): Site => ({ ...center(id), kind: i < rooms ? "room" : "plot" }));
  const objects: Placement[] = [],
    markers: Placement[] = [],
    encounters: Cell[] = [],
    gems: Cell[] = [];
  const available = sites.map((_, i) => i);
  const challenges = new Set<number>();
  while (challenges.size < budget) {
    const index = pick(available);
    challenges.add(index);
    available.splice(available.indexOf(index), 1);
  }
  for (const [i, { x, z, kind }] of sites.entries()) {
    const gates = edges.filter(edge => edge.includes(i)).map(([a, b]) => sites[a === i ? b : a] as Site);
    if (kind === "room") {
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== 2) continue;
          if (gates.some(p => Math.sign(p.x - x) * 2 === dx && Math.sign(p.z - z) * 2 === dz)) continue;
          objects.push({ x: x + dx, z: z + dz, asset: wall });
        }
    } else {
      for (const dx of [1, 2])
        for (const dz of [-2, -1]) objects.push({ x: x + dx, z: z + dz, asset: house });
    }
    const asset = landmarks[i];
    if (asset !== undefined) {
      const marker = { x: x - 1, z: z - 1, asset };
      objects.push(marker);
      markers.push(marker);
      gems.push({ x, z });
    }
    if (challenges.has(i)) {
      // A narrow treasure alcove costs one point. The centre line is always clear.
      for (const dx of [-1, 1]) objects.push({ x: x + dx, z: z + 1, asset: wall });
      encounters.push({ x, z: z + 1 });
      gems.push({ x, z: z + 1 });
    }
  }
  if (objects.length > 128) return fail("Reduce rooms or encounters to fit 128 objects.");
  const start = center(chosen[0] as number);
  if (!gems.length) gems.push(center(chosen.at(-1) as number));
  try {
    const level = parseLevel({
      version: 1,
      name: "Expedition · " + seed,
      layoutSeed: seed,
      assets,
      objects,
      gems,
      heights: Array.from({ length: 17 }, () => Array(21).fill(0)),
      spawns: [
        { x: start.x - 1, z: start.z },
        { x: start.x + 1, z: start.z },
      ],
    });
    return { ok: true, seed, level, sites, paths: edges, landmarks: markers, encounters };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Check the model library.");
  }
}
