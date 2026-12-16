/**
 * Deterministic movement and collisions for axis-aligned boxes. See docs/physics.md.
 *
 * Units: positions and sizes use world units. Velocities use units per tick, and gravity
 * adds units per tick to `vy` each tick. `x` and `y` give the top-left corner. `y` grows
 * downward. Every value must be a multiple of `physicsUnit` within ±`physicsLimit`, so
 * each sum is exact and the result never depends on the order of additions.
 */

/** The grid for every coordinate, size, velocity and gravity value: 1/1024 world unit. */
export const physicsUnit = 1 / 1024;
/** The largest magnitude for any input or result value. */
export const physicsLimit = 2 ** 30;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Body extends Box {
  vx: number;
  vy: number;
}

/** Sides of a body that share an edge with a solid or another body after the step. */
export interface Sides {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

/** A contact between two bodies. `first` is the lower index. */
export interface BodyContact {
  first: number;
  second: number;
  axis: "x" | "y";
}

export interface PhysicsOptions {
  /** Added to each body's `vy` at the start of the step. Defaults to 0. */
  gravity?: number;
  /** Fixed boxes that stop bodies. Defaults to none. */
  solids?: readonly Box[];
}

export interface PhysicsStep<B extends Body> {
  /** Fresh copies in input order. Other fields keep their values. */
  bodies: B[];
  /** One entry per body, in input order. */
  touching: Sides[];
  /** Body pairs that pushed apart during this step, by first then second index. A body that rests on
   *  another body appears each tick, because gravity moves it into its support. */
  contacts: BodyContact[];
  /** Body pairs that already overlapped before the step. The step does not separate them. */
  overlaps: [number, number][];
}

type Axis = 0 | 1;
type Pair2 = [number, number];
interface Item {
  p: Pair2;
  s: Pair2;
  v: Pair2;
}

const scale = 1024;
const axes: readonly Axis[] = [0, 1];
const axisNames = ["x", "y"] as const;
/** Bounds the passes that separate bodies pushed into other bodies. */
const maxPasses = 64;

/** Round a finite number to the nearest multiple of `physicsUnit`. Halves round up. */
export function snap(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError("Cannot snap a value that is not a finite number.");
  }
  return Math.round(value * scale) / scale + 0;
}

/** True when two boxes share interior area. Boxes that only share an edge do not overlap. */
export function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function value(source: unknown, key: string, path: string, positive = false): number {
  const number = source !== null && typeof source === "object" ? Reflect.get(source, key) : undefined;
  const at = `${path}.${key}`;
  if (typeof number !== "number" || !Number.isFinite(number)) {
    throw new RangeError(`${at} must be a finite number.`);
  }
  if (positive && number <= 0) throw new RangeError(`${at} must be greater than 0.`);
  if (Math.abs(number) > physicsLimit) {
    throw new RangeError(`${at} must stay within ±${physicsLimit}.`);
  }
  if (!Number.isInteger(number * scale)) {
    throw new RangeError(`${at} must be a multiple of 1/1024. Round it with snap().`);
  }
  return number + 0;
}

function box(source: unknown, path: string): Item {
  return {
    p: [value(source, "x", path), value(source, "y", path)],
    s: [value(source, "width", path, true), value(source, "height", path, true)],
    v: [0, 0],
  };
}

function pairKey(i: number, j: number, n: number) {
  return Math.min(i, j) * n + Math.max(i, j);
}

function overlapOn(a: Item, b: Item, k: Axis) {
  return a.p[k] < b.p[k] + b.s[k] && b.p[k] < a.p[k] + a.s[k];
}

/** Move along one axis and stop at the first solid ahead. Solids that already overlap do not block. */
function sweep(item: Item, k: Axis, delta: number, solids: readonly Item[]) {
  const o: Axis = k === 0 ? 1 : 0;
  let target = item.p[k] + delta;
  let blocked = false;
  for (const solid of solids) {
    if (!overlapOn(item, solid, o)) continue;
    if (delta > 0 && solid.p[k] >= item.p[k] + item.s[k]) {
      const limit = solid.p[k] - item.s[k];
      if (limit <= target) [target, blocked] = [limit, true];
    } else if (delta < 0 && solid.p[k] + solid.s[k] <= item.p[k]) {
      const limit = solid.p[k] + solid.s[k];
      if (limit >= target) [target, blocked] = [limit, true];
    }
  }
  return { position: target, blocked };
}

