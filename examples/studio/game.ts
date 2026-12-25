import { environmentAt, type Environment } from "../../src/environment.ts";
import type { Decision } from "./behaviour.ts";
import { navigation } from "./navigation.ts";
import type { Project } from "../../src/project3d.ts";
import type { Game } from "../../src/game.ts";
import { compileLevel, type Level, type Rules } from "../../src/level3d.ts";
import { enterWorld, type Point } from "../../src/world3d.ts";

import { type ObjectState, simulation } from "./simulation.ts";

export type Move = { x: number; z: number };
export type State = {
  completedOnExit?: true;
  environment?: Environment;
  checkpoint?: { level: string; spawn: 0 | 1; unlocked: boolean };
  debris?: (Point & { age: number })[];
  npc?: Point & { waypoint: number; decision?: Decision };
  players: Point[];
  joined: boolean[];
  objects: ObjectState[];
  collected: boolean[];
  won: boolean;
  custom?: {
    variables: Record<string, number | boolean>;
    channels: Record<number, boolean>;
    lost: boolean;
    /** Ticks since the first player joined. Only a level with a timer rule has it. */
    ticks?: number;
    /** The NPC was in reach of a player. Only a level with a caught rule has it. */
    caught?: boolean;
  };
};

/** The NPC stops on grid points. A player between four of them is 0.71 m away, one at the map edge 0.68 m. */
const reach = 0.75;
type Handler = Rules["handlers"][number] & { source: number };

