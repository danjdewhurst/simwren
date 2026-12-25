import type { Cell } from "../../src/level3d.ts";

export const terrainTools = ["raise", "lower", "level", "smooth"] as const;
export type TerrainTool = (typeof terrainTools)[number];
export const brushSizes = [1, 3, 5] as const;
export type BrushSize = (typeof brushSizes)[number];

// The level validator accepts heights from 0 to 3 m in steps of 0.25 m on this grid.
const step = 0.25;
const highest = 3;
const columns = 21;
const rows = 17;
const allowed = (height: number) => Math.max(0, Math.min(highest, Math.round(height / step) * step));

/**
 * Return new heights with one change for each cell, however often the list names it. Every cell reads the
 * old heights, so the order does not matter. Level uses the given height.
 */
export function paint(
  heights: readonly (readonly number[])[],
  cells: Iterable<Cell>,
  tool: TerrainTool,
  level = 0,
): number[][] {
  const next = heights.map(row => [...row]);
  for (const { x, z } of cells) {
    const row = next[z];
    const old = heights[z]?.[x];
    if (!row || old === undefined) continue;
    if (tool === "raise") row[x] = allowed(old + step);
    else if (tool === "lower") row[x] = allowed(old - step);
    else if (tool === "level") row[x] = allowed(level);
    else {
      const near = [
        heights[z]?.[x - 1],
        heights[z]?.[x + 1],
        heights[z - 1]?.[x],
        heights[z + 1]?.[x],
      ].filter(height => height !== undefined);
      if (near.length) row[x] = allowed(near.reduce((sum, height) => sum + height, 0) / near.length);
    }
  }
  return next;
}

/** The cells between two pointer events, with both ends. A fast pointer leaves no gap. */
export function line(from: Cell, to: Cell): Cell[] {
  const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = steps ? i / steps : 0;
    return {
      x: Math.round(from.x + (to.x - from.x) * t),
      z: Math.round(from.z + (to.z - from.z) * t),
    };
  });
}

/** The square of cells around the centre that lie inside the map. */
export function brush({ x, z }: Cell, size: BrushSize): Cell[] {
  const reach = (size - 1) / 2;
  const cells: Cell[] = [];
  for (let v = Math.max(0, z - reach); v <= Math.min(rows - 1, z + reach); v++)
    for (let u = Math.max(0, x - reach); u <= Math.min(columns - 1, x + reach); u++)
      cells.push({ x: u, z: v });
  return cells;
}