/** Which body sits on the negative side of the other along an axis, if they share an edge there. */
function touchOn(a: Item, b: Item, k: Axis): -1 | 0 | 1 {
  if (!overlapOn(a, b, k === 0 ? 1 : 0)) return 0;
  if (a.p[k] + a.s[k] === b.p[k]) return -1;
  if (b.p[k] + b.s[k] === a.p[k]) return 1;
  return 0;
}

interface Active {
  /** The body on the negative side at the start of the step. */
  near: number;
  far: number;
  axis: Axis;
  depth: number;
}

/**
 * Advance bodies by one fixed tick. The function returns fresh bodies and leaves its inputs unchanged.
 *
 * 1. Gravity adds to `vy`.
 * 2. Each body moves along x, then y. It stops at the first solid ahead and loses its velocity on that axis.
 * 3. Bodies that overlap afterwards, but did not overlap before the step, separate along the axis on which they
 *    were apart. If they were apart on both axes, the smaller overlap wins, and y wins a tie.
 * 4. A body that cannot move back, because a solid or a supported body blocks it, holds its place.
 *    The other body moves the full overlap and takes its velocity on that axis. Otherwise both move back
 *    by half and exchange velocities on that axis. Only bodies that approach each other change velocity.
 *
 * All contacts in a pass use the same positions, and exact sums combine them, so the order of the bodies
 * in the array does not change any body's result.
 */
