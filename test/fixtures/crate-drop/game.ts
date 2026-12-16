import type { Game } from "../../../src/game.ts";
import { type Body, type Box, stepBodies } from "../../../src/physics.ts";

// Two crates fall, land on the floor, slide toward each other and bounce apart.
// Units: one unit per canvas pixel. Velocities use units per tick.
export interface CrateDropState {
  tick: number;
  crates: Body[];
  grounded: boolean[];
  pushed: boolean[];
  /** Ticks with a side collision between the two crates. */
  hits: number;
}

export interface Push {
  push: -1 | 1;
}

export const gravity = 0.5;
export const speed = 3;
export const solids: readonly Box[] = [
  { x: 0, y: 100, width: 200, height: 10 },
  { x: -10, y: 0, width: 10, height: 110 },
  { x: 200, y: 0, width: 10, height: 110 },
];

export const game: Game<CrateDropState, Push> = {
  slots: 2,
  tickMs: 50,
  initial: () => ({
    tick: 0,
    crates: [
      { x: 30, y: 20, width: 10, height: 10, vx: 0, vy: 0 },
      { x: 150, y: 46, width: 10, height: 10, vx: 0, vy: 0 },
    ],
    grounded: [false, false],
    pushed: [false, false],
    hits: 0,
  }),
  accepts: (value): value is Push =>
    value !== null &&
    typeof value === "object" &&
    Object.keys(value).length === 1 &&
    "push" in value &&
    (value.push === -1 || value.push === 1),
  // Each crate gets one push after it lands.
  legal: (state, slot) => state.grounded[slot] === true && state.pushed[slot] === false,
  step(state, inputs) {
    const crates = state.crates.map((crate, slot) => {
      const input = inputs[slot];
      return input ? { ...crate, vx: input.push * speed } : crate;
    });
    const result = stepBodies(crates, { gravity, solids });
    return {
      tick: state.tick + 1,
      crates: result.bodies,
      grounded: result.touching.map(sides => sides.bottom),
      pushed: state.pushed.map((pushed, slot) => pushed || inputs[slot] != null),
      hits: state.hits + result.contacts.filter(contact => contact.axis === "x").length,
    };
  },
};

/** True once the crates have collided and both rest on the floor. */
export function settled(state: CrateDropState) {
  return state.hits > 0 && state.grounded.every(Boolean) && state.crates.every(c => !c.vx && !c.vy);
}
