import { simulate } from "../../src/game.ts";
import { solid } from "../../src/level.ts";
import { runBots } from "../../src/testing/runner.ts";
import { createTraceRecorder } from "../../src/testing/trace.ts";
import { type Burrow, type Direction, directions, doorAt, game, levels, type Move, player } from "./game.ts";
import { gameId, rulesRevision } from "./revision.ts";

// Breadth-first search in a fixed direction order, so every run picks the same path.
function firstStep(state: Burrow, slot: number, goal: (x: number, y: number) => boolean): Direction | null {
  const here = levels.get(state.world.level);
  if (!here) return null;
  const from = player(state, slot);
  const seen = new Set([`${from.x},${from.y}`]);
  let frontier: { x: number; y: number; first: Direction | null }[] = [{ x: from.x, y: from.y, first: null }];
  while (frontier.length) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      if (node.first && goal(node.x, node.y)) return node.first;
      for (const [name, [dx, dy]] of Object.entries(directions) as [Direction, readonly [number, number]][]) {
        const x = node.x + dx,
          y = node.y + dy;
        if (solid(here, x, y) || seen.has(`${x},${y}`)) continue;
        seen.add(`${x},${y}`);
        next.push({ x, y, first: node.first ?? name });
      }
    }
    frontier = next;
  }
  return null;
}

function seedsLeft(state: Burrow, levelId: string) {
  const level = levels.get(levelId);
  return (level?.spawns ?? []).filter(
    spawn => spawn.kind === "seed" && !state.collected.includes(`${levelId}/${spawn.id}`),
  ).length;
}

/** Collect the nearest seed. Use the door while the other level has more seeds left. */
export function travellerBot(state: Burrow): Move | null {
  const { x, y } = player(state, 0);
  const door = state.world.entities.find(entity => entity.kind === "door");
  const other = (door?.data as { to?: string } | undefined)?.to;
  if (door && other && seedsLeft(state, other) > seedsLeft(state, state.world.level)) {
    if (doorAt(state.world, x, y)) return { door: true };
    const move = firstStep(state, 0, (gx, gy) => gx === door.x && gy === door.y);
    return move && { move };
  }
  const move = firstStep(state, 0, (gx, gy) =>
    state.world.entities.some(entity => entity.kind === "seed" && entity.x === gx && entity.y === gy),
  );
  return move && { move };
}

/** Collect the nearest seed every second tick. Never use a door. */
export function gathererBot(state: Burrow, tick: number): Move | null {
  if (tick % 2) return null;
  const move = firstStep(state, 1, (gx, gy) =>
    state.world.entities.some(entity => entity.kind === "seed" && entity.x === gx && entity.y === gy),
  );
  return move && { move };
}

/**
 * Run and replay one bot match. The budget counts steps and defaults to 500.
 * summary.ok requires a finished round and an identical final state on replay.
 */
export function runBurrowMatch(maxTicks = 500) {
  const initialState = game.initial();
  const recorder = createTraceRecorder<Burrow, Move>(gameId, rulesRevision, initialState);
  const result = runBots(
    { ...game, initial: () => initialState },
    {
      bots: [travellerBot, gathererBot],
      maxTicks,
      done: state => state.winner !== null,
      onStep: recorder.record,
    },
  );
  const { state, ticks } = result;
  const trace = recorder.snapshot();
  const replay = simulate(
    game,
    trace.steps.map(step => step.inputs),
  );
  const repeatable = JSON.stringify(replay) === JSON.stringify(state);
  const summary = {
    ok: repeatable && result.ok,
    repeatable,
    ticks,
    winner: state.winner,
    scores: state.scores,
    transitions: state.transitions,
    level: state.world.level,
  };
  return { result, trace, summary };
}
