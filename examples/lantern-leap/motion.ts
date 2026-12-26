import { type Body, type Box, overlaps, stepBodies } from "../../src/physics.ts";

/** `presses` counts the jump presses of a player from 0 to 255, so a tap counts even after its release. */
export type Move = { x: -1 | 0 | 1; jump: boolean; presses: number };
export type Runner = Body & {
  /** The last command. It stays in force until the next one. */
  hold: Move;
  /** Ticks left in which a jump can start: full on the ground, then coyote time. */
  ground: number;
  /** Ticks left in which the last press can still start a jump. */
  buffer: number;
  /** True while a release makes the jump lower. A mushroom always gives its full height. */
  rising: boolean;
};
/** The parts of a level that move or stop a runner. A plank holds a runner only from above. */
export type Ground = {
  solids: readonly Box[];
  planks: readonly Box[];
  mushrooms: readonly Box[];
};

// World units and ticks of 50 ms. One tile is 16 units. Each value is a multiple of 1/1024.
export const size = { width: 10, height: 14 };
export const topSpeed = 5.5;
const speedUp = { ground: 1.375, air: 1 };
const slowDown = { ground: 1.75, air: 0.5 };
const jumpSpeed = 13;
const bounceSpeed = 18;
/** A released jump goes on at this speed at most. */
const cutSpeed = 5;
const gravity = { rise: 1.5, hang: 1, fall: 1.875 };
const fastestFall = 9;
/** A runner can jump for two ticks after an edge. A press counts for three ticks before a landing. */
export const groundTicks = 3;
export const bufferTicks = 4;

const toward = (value: number, goal: number, step: number) =>
  value < goal ? Math.min(goal, value + step) : Math.max(goal, value - step);
/** No runner moves farther than this in a tick, so other boxes cannot stop it. */
const reach = 24;

/** Move one runner for one tick. The room and the prediction in the browser use this function. */
export function run<R extends Runner>(level: Ground, runner: R, input: Move | null): R {
  const hold = input ?? runner.hold;
  let { vy, ground, rising } = runner;
  let buffer = hold.presses === runner.hold.presses ? Math.max(0, runner.buffer - 1) : bufferTicks;
  const rates = hold.x ? speedUp : slowDown;
  const vx = toward(runner.vx, hold.x * topSpeed, ground === groundTicks ? rates.ground : rates.air);
  if (buffer && ground) {
    vy = -jumpSpeed;
    buffer = ground = 0;
    rising = true;
  } else if (rising && !hold.jump && vy < -cutSpeed) vy = -cutSpeed;
  // A held jump hangs for a moment at the top, which leaves more time to steer.
  const pull = vy >= 0 ? gravity.fall : hold.jump && vy > -2 ? gravity.hang : gravity.rise;
  vy = Math.min(vy, fastestFall - pull);

  const feet = runner.y + runner.height;
  const area = {
    x: runner.x - reach,
    y: runner.y - reach,
    width: runner.width + 2 * reach,
    height: runner.height + 2 * reach,
  };
  const solids = level.solids.filter(box => overlaps(area, box));
  for (const plank of level.planks) if (feet <= plank.y && overlaps(area, plank)) solids.push(plank);
  const { bodies, touching } = stepBodies([{ ...runner, vx, vy }], { gravity: pull, solids });
  const moved = bodies[0] as R;
  const lands = touching[0]?.bottom && moved.vy === 0;
  const next = { ...moved, hold, buffer, rising: rising && moved.vy < 0 };
  if (!lands) return { ...next, ground: Math.max(0, ground - 1) };
  const middle = moved.x + moved.width / 2;
  const bounces = level.mushrooms.some(
    ({ x, y, width }) => y === moved.y + moved.height && x <= middle && middle <= x + width,
  );
  return { ...next, ground: bounces ? 0 : groundTicks, vy: bounces ? -bounceSpeed : 0 };
}
