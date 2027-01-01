import type { Game } from "./game.ts";
import type { Point } from "./world3d.ts";

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export type Weapon = {
  cooldown: number;
  damage: number;
  range: number;
  mask: number;
} & ({ kind: "hitscan" } | { kind: "melee"; radius: number } | { kind: "projectile"; speed: number });

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Collider {
  center: Point;
  half: Point;
  layer: number;
}
/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Fighter extends Collider {
  /** Change on every reuse of a slot when rewind is enabled. */
  generation?: number;
  health: number;
  weapon: Weapon;
}
/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Fire {
  tick: number;
  aim: Point;
  renderTick?: number;
}
interface Shot {
  owner: number;
  origin: Point;
  direction: Point;
  weapon: Weapon;
  age: number;
}
interface Pose {
  center: Point;
  generation: number;
}
interface HistoryFrame {
  tick: number;
  poses: (Pose | null)[];
}
/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface CombatState {
  history?: HistoryFrame[];

  tick: number;
  fighters: (Fighter & { lastFire: number; readyAt: number; rewindDelay?: number })[];
  cover: Collider[];
  projectiles: Shot[];
  hits: { owner: number; target: number; damage: number; kind: Weapon["kind"] }[];
}

const axes = ["x", "y", "z"] as const;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function accepts(value: unknown, rewind = false): value is Fire {
  if (
    !record(value) ||
    !Number.isSafeInteger(value.tick) ||
    (rewind && Object.hasOwn(value, "renderTick")
      ? Object.keys(value).length !== 3 ||
        typeof value.renderTick !== "number" ||
        !Number.isFinite(value.renderTick) ||
        value.renderTick < 0 ||
        value.renderTick > Number(value.tick)
      : Object.keys(value).length !== 2) ||
    Number(value.tick) < 0
  )
    return false;
  const aim = value.aim;
  if (!record(aim) || Object.keys(aim).length !== 3) return false;
  return (
    axes.every(k => typeof aim[k] === "number" && Math.abs(aim[k]) <= 1) &&
    Math.hypot(Number(aim.x), Number(aim.y), Number(aim.z)) >= 1e-6
  );
}

// Intersect the shot segment with all three slabs. Expand each face by the radius for a box melee sweep.
function distance(shot: Shot, box: Collider, start: number, end: number, radius = 0) {
  if (!(shot.weapon.mask & box.layer)) return Infinity;
  let near = start,
    far = end;
  for (const k of axes) {
    const origin = shot.origin[k];
    // Coincident faces must compare equally even when the box sizes differ.
    const lo = box.center[k] - box.half[k] - radius;
    const hi = box.center[k] + box.half[k] + radius;
    const d = shot.direction[k];
    if (d === 0) {
      if (lo > origin || hi < origin) return Infinity;
      continue;
    }
    const entry = d > 0 ? lo : hi;
    const exit = d > 0 ? hi : lo;
    let a = (entry - origin) / d;
    let b = (exit - origin) / d;
    // Subtracting a nonzero origin can round a face beyond a coincident endpoint.
    if (a > end && origin + d * end === entry) a = end;
    if (b < start && origin + d * start === exit) b = start;
    near = Math.max(near, a);
    far = Math.min(far, b);
    if (near > far) return Infinity;
  }
  return near;
}

// The cube can touch a wall, a floor or a fighter behind the attacker before it moves.
// So test the line from the attacker to the point where the cube first touches the target.
function reaches(shot: Shot, box: Collider, hit: number, cover: readonly Collider[]) {
  const { origin, direction } = shot;
  const reach = (k: keyof Point) =>
    Math.min(
      Math.max(origin[k] + direction[k] * hit, box.center[k] - box.half[k]),
      box.center[k] + box.half[k],
    ) - origin[k];
  const line = { ...shot, direction: { x: reach("x"), y: reach("y"), z: reach("z") } };
  const inside = axes.every(k => line.direction[k] === 0);
  const ahead = axes.reduce((sum, k) => sum + line.direction[k] * direction[k], 0);
  return (inside || ahead > 1e-9) && cover.every(c => distance(line, c, 0, 1) === Infinity);
}

function lifetime(range: number, speed: number) {
  return Math.max(1, Math.ceil(range / speed));
}

