export type Cell = { x: number; y: number };
export type Build = Cell & { kind: "support" | "floor" | "wall" | "roof"; vertical: boolean };
export type Edit = Build | (Cell & { kind: "remove" });
export type Part = Build & { owner: number };
export type Structure = { version: 1; parts: readonly Part[] };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function integer(value: unknown): value is number {
  return Number.isSafeInteger(value) && !Object.is(value, -0);
}

export function isEdit(value: unknown): value is Edit {
  if (!record(value) || !integer(value.x) || !integer(value.y)) return false;
  const keys = Object.keys(value);
  if (!keys.includes("kind") || !keys.includes("x") || !keys.includes("y")) return false;
  const count = keys.length;
  return value.kind === "remove"
    ? count === 3
    : count === 4 &&
        keys.includes("vertical") &&
        typeof value.vertical === "boolean" &&
        (value.kind === "support" ||
          value.kind === "wall" ||
          value.kind === "floor" ||
          value.kind === "roof");
}

/** The origin is the lower left cell. */
export function footprint(build: Build): Cell[] {
  const length = build.kind === "support" ? 1 : build.kind === "floor" ? 3 : 2;
  return Array.from({ length }, (_, i) => ({
    x: build.x + (build.vertical ? 0 : i),
    y: build.y + (build.vertical ? i : 0),
  }));
}

// Look up each cell once. A scan of the parts per cell makes a collapse quadratic.
type Occupied = Map<string, Part>;
function key({ x, y }: Cell) {
  return x + "," + y;
}

function occupy(cells: Occupied, part: Part) {
  for (const cell of footprint(part)) if (!cells.has(key(cell))) cells.set(key(cell), part);
}

function occupancy(parts: readonly Part[]) {
  const cells: Occupied = new Map();
  for (const part of parts) occupy(cells, part);
  return cells;
}

function supported(occupied: Occupied, build: Build) {
  return (
    build.y === 0 ||
    footprint(build).some(({ x }) => {
      const below = occupied.get(key({ x, y: build.y - 1 }));
      return below && below.kind !== "roof";
    })
  );
}

/** Check and resolve one edit. A successful preview includes the complete next state. */
export function construction(width: number, height: number, slots: number, limit: number) {
  if (![width, height, slots, limit].every(n => Number.isSafeInteger(n) && n > 0))
    throw new RangeError("Use positive integer grid dimensions, slots and part limit");
  function invalid(owner: number, edit: Edit) {
    if (!integer(owner) || owner < 0 || owner >= slots || !isEdit(edit)) return "invalid";
    const cells = edit.kind === "remove" ? [edit] : footprint(edit);
    if (cells.some(c => c.x < 0 || c.y < 0 || c.x >= width || c.y >= height)) return "bounds";
  }
  function blocked(occupied: Occupied, owned: number, build: Build) {
    if (footprint(build).some(c => occupied.has(key(c)))) return "overlap";
    if (owned >= limit) return "limit";
    if (!supported(occupied, build)) return "support";
  }
  function preview(state: Structure, owner: number, edit: Edit) {
    const { parts } = state;
    const wrong = invalid(owner, edit);
    if (wrong) return { error: wrong } as const;
    const occupied = occupancy(parts);
    if (edit.kind === "remove") {
      const target = occupied.get(key(edit));
      if (!target) return { error: "empty" } as const;
      if (target.owner !== owner) return { error: "owner" } as const;
      // Every load path descends strictly, so one bottom-up pass finds all survivors.
      const standing = new Set<Part>();
      const cells: Occupied = new Map();
      for (const part of [...parts].sort((a, b) => a.y - b.y)) {
        if (part === target || !supported(cells, part)) continue;
        standing.add(part);
        occupy(cells, part);
      }
      return {
        next: { version: 1, parts: parts.filter(p => standing.has(p)) },
        collapsed: parts.length - standing.size - 1,
      } as const;
    }
    const error = blocked(occupied, parts.filter(p => p.owner === owner).length, edit);
    if (error) return { error } as const;
    return { next: { version: 1, parts: [...parts, { ...edit, owner }] }, collapsed: 0 } as const;
  }
  function restore(value: unknown): Structure {
    const failure = new Error("Invalid structure. Check version, ownership, limits and support.");
    if (
      !record(value) ||
      value.version !== 1 ||
      !Array.isArray(value.parts) ||
      value.parts.length > slots * limit
    )
      throw failure;
    const parts: Part[] = [];
    for (const raw of value.parts) {
      if (!record(raw)) throw failure;
      const { owner, ...edit } = raw;
      if (typeof owner !== "number" || !isEdit(edit) || edit.kind === "remove") throw failure;
      parts.push({ ...edit, owner });
    }
    const occupied: Occupied = new Map();
    const owned = new Map<number, number>();
    for (const part of [...parts].sort((a, b) => a.y - b.y)) {
      const { owner, ...edit } = part;
      const count = owned.get(owner) ?? 0;
      if (invalid(owner, edit) || blocked(occupied, count, edit)) throw failure;
      owned.set(owner, count + 1);
      occupy(occupied, part);
    }
    return { version: 1, parts };
  }
  return { preview, restore };
}
