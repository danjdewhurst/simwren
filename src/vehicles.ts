import { triggered } from "./dynamics3d.ts";
import { cos, sin } from "./trig.ts";
import { overlaps, radius, type Point } from "./world3d.ts";

export type VehicleInput =
  | { type: "seat"; seat: number }
  | { type: "exit" }
  | { type: "drive"; throttle: number; steer: number; pitch: number };

export type VehicleConfig = {
  seats: number;
  acceleration: number;
  drag: number;
} & (
  | { kind: "car"; suspension: number; traction: number }
  | { kind: "boat"; buoyancy: number }
  | { kind: "aircraft"; lift: number }
);

export interface VehicleWorld {
  /** Road, waterline or runway elevation in metres. */
  surface(x: number, z: number): number;
  /** Return a walkable foot height with clear passage, or null for an unsafe exit. */
  exitHeight(x: number, z: number, slot: number, origin: Readonly<Point>): number | null;
}

export interface VehicleState extends Point {
  heading: number;
  speed: number;
  verticalSpeed: number;
  /** Host slot per seat. Seat zero controls the vehicle. */
  seats: (number | null)[];
  exits: { slot: number; position: Point }[];
}

function axis(value: unknown): value is number {
  return typeof value === "number" && !Object.is(value, -0) && value >= -1 && value <= 1;
}

function validInput(value: unknown): value is VehicleInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const size = Object.keys(input).length;
  switch (input.type) {
    case "seat":
      return (
        size === 2 &&
        typeof input.seat === "number" &&
        Number.isInteger(input.seat) &&
        !Object.is(input.seat, -0) &&
        input.seat >= 0
      );
    case "exit":
      return size === 1;
    case "drive":
      return (
        size === 4 && axis(input.throttle) && input.throttle >= 0 && axis(input.steer) && axis(input.pitch)
      );
    default:
      return false;
  }
}

const dt = 1 / 60;
const gravity = 9.81;

function bounded(name: string, value: number, max: number) {
  if (!Number.isFinite(value) || value < 0 || value > max)
    throw new RangeError(`Expected ${name} between 0 and ${max}`);
}

/** One controller per vehicle. The host supplies positions and connection status separately from commands. */
export function createVehicle(options: VehicleConfig, world: VehicleWorld) {
  const config = { ...options };
  if (!Number.isInteger(config.seats) || config.seats < 1 || config.seats > 32)
    throw new RangeError("Expected 1 to 32 whole seats");
  bounded("acceleration", config.acceleration, 100);
  bounded("drag", config.drag, 10);
  if (config.drag < 0.1) throw new RangeError("Expected drag of at least 0.1 for safe coasting");
  switch (config.kind) {
    case "car":
      bounded("suspension", config.suspension, 400);
      bounded("traction", config.traction, 1);
      break;
    case "boat":
      bounded("buoyancy", config.buoyancy, 400);
      break;
    case "aircraft":
      bounded("lift", config.lift, 1);
      break;
    default:
      throw new TypeError("Expected car, boat or aircraft");
  }

  function accepts(value: unknown): value is VehicleInput {
    return validInput(value) && (value.type !== "seat" || value.seat < config.seats);
  }

  function surface(x: number, z: number) {
    const y = world.surface(x, z);
    if (!Number.isFinite(y)) throw new RangeError("Expected a finite vehicle surface height");
    // Adding 0 turns -0 into 0, which JSON can store.
    return y + 0;
  }

  function initial(position: Point): VehicleState {
    const { x, y, z } = position;
    if (![x, y, z].every(Number.isFinite)) throw new RangeError("Expected a finite vehicle position");
    return {
      x: x + 0,
      y: y + 0,
      z: z + 0,
      heading: 0,
      speed: 0,
      verticalSpeed: 0,
      seats: Array(config.seats).fill(null),
      exits: [],
    };
  }

  function move(state: VehicleState, command: Extract<VehicleInput, { type: "drive" }> | null) {
    const ground = surface(state.x, state.z);
    const gap = state.y - ground;
    const grip = config.kind === "car" ? (gap < 1 ? config.traction : 0) : 1;
    const thrust = (command?.throttle ?? 0) * config.acceleration * grip;
    state.speed = Math.min(100, state.speed + (thrust - config.drag * state.speed) * dt);
    state.heading += (command?.steer ?? 0) * grip * Math.min(1, state.speed / 5) * dt;
    state.x += cos(state.heading) * state.speed * dt;
    state.z += sin(state.heading) * state.speed * dt;

    let support = 0;
    if (config.kind === "aircraft") {
      support = config.lift * state.speed ** 2 * (1 + (command?.pitch ?? 0));
    } else {
      const spring = config.kind === "car" ? config.suspension : config.buoyancy;
      const depth = (config.kind === "car" ? 1 : 0) - gap;
      if (spring > 0 && depth > 0)
        support = Math.max(0, spring * depth - 1.4 * Math.sqrt(spring) * state.verticalSpeed);
    }
    state.verticalSpeed += (support - gravity) * dt;
    state.verticalSpeed = Math.max(-50, Math.min(50, state.verticalSpeed));
    state.y += state.verticalSpeed * dt;
    if (config.kind !== "boat") {
      const floor = surface(state.x, state.z);
      if (state.y <= floor) {
        state.y = floor;
        state.verticalSpeed = Math.max(0, state.verticalSpeed);
      }
    }
  }

  function step(
    previous: VehicleState,
    players: readonly (Point | null)[],
    inputs: readonly unknown[],
  ): VehicleState {
    if (players.length !== inputs.length) throw new RangeError("Supply one vehicle input per host slot");
    const state: VehicleState = {
      ...previous,
      seats: previous.seats.map(slot => (slot !== null && players[slot] ? slot : null)),
      exits: [],
    };
    const onFoot = players.map((point, slot) => (state.seats.includes(slot) ? null : point));
    const stationary = state.speed <= 0.5 && Math.abs(state.verticalSpeed) <= 0.5;
    let drive: Extract<VehicleInput, { type: "drive" }> | null = null;
    // Resolve requests in slot order. Never transfer a pending drive command to another slot.
    for (const [slot, player] of players.entries()) {
      const input = inputs[slot];
      if (!player || !accepts(input)) continue;
      const seat = state.seats.indexOf(slot);
      if (input.type === "drive") {
        if (seat === 0) drive = input;
      } else if (input.type === "seat") {
        if (state.seats[input.seat] !== null) continue;
        if (seat < 0 && (!stationary || !triggered(player, state, 2.5))) continue;
        if (seat >= 0) state.seats[seat] = null;
        state.seats[input.seat] = slot;
        onFoot[slot] = null;
      } else if (seat >= 0 && stationary) {
        for (const side of [-2, 2]) {
          const x = state.x - side * sin(state.heading);
          const z = state.z + side * cos(state.heading);
          const y = world.exitHeight(x, z, slot, { x: state.x, y: state.y, z: state.z });
          if (y === null || !Number.isFinite(y) || Math.abs(state.y - y) > 1) continue;
          const position = { x, y: y + 0, z };
          const footprint = { x, z, width: 2 * radius, depth: 2 * radius, top: y };
          if (onFoot.some(point => point && overlaps(point.x, point.z, footprint))) continue;
          onFoot[slot] = position;
          state.seats[seat] = null;
          state.exits.push({ slot, position });
          break;
        }
      }
    }
    move(state, drive);
    return state;
  }
  return { initial, accepts, step };
}
