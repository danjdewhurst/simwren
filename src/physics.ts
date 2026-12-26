import { projectInterest } from "./game.ts";

export { atan2, cos, sin } from "./trig.ts";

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
  /** Shallow copies in input order. Other fields keep their values, and nested objects stay shared. */
  bodies: B[];
  /** One entry per body, in input order. */
  touching: Sides[];
  /** Body pairs that pressed against each other during this step, by first then second index. A body
   *  that rests on another body appears each tick, because gravity moves it into its support. */
  contacts: BodyContact[];
  /** Body pairs that already overlapped before the step. The step does not separate them. No other
   *  pair overlaps after the step. */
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

/** Round a finite number to the nearest multiple of `physicsUnit`. Halves round up. */
export function snap(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError("Cannot snap a value that is not a finite number.");
  }
  const result = Math.round(value * scale) / scale + 0;
  if (!(Math.abs(result) <= physicsLimit)) {
    throw new RangeError(`Cannot snap ${value}. Keep values within ±${physicsLimit}.`);
  }
  return result;
}

/** True when two boxes share interior area. Boxes that only share an edge do not overlap. */
export function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function value(source: unknown, key: string, list: string, index?: number, positive = false): number {
  const number =
    source !== null && typeof source === "object" ? (source as Record<string, unknown>)[key] : undefined;
  if (typeof number === "number" && Number.isInteger(number * scale) && Math.abs(number) <= physicsLimit) {
    if (!positive || number > 0) return number + 0;
  }
  const at = `${list}${index === undefined ? "" : `[${index}]`}.${key}`;
  if (typeof number !== "number" || !Number.isFinite(number)) {
    throw new RangeError(`${at} must be a finite number.`);
  }
  if (positive && number <= 0) throw new RangeError(`${at} must be greater than 0.`);
  if (Math.abs(number) > physicsLimit) {
    throw new RangeError(`${at} must stay within ±${physicsLimit}.`);
  }
  throw new RangeError(`${at} must be a multiple of 1/1024. Round it with snap().`);
}

function box(source: unknown, list: string, index: number): Item {
  return {
    p: [value(source, "x", list, index), value(source, "y", list, index)],
    s: [value(source, "width", list, index, true), value(source, "height", list, index, true)],
    v: [0, 0],
  };
}

function pairKey(i: number, j: number, n: number) {
  return Math.min(i, j) * n + Math.max(i, j);
}

function overlapOn(a: Item, b: Item, k: Axis) {
  return a.p[k] < b.p[k] + b.s[k] && b.p[k] < a.p[k] + a.s[k];
}

/** Which box sits on the negative side of the other along an axis, if they share an edge there. */
function touchOn(a: Item, b: Item, k: Axis): -1 | 0 | 1 {
  if (!overlapOn(a, b, k === 0 ? 1 : 0)) return 0;
  if (a.p[k] + a.s[k] === b.p[k]) return -1;
  if (b.p[k] + b.s[k] === a.p[k]) return 1;
  return 0;
}

/** Move bodies with free space toward their wanted positions. See the proof in `moveAxis`. */
function settle(
  start: readonly number[],
  wanted: readonly number[],
  order: readonly number[],
  before: readonly (readonly number[])[],
  after: readonly (readonly number[])[],
  size: readonly number[],
  low: readonly number[],
  high: readonly number[],
) {
  const to = start.slice();
  const short = start.map((position, i) => position < (wanted[i] as number));
  const past = start.map((position, i) => position > (wanted[i] as number));
  for (let index = order.length - 1; index >= 0; index--) {
    const i = order[index] as number;
    if (!short[i]) continue;
    let position = Math.min(wanted[i] as number, high[i] as number);
    for (const j of after[i] as number[])
      position = Math.min(position, (to[j] as number) - (size[i] as number));
    to[i] = position;
  }
  for (const i of order) {
    if (!past[i]) continue;
    let position = Math.max(wanted[i] as number, low[i] as number);
    for (const j of before[i] as number[])
      position = Math.max(position, (to[j] as number) + (size[j] as number));
    to[i] = position;
  }
  return to;
}

