import type { Game } from "../../src/game.ts";
import { type Entity, enterLevel, type Level, parseLevels, solid, type World } from "../../src/level.ts";
import { hollow, meadow } from "./levels.ts";

// Burrow Run: two wrens gather seeds across two tilemaps. A wren on a door can take both
// players to the other level. Scores, players and collected seeds survive the transition.
// Every other entity comes again from the target level's spawns.

export const levels: ReadonlyMap<string, Level> = parseLevels([meadow, hollow]);
export const directions = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const;
export type Direction = keyof typeof directions;
export type Move = { move: Direction } | { door: true };
export type Burrow = {
  tick: number;
  resetIn: number;
  world: World;
  scores: number[];
  /** Spawned entity IDs that never return, such as collected seeds. */
  collected: string[];
  /** Number of level transitions in this round. */
  transitions: number;
  winner: number | "draw" | null;
};

export const seedTotal = [...levels.values()].reduce(
  (total, level) => total + level.spawns.filter(spawn => spawn.kind === "seed").length,
  0,
);

function level(id: string): Level {
  const found = levels.get(id);
  if (!found) throw new Error(`Unknown level ${id}`);
  return found;
}

export function player(state: Burrow, slot: number): Entity {
  const found = state.world.entities.find(entity => entity.id === `player-${slot}`);
  if (!found) throw new Error(`Missing player-${slot}`);
  return found;
}

export function doorAt(world: World, x: number, y: number): Entity | undefined {
  return world.entities.find(entity => entity.kind === "door" && entity.x === x && entity.y === y);
}

function arrival(door: Pick<Entity, "id" | "data">, set = levels) {
  const data = door.data as { to?: unknown; arrive?: unknown } | undefined;
  const to = typeof data?.to === "string" ? set.get(data.to) : undefined;
  const spawn = to?.spawns.find(item => item.id === data?.arrive && item.kind === "arrival");
  if (!to || !spawn)
    throw new Error(`Door ${door.id} needs data.to and data.arrive that name an arrival spawn`);
  return { to: to.id, x: spawn.x, y: spawn.y };
}

/**
 * Check that every door names an arrival spawn where both players can stand.
 * A transition inside `step` must not throw, because a live room has no recovery from a failed tick.
 */
export function checkDoors(set: ReadonlyMap<string, Level>) {
  for (const each of set.values()) {
    for (const spawn of each.spawns) {
      if (spawn.kind !== "door") continue;
      const target = arrival(spawn, set);
      const carry = [0, 1].map(slot => ({ id: `player-${slot}`, kind: "player", x: target.x, y: target.y }));
      enterLevel(set, target.to, 0, { carry, skipKinds: ["start", "arrival"] });
    }
  }
}

// Check once at load, so a broken link fails before any match starts.
checkDoors(levels);

function start(): Burrow {
  const first = level("meadow");
  const carry = first.spawns
    .filter(spawn => spawn.kind === "start")
    .map((spawn, slot) => ({ id: `player-${slot}`, kind: "player", x: spawn.x, y: spawn.y }));
  return {
    tick: 0,
    resetIn: 0,
    world: enterLevel(levels, first.id, 0, { carry, skipKinds: ["start", "arrival"] }),
    scores: [0, 0],
    collected: [],
    transitions: 0,
    winner: null,
  };
}

export const game: Game<Burrow, Move> = {
  slots: 2,
  tickMs: 150,
  initial: start,
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    if (keys.length !== 1) return false;
    if ("door" in value) return value.door === true;
    return "move" in value && typeof value.move === "string" && Object.hasOwn(directions, value.move);
  },
  // A door command is legal only while the player's wren stands on a door.
  legal(state, slot, input) {
    if (state.winner !== null) return false;
    if (!("door" in input)) return true;
    const { x, y } = player(state, slot);
    return doorAt(state.world, x, y) !== undefined;
  },
  step(state, inputs) {
    if (state.winner !== null) {
      return state.resetIn <= 1 ? start() : { ...state, tick: state.tick + 1, resetIn: state.resetIn - 1 };
    }
    const here = level(state.world.level);
    let used: Entity | undefined;
    let entities = state.world.entities.map(entity => {
      if (entity.kind !== "player") return entity;
      const slot = Number(entity.id.slice("player-".length));
      const input = inputs[slot];
      if (!input) return entity;
      if ("door" in input) {
        used ??= doorAt(state.world, entity.x, entity.y);
        return entity;
      }
      const [dx, dy] = directions[input.move];
      const x = entity.x + dx,
        y = entity.y + dy;
      return solid(here, x, y) ? entity : { ...entity, x, y };
    });

    const scores = [...state.scores];
    const collected = [...state.collected];
    entities = entities.filter(entity => {
      if (entity.kind !== "seed") return true;
      const finders = entities.filter(p => p.kind === "player" && p.x === entity.x && p.y === entity.y);
      if (!finders.length) return true;
      // Simultaneous arrivals share a seed. Each finder scores.
      for (const finder of finders) {
        const slot = Number(finder.id.slice("player-".length));
        scores[slot] = (scores[slot] ?? 0) + 1;
      }
      collected.push(entity.id);
      return false;
    });

    let world: World = { ...state.world, entities };
    let transitions = state.transitions;
    // The lowest slot on a door decides. The transition happens after this tick's moves and pickups.
    if (used) {
      const target = arrival(used);
      const carry = entities
        .filter(entity => entity.kind === "player")
        .map(p => ({ ...p, x: target.x, y: target.y }));
      world = enterLevel(levels, target.to, world.serial, {
        carry,
        skipKinds: ["start", "arrival"],
        removed: collected,
      });
      transitions++;
    }

    const done = collected.length === seedTotal;
    const best = Math.max(...scores);
    const leaders = scores.flatMap((score, slot) => (score === best ? [slot] : []));
    return {
      tick: state.tick + 1,
      resetIn: done ? 24 : 0,
      world,
      scores,
      collected,
      transitions,
      winner: done ? (leaders.length === 1 ? (leaders[0] as number) : "draw") : null,
    };
  },
};
