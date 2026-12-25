import { aim } from "./aim.ts";
import type { Move, Pose, View } from "./game.ts";

/** A repeatable number from 0 to 1. A bot has no memory, so a playtest can repeat a match. */
function chance(seed: number, time: number) {
  let n = Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(time + 1, 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
  return ((n ^ (n >>> 15)) >>> 0) / 2 ** 32;
}

const ways = Array.from({ length: 8 }, (_, i) => ({
  x: Math.round(Math.cos((i * Math.PI) / 4)) + 0,
  z: Math.round(Math.sin((i * Math.PI) / 4)) + 0,
}));

/**
 * Play like a person who is not perfect: walk to the range of a throw, change the side at times, see most balls
 * and step aside. In solo play the nearest lantern is the target.
 */
export function courier(slot: number, seed = 0) {
  const luck = seed * 2 + slot;
  return (view: View, tick: number): Move | null => {
    const me = view.players[slot];
    const rival = view.players[1 - slot];
    if (!me || !rival || view.startIn || view.restIn) return { x: 0, z: 0, jump: 0, throw: 0 };
    const distance = (to: Pose) => Math.hypot(to.x - me.x, to.z - me.z);
    const targets = view.solo ? view.lit.flatMap(i => view.crates[i] ?? []) : [rival];
    const target = targets.reduce((a, b) => (distance(b) < distance(a) ? b : a), targets[0] ?? rival);
    const [dx, dz, gap] = [target.x - me.x, target.z - me.z, distance(target)];

    const threat = view.balls.find(
      (ball, i) => ball.live === 1 - slot && distance(ball) < 4 && chance(luck + i, tick >> 4) < 0.6,
    );
    const mood = chance(luck, Math.floor(tick / 14));
    const side = mood < 0.5 ? 1 : -1;
    const attack = chance(luck + 7, tick >> 3) < 0.5 && gap > (view.solo ? 3 : 1);
    const near = view.solo ? 3 : 5;
    let best = { x: 0, z: 0, value: -Infinity };
    for (const { x, z } of ways) {
      const length = Math.hypot(x, z);
      const [ux, uz] = [x / length, z / length];
      const along = (ux * dx + uz * dz) / gap;
      const across = (ux * dz - uz * dx) / gap;
      // A courier has to walk to the target to face it, so step back between two throws.
      let value = gap > 6 || attack ? along : gap < near ? -along : 0.2 * along;
      value += side * across * (mood > 0.3 && mood < 0.7 ? 0.9 : 0.3);
      if (threat) {
        const [bx, bz] = [threat.x - me.x, threat.z - me.z];
        value += (2 * Math.abs(ux * bz - uz * bx)) / Math.hypot(bx, bz);
      }
      // Do not walk into the edge of the yard.
      if (Math.abs(me.x + ux * 1.2) > 8.5 || Math.abs(me.z + uz * 1.2) > 5.5) value -= 2;
      if (value > best.value) best = { x, z, value };
    }
    const length = Math.hypot(best.x, best.z);
    const ahead = { ...me, dx: best.x / length, dz: best.z / length };
    const blocked = view.crates.some(crate => {
      const [x, z] = [crate.x - me.x, crate.z - me.z];
      return Math.hypot(x, z) < 1.7 && x * ahead.dx + z * ahead.dz > 0.7;
    });
    const jump = blocked && chance(luck, tick >> 3) < 0.4;
    const throws = aim(ahead, [target]).target === 0 && chance(luck + 99, Math.floor(tick / 10)) < 0.6;
    return { x: best.x, z: best.z, jump: jump ? tick + 1 : 0, throw: throws ? tick + 1 : 0 };
  };
}
