import type { Game } from "../../src/game.ts";
import { compileLevel, type Level } from "../../src/level3d.ts";
import { enterWorld, type Point } from "../../src/world3d.ts";

import { type ObjectState, simulation } from "./simulation.ts";

export type Move = { x: number; z: number };
export type State = {
  players: Point[];
  joined: boolean[];
  objects: ObjectState[];
  collected: boolean[];
  won: boolean;
};

function axis(value: unknown) {
  return value === -1 || value === 0 || value === 1;
}

export function createGame(level: Level, solo = false): Game<State, Move> {
  const world = compileLevel(level);
  const physics = simulation(world, level.objects, solo);
  const gems = level.gems.map(({ x, z }) => ({ x, z }));
  return {
    slots: world.spawns.length,
    tickMs: physics.tickMs,
    initial() {
      return {
        players: enterWorld(world),
        joined: world.spawns.map(() => false),
        objects: physics.initial(),
        collected: gems.map(() => false),
        won: false,
      };
    },
    accepts(value): value is Move {
      return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        Object.keys(value).length === 2 &&
        "x" in value &&
        "z" in value &&
        axis(value.x) &&
        axis(value.z)
      );
    },
    step(state, inputs) {
      const next = {
        players: state.players.map(p => ({ ...p })),
        objects: state.objects.map(p => ({ ...p })),
        joined: [...state.joined],
        collected: [...state.collected],
        won: state.won,
      };
      if (state.won) return next;
      next.joined = state.joined.map((joined, i) => joined || !!inputs[i]);
      const complete = physics.advance(next, inputs);
      next.collected = gems.map(
        (gem, i) =>
          state.collected[i] ||
          next.players.some((p, slot) => next.joined[slot] && Math.hypot(gem.x - p.x, gem.z - p.z) <= 0.55),
      );
      next.won = complete && next.collected.every(Boolean);
      return next;
    },
  };
}