function applyRules(
  handlers: Handler[],
  occurs: (handler: Handler) => boolean,
  next: State,
  powered: Set<number>,
  fired?: (index: number) => void,
) {
  const custom = next.custom;
  if (!custom) return;
  const { variables, channels } = custom;
  // Sample every source before any action. Writes never dispatch another event.
  for (const [index, handler] of handlers.entries()) {
    const { conditions, actions } = handler;
    if (!occurs(handler)) continue;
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

export function createGame(
  level: Level,
  solo = false,
  fired?: (index: number) => void,
  physicsBoundary?: (active: boolean) => void,
): Game<State, Move> {
  const world = compileLevel(level);
  const rules = structuredClone(level.rules);
  const handlers =
    rules?.handlers.map(handler => ({
      ...handler,
      source: level.objects.findIndex(
        p => "x" in handler.on && p.x === handler.on.x && p.z === handler.on.z && p.role === handler.on.role,
      ),
    })) ?? [];
  const timed = handlers.some(h => "seconds" in h.on);
  const hunted = handlers.some(h => "caught" in h.on);
  const calendar = structuredClone(level.environment);
  const navigator = level.npc && navigation(world, level.objects, level.npc);
  const physics = simulation(world, level.objects, solo);
  const gems = level.gems.map(({ x, z }) => ({ x, z }));
  return {
    slots: world.spawns.length,
    tickMs: physics.tickMs,
    initial() {
      return {
        ...(calendar ? { environment: environmentAt(calendar, 0) } : {}),
        ...(navigator ? { npc: navigator.initial() } : {}),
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
                ...(timed ? { ticks: 0 } : {}),
                ...(hunted ? { caught: false } : {}),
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
        ...(state.debris
          ? { debris: state.debris.filter(p => p.age < 14).map(p => ({ ...p, age: p.age + 1 })) }
          : {}),
        ...(state.npc ? { npc: structuredClone(state.npc) } : {}),
        players: state.players.map(p => ({ ...p })),
        objects: state.objects.map(p => ({ ...p })),
        joined: [...state.joined],
        collected: [...state.collected],
        won: state.won,
      };
      if (calendar) {
        if (!state.environment) throw new Error("Missing environment tick");
        next.environment = environmentAt(
          calendar,
          state.environment.tick + (state.won || state.custom?.lost ? 0 : 1),
        );
        if (state.won || state.custom?.lost) next.environment.events = [];
      }
      if (state.custom) next.custom = structuredClone(state.custom);
      if (state.won || state.custom?.lost) return next;
      next.joined = state.joined.map((joined, i) => joined || !!inputs[i]);
      // Rules stop after a win that opens an exit.
      const custom = state.checkpoint?.unlocked ? undefined : next.custom;
      let power = new Set<number>();
      physicsBoundary?.(true);
      const complete = physics.advance(next, inputs, powered => {
        physicsBoundary?.(false);
        power = powered;
        if (custom)
          applyRules(
            handlers,
            ({ on, source }) =>
              "x" in on &&
              state.objects[source]?.active !== on.active &&
              next.objects[source]?.active === on.active,
            next,
            powered,
            fired,
          );
        physicsBoundary?.(true);
      });
      physicsBoundary?.(false);
      navigator?.advance(next, state.players);
      next.collected = gems.map(
        (gem, i) =>
          state.collected[i] ||
          next.players.some((p, slot) => next.joined[slot] && Math.hypot(gem.x - p.x, gem.z - p.z) <= 0.55),
      );
      if (!rules) next.won = complete && next.collected.every(Boolean);
      if (!custom) return next;
      if (custom.ticks !== undefined && state.joined.some(Boolean)) custom.ticks++;
      if (custom.caught !== undefined) {
        const { npc } = next;
        custom.caught = next.players.some(
          (p, slot) => npc && next.joined[slot] && Math.hypot(npc.x - p.x, npc.z - p.z) <= reach,
        );
      }
      // The outcome of a switch, trigger or objective wins a tie.
      if (next.won || custom.lost) return next;
      const before = state.collected.filter(Boolean).length;
      const total = next.collected.filter(Boolean).length;
      applyRules(
        handlers,
        ({ on }) =>
          "gems" in on
            ? before < on.gems && total >= on.gems
            : "caught" in on
              ? !!custom.caught && !state.custom?.caught
              : "seconds" in on && custom.ticks === (on.seconds * 1000) / physics.tickMs,
        next,
        power,
        fired,
      );
      return next;
    },
  };
}

// "again" starts a finished match again. A late one finds no result and does nothing.
export type Command = Move | "retry" | "restart" | "again";
const resets: unknown[] = ["retry", "restart", "again"] satisfies Command[];
/** True for a final win or loss. A win that opens an exit is not final. */
export const finished = (state: State) => state.won || !!state.custom?.lost;

/** Resolve exits once per frame, in slot order, after movement, pickups and outcomes. */
export function projectGame(
  project: Project,
  solo = false,
  fired?: (index: number) => void,
  physicsBoundary?: (active: boolean) => void,
): Game<State, Command> {
  const { assets, levels } = structuredClone(project);
  const scenes = new Map<
    string,
    { exits: NonNullable<Project["levels"][number]["exits"]>; game: ReturnType<typeof createGame> }
  >();
  function scene(id: string) {
    const cached = scenes.get(id);
    if (cached) return cached;
    const level = levels.find(l => l.id === id);
    if (!level) throw new Error("Unknown checkpoint level " + id);
    const result = {
      exits: level.exits ?? [],
      game: createGame({ ...level, version: 1, assets }, solo, fired, physicsBoundary),
    };
    scenes.set(id, result);
    return result;
  }
  const start = project.start;
  const first = scene(start);
  if (!first.exits.length) {
    const game = first.game;
    return {
      ...game,
      accepts(value): value is Command {
        return resets.includes(value) || game.accepts(value);
      },
      step(state, inputs) {
        if (
          inputs.includes("restart") ||
          inputs.includes("retry") ||
          (inputs.includes("again") && finished(state))
        )
          return game.initial();
        return game.step(
          state,
          inputs.map(c => (typeof c === "string" ? null : c)),
        );
      },
    };
  }
  function enter(level: string, spawn: 0 | 1, joined?: boolean[]) {
    const state = scene(level).game.initial();
    if (spawn === 1) state.players.reverse();
    if (joined) state.joined = [...joined];
    state.checkpoint = { level, spawn, unlocked: false };
    return state;
  }
  return {
    slots: first.game.slots,
    tickMs: first.game.tickMs,
    initial: () => enter(start, 0),
    accepts(value): value is Command {
      return resets.includes(value) || first.game.accepts(value);
    },
    step(state, inputs) {
      const checkpoint = state.checkpoint;
      if (!checkpoint) throw new Error("Missing project checkpoint");
      const { level, spawn, unlocked } = checkpoint;
      if (inputs.includes("restart")) return enter(start, 0);
      if (inputs.includes("retry")) return enter(level, spawn, state.joined);
      if (inputs.includes("again")) {
        if (state.won) return enter(start, 0);
        if (state.custom?.lost) return enter(level, spawn, state.joined);
      }
      const { game, exits } = scene(level);
      const next = game.step(
        state,
        inputs.map(c => (typeof c === "string" ? null : c)),
      );
      next.checkpoint = { ...checkpoint };
      if (!exits.length || next.custom?.lost) return next;
      next.checkpoint.unlocked = unlocked || next.won;
      next.won = false;
      for (const [slot, p] of next.players.entries()) {
        if (!next.joined[slot]) continue;
        const exit = exits.find(
          e =>
            (e.condition === "touch" || next.checkpoint?.unlocked) &&
            Math.hypot(p.x - e.x, p.z - e.z) <= 0.45,
        );
        if (exit) {
          const arrival = enter(exit.destination, exit.spawn, next.joined);
          // Preserve the win for one tick when no unlocked snapshot was published.
          if (!unlocked && next.checkpoint.unlocked) arrival.completedOnExit = true;
          return arrival;
        }
      }
      return next;
    },
  };
}
