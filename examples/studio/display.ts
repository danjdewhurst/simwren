import type { Snapshot } from "../../src/game.ts";
import type { Point } from "../../src/world3d.ts";
import type { State } from "./game.ts";

type Frame = Snapshot<State & { visit?: string }> & { epoch?: unknown };

/**
 * Tell a new match, level, retry or seat change from play. The view has no reset counter without panels, a quest or a
 * calendar, so also look for progress that returns and for a move that the rules cannot make in the ticks between.
 */
export function newStart(before: Frame, after: Frame) {
  const [from, to] = [before.state, after.state];
  const ticks = (after.tick ?? 0) - (before.tick ?? 0);
  const far = (a: Point, b: Point, limit: number, y = 0) =>
    Math.hypot(b.x - a.x, y, b.z - a.z) > limit * Math.max(1, ticks) + 1e-6;
  return (
    ticks < 0 ||
    before.epoch !== after.epoch ||
    before.slot !== after.slot ||
    before.connected.length !== after.connected.length ||
    before.connected.some((seat, i) => seat !== after.connected[i]) ||
    from.visit !== to.visit ||
    from.checkpoint?.level !== to.checkpoint?.level ||
    (!!from.checkpoint?.unlocked && !to.checkpoint?.unlocked) ||
    (from.environment?.tick ?? 0) > (to.environment?.tick ?? 0) ||
    from.players.length !== to.players.length ||
    from.objects.length !== to.objects.length ||
    from.collected.some((taken, i) => taken && !to.collected[i]) ||
    from.joined.some((joined, i) => joined && !to.joined[i]) ||
    // A player walks up to 0.25 m in a tick and can drop off any ledge. The NPC takes that step on both axes.
    from.players.some((player, i) => far(player, to.players[i] ?? player, 0.25)) ||
    (!!from.npc && !!to.npc && far(from.npc, to.npc, 0.25 * Math.SQRT2)) ||
    from.objects.some((a, i) => {
      const b = to.objects[i] ?? a;
      if (a.broken && !b.broken) return true;
      // A hinge has a turn speed after its first tick and keeps it until it breaks.
      if (a.omega !== undefined || b.omega !== undefined) return b.omega === undefined && !b.broken;
      // Two players can push a body 0.5 m in a tick. Add the distance that its own speed covers.
      return far(a, b, 0.5 + Math.hypot(a.vx ?? 0, a.vy, a.vz ?? 0) * 0.05, b.y - a.y);
    })
  );
}

/** Smooth the drawn world between two snapshots. Lift and riders share one formula, so feet stay on the deck. */
export function blend(from: State, to: State, t: number): State {
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const between = (a: Point, b: Point) => ({ x: lerp(a.x, b.x), y: lerp(a.y, b.y), z: lerp(a.z, b.z) });
  return {
    // Gems, doors and lamps change when the drawn explorer arrives, not one tick earlier.
    ...from,
    ...(from.npc && to.npc ? { npc: { ...from.npc, ...between(from.npc, to.npc) } } : {}),
    players: from.players.map((player, i) => between(player, to.players[i] ?? player)),
    objects: from.objects.map((object, i) => {
      const next = to.objects[i] ?? object;
      return {
        ...object,
        ...between(object, next),
        yaw: lerp(object.yaw ?? 0, next.yaw ?? 0),
        rollX: lerp(object.rollX ?? 0, next.rollX ?? 0),
        rollZ: lerp(object.rollZ ?? 0, next.rollZ ?? 0),
      };
    }),
    ...(from.debris ? { debris: from.debris.map(chip => ({ ...chip, age: chip.age + t })) } : {}),
  };
}

const pose = ["x", "y", "z", "yaw", "rollX", "rollZ", "broken", "active", "pressed"] as const;

/** Compare only what the viewport draws. Clocks and rule variables change while the picture stays the same. */
export function samePicture(a: State, b: State) {
  const same = (p?: Point, q?: Point) => p?.x === q?.x && p?.y === q?.y && p?.z === q?.z;
  const [sky, next] = [a.environment, b.environment];
  return (
    a === b ||
    (a.checkpoint?.level === b.checkpoint?.level &&
      sky?.phase === next?.phase &&
      sky?.weather === next?.weather &&
      sky?.season === next?.season &&
      sky?.wind.west === next?.wind.west &&
      sky?.wind.east === next?.wind.east &&
      // Fragments fly until the last one goes.
      !a.debris?.length &&
      !b.debris?.length &&
      same(a.npc, b.npc) &&
      a.players.length === b.players.length &&
      a.players.every((player, i) => same(player, b.players[i])) &&
      a.collected.every((taken, i) => taken === b.collected[i]) &&
      a.objects.every((object, i) => pose.every(key => (object[key] || 0) === (b.objects[i]?.[key] || 0))))
  );
}

/** Directions are in radians about the vertical axis. Zero looks along +Z. */
export type Gait = { yaw: number; heading: number; phase: number; pace: number };

/** Turn toward the drawn step by the shortest arc and swing the boots with the distance. Keep the direction at rest. */
export function walk(gait: Gait, dx: number, dz: number, seconds: number, still = false): Gait {
  const distance = Math.hypot(dx, dz);
  const moves = distance > 1e-4;
  const heading = moves ? Math.atan2(dx, dz) : gait.heading;
  const arc = Math.atan2(Math.sin(heading - gait.yaw), Math.cos(heading - gait.yaw));
  if (still) return { yaw: heading, heading, phase: 0, pace: 0 };
  const share = 1 - Math.exp(-14 * seconds);
  const pace = gait.pace + ((moves ? 1 : 0) - gait.pace) * share;
  const rests = !moves && pace < 0.02;
  return {
    yaw: Math.abs(arc) < 0.01 ? heading : gait.yaw + arc * share,
    heading,
    phase: rests ? 0 : gait.phase + (moves ? distance * 4 : 0),
    pace: rests ? 0 : pace,
  };
}
