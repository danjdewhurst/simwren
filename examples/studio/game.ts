import type { Game } from "../../src/game.ts";
import { compileLevel, type Level } from "../../src/level3d.ts";
import { enterWorld, type Point, travel } from "../../src/world3d.ts";

export type Move = { x: number; z: number };
export type State = { players: Point[]; collected: boolean[]; won: boolean };

function axis(value: unknown) {
  return value === -1 || value === 0 || value === 1;
}

export function createGame(level: Level): Game<State, Move> {
  const world = compileLevel(level);
  const gems = level.gems.map(({ x, z }) => ({ x, z }));
  return {
    slots: world.spawns.length,
    tickMs: 50,
    initial() {
      return { players: enterWorld(world), collected: gems.map(() => false), won: false };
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
      const players = state.players.map((player, slot) => {
        const move = inputs[slot];
        if (state.won || !move) return { ...player };
        const scale = move.x && move.z ? 0.25 * Math.SQRT1_2 : 0.25;
        return travel(world, player, scale * move.x, scale * move.z);
      });
      const collected = gems.map(
        (gem, i) => state.collected[i] || players.some(p => Math.hypot(gem.x - p.x, gem.z - p.z) <= 0.55),
      );
      return { players, collected, won: collected.every(Boolean) };
    },
  };
}
