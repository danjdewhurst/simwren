import type { Game } from "../../src/game.ts";
import { atan2, cos, sin } from "../../src/trig.ts";
import { createVehicle, type VehicleInput, type VehicleState } from "../../src/vehicles.ts";

export type Move = { throttle: number; steer: number };
export type Boat = VehicleState & {
  /** The latest command, and the ticks since it came. */
  move: Move;
  quiet: number;
  /** Counts contacts, so a client can show each one once. */
  bumps: number;
};
export type State = {
  round: number;
  /** Ticks until the start. */
  startIn: number;
  /** Race time in ticks. */
  clock: number;
  boats: Boat[];
  scores: number[];
  winner: number | null;
  resetIn: number;
};
type Spot = { x: number; z: number };

export const goal = 3;
export const startTicks = 40;
export const resultTicks = 100;
/** Each boat collides as a circle with this radius. */
export const hull = 1.6;
/** A boat takes a buoy within this distance. */
const reach = 3.4;

/** The water lies within `radius` of the line from -length to length on the X axis. */
export const harbour = { length: 22, radius: 28 };
export const rocks = [
  { x: -8, z: 9, radius: 3.6 },
  { x: 17, z: -7, radius: 3 },
  { x: -23, z: -10, radius: 2.6 },
];
export const buoys: Spot[] = [
  { x: 6, z: 0 },
  { x: 36, z: -12 },
  { x: 24, z: 17 },
  { x: -10, z: -19 },
  { x: -26, z: 14 },
];
// Each course starts at the buoy that is equally far from both boats. Then it crosses the harbour.
const courses = [
  [0, 4, 1, 3, 2],
  [0, 3, 2, 4, 1],
  [0, 2, 3, 1, 4],
];

/** The buoy to reach now, or undefined after a win. */
export function litBuoy({ round, scores, winner }: State) {
  const taken = scores.reduce((sum, score) => sum + score, 0);
  return winner === null ? courses[(round - 1) % courses.length]?.[taken] : undefined;
}

/** The waterline. Low swells that depend only on the position, so a replay needs no clock. */
export function swell(x: number, z: number) {
  return 0.13 * sin(x / 4.5 + z / 9) + 0.1 * sin(z / 3.7 - x / 11);
}

const buoyancy = 32;
/** A boat floats this far below the waterline. */
export const draught = 9.81 / buoyancy;
const vehicle = createVehicle(
  { kind: "boat", seats: 1, acceleration: 8, drag: 0.75, buoyancy },
  { surface: swell, exitHeight: () => null },
);
// The rules cannot see a disconnect, so the captain never leaves the only seat.
const captain = [{ x: 0, y: 0, z: 0 }];

function launch(round: number): State {
  return {
    round,
    startIn: startTicks,
    clock: 0,
    boats: [0, 1].map(slot => {
      const x = -42;
      // The boats change sides each round.
      const z = (slot + round) % 2 ? -3.5 : 3.5;
      const boat = vehicle.initial({ x, y: swell(x, z) - draught, z });
      return { ...boat, seats: [0], move: { throttle: 0, steer: 0 }, quiet: 0, bumps: 0 };
    }),
    scores: [0, 0],
    winner: null,
    resetIn: 0,
  };
}

function drive(boat: Boat, { throttle, steer }: Move): Boat {
  const command: VehicleInput = {
    type: "drive",
    throttle: throttle / 100,
    // The bow turns to the chosen side after a rebound too. Adding 0 removes a negative zero.
    steer: (boat.speed < 0 ? -steer : steer) / 100 + 0,
    pitch: 0,
  };
  let next: VehicleState = boat;
  for (let i = 0; i < 3; i++) next = vehicle.step(next, captain, [command]);
  return { ...boat, ...next };
}

/** The direction from a boat to the rock or quay that it touches. */
function obstacle({ x, z }: Boat): Spot | undefined {
  for (const rock of rocks) {
    const gap = Math.hypot(rock.x - x, rock.z - z);
    if (gap < rock.radius + hull) return { x: (rock.x - x) / gap, z: (rock.z - z) / gap };
  }
  const along = x - Math.max(-harbour.length, Math.min(harbour.length, x));
  const out = Math.hypot(along, z);
  return out > harbour.radius - hull ? { x: along / out, z: z / out } : undefined;
}

/** A contact up to about 45 degrees from the side only turns the bow. */
const glancing = 0.7;
/** The bow turns this far after a harder contact, so the captain can sail away and does not hit the same quay again. */
const swing = 0.35;
const facing = ({ heading }: Boat, to: Spot) => cos(heading) * to.x + sin(heading) * to.z;

