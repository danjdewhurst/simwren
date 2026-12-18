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

function at(parts: readonly Part[], cell: Cell) {
  return parts.find(p => footprint(p).some(c => c.x === cell.x && c.y === cell.y));
}

function supported(parts: readonly Part[], build: Build) {
  return (
    build.y === 0 ||
    footprint(build).some(({ x }) => {
      const below = at(parts, { x, y: build.y - 1 });
      return below && below.kind !== "roof";
    })
  );
}

/** Check and resolve one edit. A successful preview includes the complete next state. */
export function construction(width: number, height: number, slots: number, limit: number) {
  if (![width, height, slots, limit].every(n => Number.isSafeInteger(n) && n > 0))
    throw new RangeError("Use positive integer grid dimensions, slots and part limit");
  function preview(state: Structure, owner: number, edit: Edit) {
    const { parts } = state;
    if (!integer(owner) || owner < 0 || owner >= slots || !isEdit(edit)) return { error: "invalid" } as const;
    const cells = edit.kind === "remove" ? [edit] : footprint(edit);
    if (cells.some(c => c.x < 0 || c.y < 0 || c.x >= width || c.y >= height))
      return { error: "bounds" } as const;
    if (edit.kind === "remove") {
      const target = at(parts, edit);
      if (!target) return { error: "empty" } as const;
      if (target.owner !== owner) return { error: "owner" } as const;
      // Every load path descends strictly, so one bottom-up pass finds all survivors.
      const standing: Part[] = [];
      for (const part of [...parts].sort((a, b) => a.y - b.y)) {
        if (part !== target && supported(standing, part)) standing.push(part);
      }
      return {
        next: { version: 1, parts: parts.filter(p => standing.includes(p)) },
        collapsed: parts.length - standing.length - 1,
      } as const;
    }
    if (cells.some(c => at(parts, c))) return { error: "overlap" } as const;
    if (parts.filter(p => p.owner === owner).length >= limit) return { error: "limit" } as const;
    if (!supported(parts, edit)) return { error: "support" } as const;
    return { next: { version: 1, parts: [...parts, { ...edit, owner }] }, collapsed: 0 } as const;
  }
  function restore(value: unknown): Structure {
    const invalid = new Error("Invalid structure. Check version, ownership, limits and support.");
    if (
      !record(value) ||
      value.version !== 1 ||
      !Array.isArray(value.parts) ||
      value.parts.length > slots * limit
    )
      throw invalid;
    const parts: Part[] = [];
    for (const raw of value.parts) {
      if (!record(raw)) throw invalid;
      const { owner, ...edit } = raw;
      if (typeof owner !== "number" || !isEdit(edit) || edit.kind === "remove") throw invalid;
      parts.push({ ...edit, owner });
    }
    let state: Structure = { version: 1, parts: [] };
    for (const { owner, ...edit } of [...parts].sort((a, b) => a.y - b.y)) {
      const result = preview(state, owner, edit);
      if (!result.next) throw invalid;
      state = result.next;
    }
    return { version: 1, parts };
  }
  return { preview, restore };
}
