import type { Game } from "../../src/game.ts";
import { compileLevel, type Level, type Rules } from "../../src/level3d.ts";
import { enterWorld, type Point } from "../../src/world3d.ts";

import { type ObjectState, simulation } from "./simulation.ts";

export type Move = { x: number; z: number };
export type State = {
  players: Point[];
  joined: boolean[];
  objects: ObjectState[];
  collected: boolean[];
  won: boolean;
  custom?: {
    variables: Record<string, number | boolean>;
    channels: Record<number, boolean>;
    lost: boolean;
  };
};

function applyRules(
  handlers: (Rules["handlers"][number] & { source: number })[],
  previous: State,
  next: State,
  powered: Set<number>,
  fired?: (index: number) => void,
) {
  const custom = next.custom;
  if (!custom) return;
  const { variables, channels } = custom;
  // Sample every source before any action. Writes never dispatch another event.
  for (const [index, { source, on, conditions, actions }] of handlers.entries()) {
    if (previous.objects[source]?.active === on.active || next.objects[source]?.active !== on.active)
      continue;
    if (
      !conditions.every(c =>
        "variable" in c
          ? variables[c.variable] === c.equals
          : (channels[c.channel] ?? powered.has(c.channel)) === c.active,
      )
    )
      continue;
    fired?.(index);
    for (const action of actions) {
      if ("outcome" in action) {
        next.won = action.outcome === "win";
        custom.lost = !next.won;
        return;
      }
      if ("channel" in action) channels[action.channel] = action.active;
      else if ("set" in action) variables[action.set] = action.value;
      else {
        const sum = Number(variables[action.add]) + action.amount;
        variables[action.add] = Math.max(Number.MIN_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, sum));
      }
    }
  }
}

function axis(value: unknown) {
  return value === -1 || value === 0 || value === 1;
}

export function createGame(level: Level, solo = false, fired?: (index: number) => void): Game<State, Move> {
  const world = compileLevel(level);
  const rules = structuredClone(level.rules);
  const handlers =
    rules?.handlers.map(handler => ({
      ...handler,
      source: level.objects.findIndex(
        p => p.x === handler.on.x && p.z === handler.on.z && p.role === handler.on.role,
      ),
    })) ?? [];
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
        ...(rules
          ? {
              custom: {
                variables: Object.fromEntries(rules.variables.map(v => [v.name, v.initial])),
                channels: {},
                lost: false,
              },
            }
          : {}),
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
      const next: State = {
        players: state.players.map(p => ({ ...p })),
        objects: state.objects.map(p => ({ ...p })),
        joined: [...state.joined],
        collected: [...state.collected],
        won: state.won,
      };
      if (state.custom) next.custom = structuredClone(state.custom);
      if (state.won || state.custom?.lost) return next;
      next.joined = state.joined.map((joined, i) => joined || !!inputs[i]);
      const complete = physics.advance(next, inputs, powered =>
        applyRules(handlers, state, next, powered, fired),
      );
      next.collected = gems.map(
        (gem, i) =>
          state.collected[i] ||
          next.players.some((p, slot) => next.joined[slot] && Math.hypot(gem.x - p.x, gem.z - p.z) <= 0.55),
      );
      if (!rules) next.won = complete && next.collected.every(Boolean);
      return next;
    },
  };
}