export function stepBodies<B extends Body>(
  bodies: readonly B[],
  options: PhysicsOptions = {},
): PhysicsStep<B> {
  if (!Array.isArray(bodies)) throw new RangeError("bodies must be an array.");
  if (options === null || typeof options !== "object") throw new RangeError("options must be an object.");
  const gravity = options.gravity === undefined ? 0 : value(options, "gravity", "options");
  const solidList = options.solids ?? [];
  if (!Array.isArray(solidList)) throw new RangeError("options.solids must be an array.");
  const solids = solidList.map((solid, index) => box(solid, `options.solids[${index}]`));
  const start = bodies.map((body, index) => {
    const path = `bodies[${index}]`;
    const item = box(body, path);
    item.v = [value(body, "vx", path), value(body, "vy", path)];
    return item;
  });
  const n = start.length;
  const items = start.map(item => ({ p: [...item.p], s: item.s, v: [...item.v] }) as Item);

  const startOverlap = new Set<number>();
  const overlapList: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = start[i] as Item;
      const b = start[j] as Item;
      if (overlapOn(a, b, 0) && overlapOn(a, b, 1)) {
        startOverlap.add(i * n + j);
        overlapList.push([i, j]);
      }
    }
  }

  for (const item of items) {
    item.v[1] += gravity;
    for (const k of axes) {
      const { position, blocked } = sweep(item, k, item.v[k], solids);
      item.p[k] = position;
      if (blocked) item.v[k] = 0;
    }
  }

  const collisions = new Map<number, Axis>();
  for (let pass = 0; pass < maxPasses; pass++) {
    const active: Active[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = items[i] as Item;
        const b = items[j] as Item;
        if (startOverlap.has(i * n + j) || !overlapOn(a, b, 0) || !overlapOn(a, b, 1)) continue;
        const was = [start[i], start[j]] as [Item, Item];
        const apart = axes.map(k => !overlapOn(was[0], was[1], k));
        const depth = (k: Axis) => Math.min(a.p[k] + a.s[k], b.p[k] + b.s[k]) - Math.max(a.p[k], b.p[k]);
        const axis: Axis = apart[0] && (!apart[1] || depth(0) < depth(1)) ? 0 : 1;
        const [near, far] = was[0].p[axis] < was[1].p[axis] ? [i, j] : [j, i];
        const nearItem = items[near] as Item;
        const farItem = items[far] as Item;
        active.push({ near, far, axis, depth: nearItem.p[axis] + nearItem.s[axis] - farItem.p[axis] });
      }
    }
    if (!active.length) break;

    // blocked[i][k][0] stops movement toward lower k. blocked[i][k][1] stops movement toward higher k.
    const blocked = items.map(item =>
      axes.map(k => [
        solids.some(solid => touchOn(solid, item, k) === -1),
        solids.some(solid => touchOn(item, solid, k) === -1),
      ]),
    );
    const links: { near: number; far: number; axis: Axis }[] = active.map(({ near, far, axis }) => ({
      near,
      far,
      axis,
    }));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (startOverlap.has(i * n + j)) continue;
        for (const k of axes) {
          const side = touchOn(items[i] as Item, items[j] as Item, k);
          if (side === -1) links.push({ near: i, far: j, axis: k });
          if (side === 1) links.push({ near: j, far: i, axis: k });
        }
      }
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const { near, far, axis } of links) {
        const low = blocked[near]?.[axis];
        const high = blocked[far]?.[axis];
        if (!low || !high) continue;
        if (high[1] && !low[1]) [low[1], changed] = [true, true];
        if (low[0] && !high[0]) [high[0], changed] = [true, true];
      }
    }

    const shift = items.map((): Pair2 => [0, 0]);
    const kick = items.map((): Pair2 => [0, 0]);
    for (const { near, far, axis, depth } of active) {
      const a = items[near] as Item;
      const b = items[far] as Item;
      const nearFree = !blocked[near]?.[axis]?.[0];
      const farFree = !blocked[far]?.[axis]?.[1];
      const half = Math.floor((depth * scale) / 2) / scale;
      const [back, ahead] =
        nearFree && !farFree ? [depth, 0] : farFree && !nearFree ? [0, depth] : [half, depth - half];
      (shift[near] as Pair2)[axis] -= back;
      (shift[far] as Pair2)[axis] += ahead;
      if (a.v[axis] > b.v[axis]) {
        if (nearFree || !farFree) (kick[near] as Pair2)[axis] += b.v[axis] - a.v[axis];
        if (farFree || !nearFree) (kick[far] as Pair2)[axis] += a.v[axis] - b.v[axis];
      }
      const key = pairKey(near, far, n);
      if (!collisions.has(key)) collisions.set(key, axis);
    }
    items.forEach((item, index) => {
      for (const k of axes) {
        item.v[k] += (kick[index] as Pair2)[k];
        const delta = (shift[index] as Pair2)[k];
        if (!delta) continue;
        const { position, blocked: stopped } = sweep(item, k, delta, solids);
        item.p[k] = position;
        if (stopped && Math.sign(item.v[k]) === Math.sign(delta)) item.v[k] = 0;
      }
    });
  }

  const touching = items.map((item, i) => {
    const others = [...solids, ...items.filter((_, j) => j !== i && !startOverlap.has(pairKey(i, j, n)))];
    const sides = (k: Axis, side: -1 | 1) => others.some(other => touchOn(item, other, k) === side);
    return { left: sides(0, 1), right: sides(0, -1), top: sides(1, 1), bottom: sides(1, -1) };
  });

  const results = bodies.map((body, index) => {
    const item = items[index] as Item;
    for (const number of [...item.p, ...item.v]) {
      if (Math.abs(number) > physicsLimit) {
        throw new RangeError(`bodies[${index}] left the range of ±${physicsLimit}. Reset or remove it.`);
      }
    }
    return { ...body, x: item.p[0] + 0, y: item.p[1] + 0, vx: item.v[0] + 0, vy: item.v[1] + 0 };
  });
  const contacts = [...collisions]
    .sort(([a], [b]) => a - b)
    .map(([key, axis]) => ({ first: Math.floor(key / n), second: key % n, axis: axisNames[axis] }));
  return { bodies: results, touching, contacts, overlaps: overlapList };
}