/**
 * Move every body along one axis, then put back each body that overlaps a body it did not overlap before.
 *
 * Bodies that overlap on the other axis form ordered pairs: `near` sits before `far` on this axis. Each pair
 * requires `far >= near + size`. Solids give each body a lowest and highest position. The current positions
 * meet every requirement, so a solution always exists. Each pass visits the bodies once in position order,
 * so every near body comes before its far bodies. Two pairs of passes find two solutions: one pushes bodies
 * forward first, the other pushes them back first. Their mean, rounded up to the grid, also meets every
 * requirement and splits a pair's overlap in half. Two last passes then let bodies with free space finish
 * their moves (see `settle`). So each axis runs a fixed number of ordered passes, whatever the row length.
 */
function moveAxis(
  items: Item[],
  k: Axis,
  solids: readonly Item[],
  skip: Set<number>,
  found: Map<number, Axis>,
) {
  const n = items.length;
  const o: Axis = k === 0 ? 1 : 0;
  const low = items.map(() => Number.NEGATIVE_INFINITY);
  const high = items.map(() => Number.POSITIVE_INFINITY);
  // The move stops at solids, like a swept check. The velocity check below stops a body that ends at its solid.
  // A body between the mover and the solid can stop the mover first, and then the mover keeps its velocity.
  const wanted = items.map((item, i) => {
    for (const solid of solids) {
      if (!overlapOn(item, solid, o)) continue;
      if (solid.p[k] + solid.s[k] <= item.p[k]) low[i] = Math.max(low[i] as number, solid.p[k] + solid.s[k]);
      if (solid.p[k] >= item.p[k] + item.s[k]) high[i] = Math.min(high[i] as number, solid.p[k] - item.s[k]);
    }
    return Math.min(Math.max(item.p[k] + item.v[k], low[i] as number), high[i] as number);
  });

  const pairs: Pair2[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = items[i] as Item;
      const b = items[j] as Item;
      if (skip.has(i * n + j) || !overlapOn(a, b, o) || overlapOn(a, b, k)) continue;
      pairs.push(a.p[k] < b.p[k] ? [i, j] : [j, i]);
    }
  }
  // Without pairs the passes below change nothing, so each body ends where its solids let it go.
  if (!pairs.length) {
    items.forEach((item, i) => {
      const end = wanted[i] as number;
      item.p[k] = end;
      if (item.v[k] > 0 ? end === high[i] : end === low[i]) item.v[k] = 0;
    });
    return;
  }

  const size = items.map(item => item.s[k]);
  const before: number[][] = items.map(() => []);
  const after: number[][] = items.map(() => []);
  for (const [near, far] of pairs) {
    (after[near] as number[]).push(far);
    (before[far] as number[]).push(near);
  }
  // Each pair's near body comes first. Bodies at equal positions form no pair, so their order has no effect.
  const order = items.map((_, i) => i).sort((a, b) => (items[a] as Item).p[k] - (items[b] as Item).p[k]);
  const forward = (from: readonly number[]) => {
    const to = from.slice();
    for (const i of order) {
      let position = Math.max(to[i] as number, low[i] as number);
      for (const j of before[i] as number[])
        position = Math.max(position, (to[j] as number) + (size[j] as number));
      to[i] = position;
    }
    return to;
  };
  const backward = (from: readonly number[]) => {
    const to = from.slice();
    for (let index = n - 1; index >= 0; index--) {
      const i = order[index] as number;
      let position = Math.min(to[i] as number, high[i] as number);
      for (const j of after[i] as number[])
        position = Math.min(position, (to[j] as number) - (size[i] as number));
      to[i] = position;
    }
    return to;
  };

  const pushed = backward(forward(wanted));
  const pulled = forward(backward(wanted));
  const mean = pushed.map(
    (position, i) => Math.ceil((position + (pulled[i] as number)) * (scale / 2)) / scale,
  );
  /*
   * The mean can put a body short of its move, or past it, with free space on that side. Two last passes
   * move such bodies toward `wanted` into that space. The first pass visits far bodies first and moves each
   * body that is short of its move forward, to the lowest of `wanted`, `high` and each far body's new position
   * minus its size. The second pass visits near bodies first and moves each body that is past its move back,
   * to the highest of `wanted`, `low` and each near body's new end.
   *
   * Proof sketch. The mean meets every requirement. The first pass moves bodies only forward, so each
   * requirement to a near body stays true. Each new position meets `high` and its far bodies by its bound, and
   * the bound is at least the start position because far bodies only move forward. The second pass moves only
   * bodies past their move, which the first pass left in place. So the first pass bounded each near body of
   * such a body by its start position, and the second bound is at most the start position. The second pass
   * moves bodies only back and meets `low` and its near bodies by its bound, the mirror image of the first.
   * The passes use only the pair graph and the position order. Bodies at equal positions form no pair, so the
   * index order of the bodies has no effect. Each value is a minimum or maximum of exact grid sums.
   *
   * After the passes, a body short of its move touches a far body, and a body past its move touches a near
   * body. The second pass cannot open such a contact, because the near body's end bounds the far body.
   */
  const result = settle(mean, wanted, order, before, after, size, low, high);
  // A body at its lowest or highest possible position touches a solid through a row of touching bodies.
  const lowest = forward(low);
  const highest = backward(high);

  const velocity = items.map(item => item.v[k]);
  items.forEach((_, i) => {
    if ((velocity[i] as number) > 0 && result[i] === highest[i]) velocity[i] = 0;
    if ((velocity[i] as number) < 0 && result[i] === lowest[i]) velocity[i] = 0;
  });
  const fromNear = items.map(() => Number.NEGATIVE_INFINITY);
  const fromFar = items.map(() => Number.POSITIVE_INFINITY);
  for (const [near, far] of pairs) {
    const touch = (result[near] as number) + (size[near] as number) === result[far];
    const moved = result[near] !== wanted[near] || result[far] !== wanted[far];
    if (!touch || !moved) continue;
    const key = pairKey(near, far, n);
    if (!found.has(key)) found.set(key, k);
    const a = velocity[near] as number;
    const b = velocity[far] as number;
    if (a <= b) continue;
    // A held body keeps its velocity, and the free body takes it.
    const nearHeld = result[near] === lowest[near];
    const farHeld = result[far] === highest[far];
    if (!nearHeld || farHeld) fromFar[near] = Math.min(fromFar[near] as number, b);
    if (!farHeld || nearHeld) fromNear[far] = Math.max(fromNear[far] as number, a);
  }
  items.forEach((item, i) => {
    let speed = velocity[i] as number;
    const own = speed;
    if (fromNear[i] !== Number.NEGATIVE_INFINITY) speed += (fromNear[i] as number) - own;
    if (fromFar[i] !== Number.POSITIVE_INFINITY) speed += (fromFar[i] as number) - own;
    item.p[k] = result[i] as number;
    item.v[k] = speed;
  });
}

