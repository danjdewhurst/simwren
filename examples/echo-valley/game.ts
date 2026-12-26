import { carry, pushOnTrack, shuttle, triggered } from "../../src/dynamics3d.ts";
import type { Game } from "../../src/game.ts";
import { atan2 } from "../../src/trig.ts";
import {
  type Box,
  defineWorld,
  enterWorld,
  heightAt,
  overlaps,
  type Point,
  travel,
  type World,
} from "../../src/world3d.ts";

export type Move = { x: number; z: number; sprint: boolean };
export type Player = Point & { yaw: number; motion: "idle" | "walk" | "run" };
export type State = {
  level: 0 | 1;
  tick: number;
  players: Player[];
  crate: Point;
  plate: Point;
  door: Point;
  open: boolean;
  lift: Point;
  animal: Point;
  won: boolean;
  resetIn: number;
};

function valley(id: string, side: number): World {
  const origin = { x: -12, z: -18 };
  const heights = Array.from({ length: 33 }, (_, row) =>
    Array.from({ length: 25 }, (_, column) => {
      const bank = Math.max(0, Math.abs(column + origin.x) - 6);
      return (row + origin.z <= -5 ? 3 : 0) + (bank * (row % 10 < 5 ? 2 : 3)) / 16;
    }),
  );
  const ground = defineWorld({
    id,
    origin,
    heights,
    maxSlope: 0.6,
    placements: [],
    spawns: [
      { x: -1, z: 11 },
      { x: 1, z: 11 },
    ],
  });
  const trees: [number, number][] = [
    [-6, 9],
    [7, 6],
    [-8, 4],
    [9, 11],
    [-9, -3],
    [8, -2],
    [-8, -8],
    [6, -7],
    [-1, -9],
    [9, -13],
    [-9, -14],
    [1, -16],
    [-5, -16],
  ];
  const rocks: [number, number][] = [
    [-6, 2],
    [5, 9],
    [8, -9],
    [-5, -7],
    [2, -14],
  ];
  function place(kind: string, width: number, height: number) {
    return ([u, z]: [number, number]) => {
      const x = u * side;
      return { kind, x, z, width, depth: width, top: heightAt(ground, x, z) + height };
    };
  }
  return defineWorld({
    ...ground,
    placements: [...trees.map(place("tree", 0.8, 5)), ...rocks.map(place("rock", 1.5, 1.5))],
  });
}

export const terrain: [World, World] = [valley("Pine Hollow", 1), valley("Cedar Ridge", -1)];

export function walls(x: number): Box[] {
  return [
    { x: (x - 2 - 12) / 2, z: 0, width: 10 + x, depth: 0.5, top: 4 },
    { x: (x + 2 + 12) / 2, z: 0, width: 10 - x, depth: 0.5, top: 4 },
  ];
}

function animal(level: 0 | 1, tick: number): Point {
  return { x: shuttle(-6, -2, tick, 60, 10) * (level === 0 ? 1 : -1), y: 3, z: -12 };
}

function enter(level: 0 | 1): State {
  const crate = { x: level === 0 ? -1 : 3, y: 0, z: 7 };
  const door = { x: level === 0 ? 2 : -3, y: 0, z: 0 };
  return {
    level,
    tick: 0,
    players: enterWorld(terrain[level]).map(point => ({ ...point, yaw: Math.PI, motion: "idle" })),
    crate,
    plate: { ...crate, z: 3 },
    door,
    open: false,
    lift: { ...door, z: -2.5 },
    animal: animal(level, 0),
    won: false,
    resetIn: 0,
  };
}

export const game: Game<State, Move> = {
  slots: 2,
  tickMs: 50,
  initial: () => enter(0),
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const { x, z, sprint } = value as Move;
    return (
      Number.isInteger(x) &&
      Math.abs(x) <= 100 &&
      Number.isInteger(z) &&
      Math.abs(z) <= 100 &&
      typeof sprint === "boolean" &&
      Object.keys(value).length === 3
    );
  },
  normalizeInput: ({ x, z, sprint }) => ({ x: x || 0, z: z || 0, sprint }),
  step(state, inputs) {
    if (state.won) return state.resetIn === 1 ? enter(0) : { ...state, resetIn: state.resetIn - 1 };
    const { level, door, plate } = state;
    const tick = state.tick + 1;
    const lift = { ...state.lift, y: shuttle(0, 3, tick, 30, 30) };
    const platform = { x: lift.x, z: lift.z, width: 3, depth: 3, top: state.lift.y };
    const bridge = { x: lift.x, z: -4.5, width: 3, depth: 1, top: 3 };
    const actors = state.players.map((player, i) => {
      const { x, z, sprint } = inputs[i] ?? { x: 0, z: 0, sprint: false };
      const speed = (sprint ? 0.25 : 0.15) / Math.max(100, Math.hypot(x, z));
      return {
        player,
        point: overlaps(player.x, player.z, bridge) ? player : carry(player, platform, lift.y),
        dx: x * speed,
        dz: z * speed,
        sprint,
      };
    });
    const block = { x: state.crate.x, z: state.crate.z, width: 1.6, depth: 1.6, top: 1.6 };
    const before = [...walls(door.x), block, { ...platform, top: lift.y }, bridge];
    if (!state.open) before.push({ x: door.x, z: 0, width: 4, depth: 0.5, top: 4 });
    const aligned = actors.map(actor => ({
      ...actor,
      point: travel(terrain[level], actor.point, actor.dx, 0, before),
      dx: 0,
    }));
    const crate = { ...state.crate, z: pushOnTrack(block, "z", plate.z, aligned) };
    const open = triggered(crate, plate, 0.01);
    const obstacles = [...walls(door.x), { ...block, z: crate.z }, { ...platform, top: lift.y }, bridge];
    if (!open) obstacles.push({ x: door.x, z: 0, width: 4, depth: 0.5, top: 4 });
    const players = aligned.map(({ player, point, dx, dz, sprint }): Player => {
      const next = travel(terrain[level], point, dx, dz, obstacles);
      const moved = next.x !== player.x || next.z !== player.z;
      return {
        ...next,
        yaw: moved ? atan2(next.x - player.x, next.z - player.z) : player.yaw,
        motion: moved ? (sprint ? "run" : "walk") : "idle",
      };
    });
    const target = animal(level, tick);
    const won = players.some(player => triggered(player, target, 1.25));
    if (won && level === 0) return enter(1);
    if (won) for (const player of players) player.motion = "idle";
    return { ...state, tick, players, crate, open, lift, animal: target, won, resetIn: won ? 120 : 0 };
  },
};