function positive(n: number) {
  return Number.isFinite(n) && n > 0;
}
function bits(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 0xffffffff;
}

function historicalCenter(state: CombatState, slot: number, tick: number): Point | undefined {
  const fighter = state.fighters[slot];
  if (!fighter) return;
  function sample(at: number) {
    if (at === state.tick) return fighter?.center;

    const frame = state.history?.[state.history.length - (state.tick - at)];
    const pose = frame?.poses[slot];
    if (frame?.tick === at && pose && pose.generation === (fighter?.generation ?? 0)) return pose.center;
  }
  const a = sample(Math.floor(tick)),
    b = sample(Math.ceil(tick));
  if (!a || !b) return;
  const t = tick - Math.floor(tick);
  const blend = (k: keyof Point) => {
    const delta = b[k] - a[k];
    return Number.isFinite(delta) ? a[k] + delta * t : a[k] * (1 - t) + b[k] * t;
  };
  return { x: blend("x"), y: blend("y"), z: blend("z") };
}

/** @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules. */
export function createCombat(options: {
  fighters: readonly Fighter[];
  cover?: readonly Collider[];
  tickMs: number;
  maxDelay?: number;
  rewindMs?: number;
}): Game<CombatState, Fire> {
  const { tickMs, maxDelay = 0, rewindMs = 0 } = options;
  if (!Number.isSafeInteger(rewindMs) || rewindMs < 0 || rewindMs > 250)
    throw new RangeError("Use 0–250 whole milliseconds of rewind");
  const windowTicks = rewindMs / tickMs;
  const valid = (value: unknown): value is Fire => accepts(value, rewindMs > 0);
  const fighters = structuredClone([...options.fighters]);
  const cover = structuredClone([...(options.cover ?? [])]);
  if (
    !fighters.length ||
    !Number.isSafeInteger(tickMs) ||
    tickMs < 1 ||
    !Number.isSafeInteger(maxDelay) ||
    maxDelay < 0
  )
    throw new RangeError("Combat needs fighters, positive integer tickMs and nonnegative integer maxDelay");
  for (const [index, box] of [...fighters, ...cover].entries()) {
    if (!bits(box.layer) || !axes.every(k => Number.isFinite(box.center[k]) && positive(box.half[k])))
      throw new RangeError(`Invalid combat collider ${index}: check layer, center and half extents`);
  }
  for (const box of [...fighters, ...cover]) {
    for (const k of axes) box.center[k] += 0;
  }
  let capacity = 0;
  for (const [slot, { health, weapon: w }] of fighters.entries()) {
    const fighter = fighters[slot];
    if (fighter) {
      // A caller may start a fresh match from another match's fighter list.
      Reflect.deleteProperty(fighter, "rewindDelay");
      if (fighter.generation === undefined) Reflect.deleteProperty(fighter, "generation");
      else {
        if (!Number.isSafeInteger(fighter.generation)) throw new RangeError("Use a safe integer generation");
        fighter.generation += 0;
      }
    }
    if (
      !Number.isSafeInteger(health) ||
      !positive(health) ||
      !Number.isSafeInteger(w.damage) ||
      !positive(w.damage) ||
      !positive(w.range) ||
      !bits(w.mask) ||
      !Number.isSafeInteger(w.cooldown) ||
      w.cooldown < 1 ||
      !(
        w.kind === "hitscan" ||
        (w.kind === "melee" && positive(w.radius)) ||
        (w.kind === "projectile" && positive(w.speed) && Number.isSafeInteger(lifetime(w.range, w.speed)))
      )
    )
      throw new RangeError(`Invalid health or weapon at slot ${slot}`);
    if (w.kind === "projectile") {
      capacity += Math.ceil(lifetime(w.range, w.speed) / w.cooldown);
      if (capacity > 256) throw new RangeError("Combat permits up to 256 concurrent projectiles");
    }
  }

  function legal(state: CombatState, slot: number, input: Fire) {
    const fighter = state.fighters[slot];
    const elapsed = state.tick * tickMs;
    const oldest = Number.isSafeInteger(elapsed) ? (elapsed - rewindMs) / tickMs : state.tick - windowTicks;
    return (
      !!fighter &&
      fighter.health > 0 &&
      (input.renderTick === undefined ||
        (rewindMs > 0 && fighter.weapon.kind === "hitscan" && input.renderTick >= oldest)) &&
      fighter.readyAt <= state.tick &&
      input.tick > fighter.lastFire &&
      input.tick <= state.tick &&
      state.tick - input.tick <= maxDelay
    );
  }

  return {
    slots: fighters.length,
    tickMs,
    inputPolicy: "first",
    initial: () => ({
      tick: 0,
      fighters: structuredClone(fighters).map(f => ({ ...f, lastFire: -1, readyAt: 0 })),
      cover: structuredClone(cover),
      projectiles: [],
      hits: [],
    }),
    accepts: valid,
    normalizeInput({ tick, aim, renderTick }) {
      return {
        ...(renderTick === undefined ? {} : { renderTick: renderTick + 0 }),
        tick: tick + 0,
        aim: { x: aim.x + 0, y: aim.y + 0, z: aim.z + 0 },
      };
    },
    legal,
    step(state, inputs) {
      const next: CombatState = {
        ...state,
        tick: state.tick + 1,
        fighters: state.fighters.map(f => ({ ...f })),
        projectiles: [],
        hits: [],
      };
      if (rewindMs) {
        const history = state.history ?? [];
        next.history = [
          ...history.slice(Math.max(0, history.length + 1 - Math.ceil(windowTicks))),
          {
            tick: state.tick,
            poses: state.fighters.map(f =>
              f.health > 0 ? { center: { ...f.center }, generation: f.generation ?? 0 } : null,
            ),
          },
        ];
      }
      const shots = [...state.projectiles];
      for (const [owner, input] of inputs.entries()) {
        if (input === null) continue;
        const f = next.fighters[owner];
        if (!f || !valid(input) || !legal(state, owner, input))
          throw new RangeError(`Illegal fire at slot ${owner}`);
        if (rewindMs && f.weapon.kind === "hitscan") {
          const delay = state.tick - (input.renderTick ?? state.tick);
          const previous = f.rewindDelay ?? delay;
          f.rewindDelay = Math.min(
            windowTicks,
            state.tick,
            Math.max(0, previous - 0.5, Math.min(previous + 0.5, delay)),
          );
        }
        f.lastFire = input.tick + 0;
        f.readyAt = state.tick + f.weapon.cooldown;
        const { x, y, z } = input.aim;
        const norm = Math.hypot(x, y, z);
        shots.push({
          owner,
          origin: { ...f.center },
          direction: { x: x / norm + 0, y: y / norm + 0, z: z / norm + 0 },
          weapon: { ...f.weapon },
          age: 0,
        });
      }

      // Read collisions from the original frame so lethal hits cannot cancel a simultaneous attack.
      for (const shot of shots) {
        const { weapon, owner, age } = shot;
        // Compute travel from the launch tick to avoid an extra tick after fractional speeds.
        const speed = weapon.kind === "projectile" ? weapon.speed : weapon.range;
        const final = age + 1 >= lifetime(weapon.range, speed);
        const end = final ? weapon.range : Math.min(weapon.range, (age + 1) * speed);
        const start = age * speed;
        let nearest = Infinity,
          target = -1;
        const radius = weapon.kind === "melee" ? weapon.radius : 0;
        if (!radius)
          for (const box of state.cover) nearest = Math.min(nearest, distance(shot, box, start, end));
        for (const [slot, f] of state.fighters.entries()) {
          if (slot === owner || f.health <= 0) continue;
          const delay = weapon.kind === "hitscan" && rewindMs ? next.fighters[owner]?.rewindDelay : undefined;
          const center = delay ? historicalCenter(state, slot, state.tick - delay) : f.center;
          if (!center) continue;
          const hit = distance(shot, { ...f, center }, start, end, radius);
          if (hit < nearest && (!radius || reaches(shot, f, hit, state.cover))) {
            nearest = hit;
            target = slot;
          }
        }
        const victim = next.fighters[target];
        if (victim) {
          victim.health = Math.max(0, victim.health - weapon.damage);
          next.hits.push({ owner, target, damage: weapon.damage, kind: weapon.kind });
        } else if (nearest === Infinity && !final && end < weapon.range) {
          next.projectiles.push({ ...shot, age: age + 1 });
        }
      }
      return next;
    },
  };
}