/**
 * Advance bodies by one fixed tick. The function returns fresh bodies and leaves its inputs unchanged.
 *
 * 1. Gravity adds to `vy`.
 * 2. All bodies move along x together, then along y. Solids limit each move to their edge. A body that
 *    ends at a solid loses its velocity on that axis.
 * 3. After each axis, bodies that overlap, but did not overlap before the step, separate along that axis.
 *    No such overlap remains. See `moveAxis` for the method.
 * 4. A body pressed against a solid, directly or through a row of touching bodies, holds its place and
 *    loses its velocity toward that solid. Other bodies that press together exchange velocities on that
 *    axis. Each body takes at most one velocity from each side.
 *
 * Every rule uses the positions before each axis and exact sums, so the order of the bodies and solids
 * in the arrays does not change any body's result.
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
  const solids = solidList.map((solid, index) => box(solid, "options.solids", index));
  const items = bodies.map((body, index) => {
    const item = box(body, "bodies", index);
    item.v = [value(body, "vx", "bodies", index), value(body, "vy", "bodies", index)];
    return item;
  });
  const n = items.length;

  const startOverlap = new Set<number>();
  const overlapList: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = items[i] as Item;
      const b = items[j] as Item;
      if (overlapOn(a, b, 0) && overlapOn(a, b, 1)) {
        startOverlap.add(i * n + j);
        overlapList.push([i, j]);
      }
    }
  }

  for (const item of items) item.v[1] += gravity;
  const collisions = new Map<number, Axis>();
  for (const k of axes) moveAxis(items, k, solids, startOverlap, collisions);

  const touching = items.map((item, i) => {
    const sides = { left: false, right: false, top: false, bottom: false };
    const touch = (other: Item) => {
      const x = touchOn(item, other, 0);
      const y = touchOn(item, other, 1);
      if (x) sides[x < 0 ? "right" : "left"] = true;
      if (y) sides[y < 0 ? "bottom" : "top"] = true;
    };
    solids.forEach(touch);
    items.forEach((other, j) => {
      if (j !== i && !startOverlap.has(pairKey(i, j, n))) touch(other);
    });
    return sides;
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

type Point = { x: number; y: number };
function valid(p: Point) {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new RangeError("Expected finite coordinates");
}

// Index only the current player's projected points. IDs are local to this view.
export function spatial(cellSize: number) {
  if (!Number.isFinite(cellSize) || cellSize <= 0)
    throw new RangeError("Expected a positive finite cell size");
  const points = new Map<number, Point>();
  const buckets = new Map<string, Set<number>>();
  function cell(value: number) {
    const index = Math.floor(value / cellSize);
    if (!Number.isSafeInteger(index)) throw new RangeError("Cell index outside safe integer range");
    return index;
  }
  const key = (p: Point) => `${cell(p.x)},${cell(p.y)}`;
  function remove(id: number) {
    const old = points.get(id);
    if (!old) return;
    const k = key(old);
    const bucket = buckets.get(k);
    bucket?.delete(id);
    if (!bucket?.size) buckets.delete(k);
    points.delete(id);
  }
  function put(id: number, p: Point) {
    if (!Number.isSafeInteger(id)) throw new RangeError("Expected a safe integer ID");
    valid(p);
    const k = key(p);
    remove(id);
    const bucket = buckets.get(k) ?? new Set<number>();
    bucket.add(id);
    buckets.set(k, bucket);
    points.set(id, { x: p.x, y: p.y });
  }
  function query(min: Point, max: Point, match: (p: Point) => boolean = () => true) {
    valid(min);
    valid(max);
    if (min.x > max.x || min.y > max.y) throw new RangeError("Inverted bounds");
    const ids: number[] = [];
    // A finite radius can span cells beyond safe indexing. Stored cells remain safe.
    if (![min.x, min.y, max.x, max.y].every(v => Number.isSafeInteger(Math.floor(v / cellSize)))) {
      for (const id of points.keys()) collect(id);
      return ids.sort((a, b) => a - b);
    }
    const left = cell(min.x),
      right = cell(max.x),
      top = cell(min.y),
      bottom = cell(max.y);
    function collect(id: number) {
      const p = points.get(id);
      if (p && p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y && match(p)) ids.push(id);
    }
    if ((right - left + 1) * (bottom - top + 1) > points.size) {
      for (const id of points.keys()) collect(id);
    } else {
      for (let x = left; x <= right; x++)
        for (let y = top; y <= bottom; y++) buckets.get(`${x},${y}`)?.forEach(collect);
    }
    return ids.sort((a, b) => a - b);
  }
  function radius({ x, y }: Point, r: number) {
    if (!Number.isFinite(r) || r < 0) throw new RangeError("Expected a finite non-negative radius");
    valid({ x, y });
    const min = { x: Math.max(-Number.MAX_VALUE, x - r), y: Math.max(-Number.MAX_VALUE, y - r) };
    const max = { x: Math.min(Number.MAX_VALUE, x + r), y: Math.min(Number.MAX_VALUE, y + r) };
    const distance = { from: { x, y }, radius: r };
    return query(min, max, p => {
      const dx = x - p.x,
        dy = y - p.y;
      const square = dx * dx + dy * dy,
        limit = r * r;
      const scale = Math.max(square, limit);
      if (scale >= 2 ** -1022 && Math.abs(square - limit) > 16 * Number.EPSILON * scale)
        return square < limit;
      // Reuse the engine's exact binary64 comparison for boundary and extreme cases.
      return projectInterest([p], q => q, { distance }).length === 1;
    });
  }
  return { put, remove, bounds: (min: Point, max: Point) => query(min, max), radius };
}

const maxTileChecks = 1_048_576;
type Blocks = (x: number, y: number) => boolean;
function validate(...values: number[]) {
  if (!values.every(v => Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER / 2))
    throw new RangeError("Use finite map coordinates within half the safe integer range");
}

// Keep a positive clearance even when adding it would round back onto the tile edge.
function contact(edge: number, offset: number) {
  const result = edge + offset;
  if (Math.abs(result - edge) >= Math.abs(offset) * (1 - 1e-8)) return result;
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, result);
  bits.setBigUint64(0, bits.getBigUint64(0) + (Math.sign(result) === Math.sign(offset) ? 1n : -1n));
  return bits.getFloat64(0);
}

// Rounded steps can leave a tangent circle a few ulps inside a tile. A tile is one unit wide, so the slack never
// shrinks below the rounding of 1, not even beside the origin.
function contactRadius({ x, y }: Point, r: number) {
  return r - Math.min(r * 1e-8, 4 * Number.EPSILON * Math.max(Math.abs(x), Math.abs(y), r, 1));
}

// True if a circle wider than the diagonal of a tile can go straight to the end. The path is then nearest to a tile
// at one of its own ends or beside a corner of the tile.
function clear(start: Point, delta: Point, r: number, blocks: Blocks) {
  const end = { x: start.x + delta.x, y: start.y + delta.y };
  const left = Math.floor(Math.min(start.x, end.x) - r),
    right = Math.floor(Math.max(start.x, end.x) + r),
    top = Math.floor(Math.min(start.y, end.y) - r),
    bottom = Math.floor(Math.max(start.y, end.y) + r);
  if ((right - left + 1) * (bottom - top + 1) > maxTileChecks) return false;
  const tangent = Math.min(contactRadius(start, r), contactRadius(end, r));
  const square = delta.x * delta.x + delta.y * delta.y;
  for (let x = left; x <= right; x++)
    for (let y = top; y <= bottom; y++) {
      if (!blocks(x, y)) continue;
      const times = [0, 1];
      for (const i of [x, x + 1])
        for (const j of [y, y + 1]) times.push(((i - start.x) * delta.x + (j - start.y) * delta.y) / square);
      for (const time of times) {
        const t = Math.max(0, Math.min(1, time));
        const cx = start.x + delta.x * t,
          cy = start.y + delta.y * t;
        if (Math.hypot(Math.max(0, x - cx, cx - x - 1), Math.max(0, y - cy, cy - y - 1)) < tangent)
          return false;
      }
    }
  return true;
}

// Sweep each axis against the rounded expansion of every candidate unit square.
export function slide(start: Point, delta: Point, r: number, blocks: Blocks) {
  validate(start.x, start.y, delta.x, delta.y, r, start.x + delta.x, start.y + delta.y);
  if (r <= 0) throw new RangeError("Circle radius must be positive");
  // Return the new coordinate along the sweep and the settled coordinate across it.
  function sweep(a: number, across: number, move: number, vertical: boolean) {
    let b = across;
    const first = Math.floor(contact(Math.min(a, a + move), -r));
    const last = Math.floor(Math.max(a, a + move) + r);
    const from = Math.floor(contact(b, -r));
    const to = Math.floor(b + r);
    if ((last - first + 1) * (to - from + 1) > maxTileChecks)
      throw new RangeError("Sweep exceeds the tile budget");
    const tangent = contactRadius({ x: a, y: b }, r);
    // Settle it on that face before it slides. The overlap then cannot outgrow a later, smaller tolerance.
    for (let j = from; move && j <= to; j++) {
      if (Math.max(j - b, b - j - 1) < tangent) continue;
      const face = b < j ? contact(j, -r) : contact(j + 1, r);
      if (b < j ? b <= face : b >= face) continue;
      for (let i = first; i <= last; i++) {
        if (!(vertical ? blocks(j, i) : blocks(i, j))) continue;
        b = face;
        break;
      }
    }
    let end = a + move;
    for (let j = from; j <= to; j++) {
      // Compare against the same rounded contacts used by the other axis.
      if (b <= contact(j, -r) || b >= contact(j + 1, r)) continue;
      const gap = Math.max(0, j - b, b - j - 1);
      if (gap >= tangent) continue;
      const reach = gap === 0 ? r : Math.sqrt(r - gap) * Math.sqrt(r + gap);
      for (let i = first; i <= last; i++) {
        if (!(vertical ? blocks(j, i) : blocks(i, j))) continue;
        const low = contact(i, -reach),
          high = contact(i + 1, reach);
        if (a > low && a < high) {
          const along = Math.max(i - a, a - i - 1, 0);
          if (!along || Math.hypot(along, gap) < tangent) return null;
          if (a < i) end = Math.min(end, a);
          else end = Math.max(end, a);
        } else if (a <= low) end = Math.min(end, low);
        else end = Math.max(end, high);
      }
    }
    return { end, b };
  }
  const horizontal = sweep(start.x, start.y, delta.x, false);
  if (!horizontal) return { ...start };
  const { end: x, b: y } = horizontal;
  const vertical = sweep(y, x, delta.y, true);
  const end = vertical ? { x: vertical.b, y: vertical.end } : { x, y };
  // Between two diagonal tiles, a circle wider than the gap touches a corner on each side. Each corner blocks one
  // axis, but the way back is free. The circle comes to rest there over many moves, so compare the progress with the
  // request. A test for no progress would miss the last of those moves.
  const held = () => Math.hypot(end.x - start.x, end.y - start.y) < Math.hypot(delta.x, delta.y) / 2;
  if (r > Math.SQRT1_2 && delta.x && delta.y && held() && clear(start, delta, r, blocks))
    return { x: start.x + delta.x, y: start.y + delta.y };
  return end;
}

// Compare near-simultaneous crossings before any subtraction can round away a difference.
// Express each finite coordinate as an integer multiple of the smallest binary64 unit.
function crossingOrder(from: Point, to: Point, x: number, y: number) {
  const bits = new DataView(new ArrayBuffer(8));
  function units(value: number) {
    bits.setFloat64(0, Math.abs(value));
    const exponent = bits.getUint16(0) >> 4;
    const fraction = bits.getBigUint64(0) & ((1n << 52n) - 1n);
    const magnitude = exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    return value < 0 ? -magnitude : magnitude;
  }
  const fx = units(from.x),
    fy = units(from.y);
  const left = (units(x) - fx) * (units(to.y) - fy);
  const right = (units(y) - fy) * (units(to.x) - fx);
  const direction = to.x > from.x === to.y > from.y ? 1 : -1;
  return left === right ? 0 : left < right ? -direction : direction;
}

// Half-open cells. Simultaneous crossings enter the diagonal directly.
export function firstHit(from: Point, to: Point, blocks: Blocks) {
  validate(from.x, from.y, to.x, to.y);
  let x = Math.floor(from.x),
    y = Math.floor(from.y),
    t = 0;
  const endX = Math.floor(to.x),
    endY = Math.floor(to.y);
  if (1 + Math.abs(endX - x) + Math.abs(endY - y) > maxTileChecks)
    throw new RangeError("Ray exceeds the tile budget");
  const dx = to.x - from.x,
    dy = to.y - from.y;
  for (;;) {
    if (blocks(x, y)) return { x, y, t };
    if (x === endX && y === endY) return null;
    const tx = x === endX ? Infinity : (x + Number(dx > 0) - from.x) / dx;
    const ty = y === endY ? Infinity : (y + Number(dy > 0) - from.y) / dy;
    let order = tx - ty;
    if (Number.isFinite(order) && Math.abs(order) <= 8 * Number.EPSILON) {
      order = crossingOrder(from, to, x + Number(dx > 0), y + Number(dy > 0));
    }
    if (order <= 0) x += Math.sign(dx);
    if (order >= 0) y += Math.sign(dy);
    t = Math.max(0, order <= 0 ? tx : ty);
  }
}