/** Go back to the position before the contact, then rebound or slide off. `other` is the boat on that side. */
function bump(boat: Boat, before: Boat, to: Spot, other?: Boat): Boat {
  const { x, y, z } = before;
  const next = { ...boat, x, y, z, bumps: boat.bumps + 1 };
  const along = facing(boat, to);
  const across = sin(boat.heading) * to.x - cos(boat.heading) * to.z;
  // Turn away from the contact. After a contact straight ahead, turn to the side that the captain chose.
  const side = Math.sign(Math.abs(across) < 0.2 ? boat.move.steer : across) || 1;
  if (Math.abs(along) < glancing) {
    if (along <= 0 || boat.speed <= 0) return next;
    // Point just past the tangent, or a curved quay would stop the boat again on each tick.
    const turn = side * (atan2(along, Math.sqrt(1 - along * along)) + 0.1);
    return { ...next, heading: boat.heading + turn, speed: boat.speed * Math.sqrt(1 - along * along) };
  }
  const speed = boat.speed * along;
  const partner = other && Math.abs(facing(other, to)) >= glancing;
  // Two boats in one line share their speed. A rock, a quay or the side of a boat does not move.
  const theirs = partner ? other.speed * facing(other, to) : 0;
  const rebound = Math.max(1.2, (speed - theirs) * (partner ? 0.2 : 0.4));
  return {
    ...next,
    heading: boat.heading + (along > 0 && speed > 0 ? side * swing : 0),
    speed: ((partner ? (speed + theirs) / 2 : 0) - rebound) * Math.sign(along),
  };
}

/** Move both boats for one tick. The browser predicts with the same function. */
export function sail(state: State, inputs: readonly (Move | null)[]): Pick<State, "startIn" | "boats"> {
  const racing = !state.startIn && state.winner === null;
  const before = state.boats.map((boat, slot): Boat => {
    const input = inputs[slot];
    // Hold a command for up to a quarter of a second, so an uneven network does not cut the engine.
    if (input) return { ...boat, move: input, quiet: 0 };
    return boat.quiet < 5 ? { ...boat, quiet: boat.quiet + 1 } : { ...boat, move: { throttle: 0, steer: 0 } };
  });
  let boats = before.map(old => {
    const boat = drive(old, racing ? old.move : { throttle: 0, steer: 0 });
    const to = obstacle(boat);
    return to ? bump(boat, old, to) : boat;
  });
  const [a, b] = boats as [Boat, Boat];
  const gap = Math.hypot(b.x - a.x, b.z - a.z);
  if (gap < 2 * hull) {
    const to = { x: (b.x - a.x) / gap, z: (b.z - a.z) / gap };
    const [oldA, oldB] = before as [Boat, Boat];
    boats = [bump(a, oldA, to, b), bump(b, oldB, { x: 0 - to.x, z: 0 - to.z }, a)];
  }
  return { startIn: Math.max(0, state.startIn - 1), boats };
}

export const game: Game<State, Move> = {
  slots: 2,
  tickMs: 50,
  initial: () => launch(1),
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const { throttle, steer } = value as Move;
    return (
      Number.isInteger(throttle) &&
      throttle >= 0 &&
      throttle <= 100 &&
      Number.isInteger(steer) &&
      Math.abs(steer) <= 100 &&
      Object.keys(value).length === 2
    );
  },
  normalizeInput: ({ throttle, steer }) => ({ throttle: throttle || 0, steer: steer || 0 }),
  step(state, inputs) {
    if (state.resetIn === 1) return launch(state.round + 1);
    const next = { ...state, ...sail(state, inputs) };
    if (state.winner !== null) return { ...next, resetIn: state.resetIn - 1 };
    if (state.startIn) return next;
    next.clock++;
    const buoy = buoys[litBuoy(state) ?? -1];
    if (!buoy) return next;
    const gaps = next.boats.map(({ x, z }) => Math.hypot(x - buoy.x, z - buoy.z));
    const [a = 0, b = 0] = gaps;
    // The closer boat takes the buoy. An exact tie goes to each seat in turn.
    const slot = a === b ? state.round % 2 : a < b ? 0 : 1;
    if (Math.min(a, b) > reach) return next;
    const scores = state.scores.map((score, i) => score + Number(i === slot));
    const won = scores[slot] === goal;
    return { ...next, scores, winner: won ? slot : null, resetIn: won ? resultTicks : 0 };
  },
};
