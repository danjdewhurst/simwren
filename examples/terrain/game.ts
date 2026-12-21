import type { Game } from "../../src/game.ts";
import { type Landscape, type Site, isSite, sample, stepLimit, width, depth } from "./landscape.ts";

export function canStep(map: Landscape, a: Site, b: Site) {
  return (
    isSite(a) &&
    isSite(b) &&
    Math.abs(a.x - b.x) + Math.abs(a.z - b.z) === 1 &&
    map.cover[a.z]?.[a.x] === "grass" &&
    map.cover[b.z]?.[b.x] === "grass" &&
    // Imported heights span ±100 m. Allow for subtraction of rounded decimal samples.
    Math.abs(sample(map, a) - sample(map, b)) <= stepLimit
  );
}
export function route(map: Landscape, start: Site, end: Site) {
  const queue = [start],
    parent = new Map<Site, Site>(),
    seen = new Set<number>();
  const key = (p: Site) => p.z * (width + 1) + p.x;
  seen.add(key(start));
  for (const p of queue) {
    if (p.x === end.x && p.z === end.z) {
      const path: Site[] = [];
      for (let q: Site | undefined = p; q && q !== start; q = parent.get(q)) path.push(q);
      return path.reverse();
    }
    const { x, z } = p;
    for (const next of [
      { x: x + 1, z },
      { x: x - 1, z },
      { x, z: z + 1 },
      { x, z: z - 1 },
    ]) {
      if (seen.has(key(next)) || !canStep(map, p, next)) continue;
      seen.add(key(next));
      parent.set(next, p);
      queue.push(next);
    }
  }
  return [];
}
export function walker(map: Landscape): Game<Site & { y: number }, Site> {
  function position({ x, z }: Site) {
    return { x, z, y: sample(map, { x, z }) };
  }
  return {
    slots: 1,
    tickMs: 60,
    initial() {
      for (let z = 0; z <= depth; z++)
        for (let x = 0; x <= width; x++) {
          const p = { x: (x + width / 2) % (width + 1), z: (z + depth / 2) % (depth + 1) };
          if (map.cover[p.z]?.[p.x] === "grass") return position(p);
        }
      throw new RangeError("Clear a patch of ground before play.");
    },
    accepts: isSite,
    // JSON loses the sign of -0, so a trace refuses it.
    normalizeInput: ({ x, z }) => ({ x: x + 0, z: z + 0 }),
    legal: (state, _slot, next) => canStep(map, state, next),
    step(state, [next]) {
      return position(next && canStep(map, state, next) ? next : state);
    },
  };
}
