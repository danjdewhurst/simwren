import type { Game } from "../../src/game.ts";
import { distanceFields } from "../../src/level.ts";
import { createRandom } from "../../src/random.ts";

export const columns = 15,
  rows = 9,
  cost = 10,
  refund = 6,
  range = 2.5,
  waves = 6,
  startLives = 10;
/** Ticks between shots and ticks to rest between waves. */
export const reload = 5,
  rest = 60;
/** Beetles enter on the left and walk to the nest on the right. */
export const entries = [1, 4, 7].map(y => y * columns);
export const nest = 4 * columns + columns - 1;
const rocks = new Set([3 * columns + 4, 5 * columns + 4, 2 * columns + 9, 6 * columns + 9]);

export const kinds = {
  scout: { hp: 3, pace: 3, bounty: 2 },
  shell: { hp: 9, pace: 6, bounty: 4 },
} as const;

export interface Thorn {
  cell: number;
  owner: number;
  /** Ticks to wait before the thorn can shoot. */
  wait: number;
}
export interface Beetle {
  id: number;
  kind: keyof typeof kinds;
  hp: number;
  maxHp: number;
  cell: number;
  /** The next cell and the ticks walked toward it. */
  to: number;
  walked: number;
}
export interface State {
  wave: number;
  /** Ticks until the wave starts. Zero while beetles arrive. */
  rest: number;
  /** Beetles still to enter in this wave. */
  coming: number;
  lives: number;
  coins: [number, number];
  thorns: Thorn[];
  beetles: Beetle[];
  /** Shots from this tick, for display only. */
  shots: { from: number; x: number; y: number }[];
  serial: number;
  /** Position of the random sequence. Every client can see it, so players could predict the next beetle. */
  random: number;
  outcome: "won" | "lost" | null;
}
export type Move = { build: number } | { sell: number } | "ready" | "restart";

const fields = distanceFields(columns, rows);

/** Look up the walk to the nest from any cell for one set of thorns. */
export function routes(cells: readonly number[]) {
  const taken = new Set(cells);
  return fields([nest], cell => rocks.has(cell) || taken.has(cell));
}

export const isRock = (cell: number) => rocks.has(cell);
const row = (cell: number) => Math.floor(cell / columns);

/** The place of a beetle in cells, between its cell and its next cell. */
export function position({ kind, cell, to, walked }: Beetle) {
  const share = walked / kinds[kind].pace;
  return {
    x: (cell % columns) + ((to % columns) - (cell % columns)) * share,
    y: row(cell) + (row(to) - row(cell)) * share,
  };
}

/** Return why a player cannot build on a cell, or null. Every entry and every beetle must keep a way to the nest. */
export function refusal(state: State, slot: number, cell: number): string | null {
  if (state.outcome) return "The round is over.";
  if (rocks.has(cell)) return "A rock is in the way.";
  if (cell === nest || entries.includes(cell)) return "Keep the gates and the nest clear.";
  if (state.thorns.some(thorn => thorn.cell === cell)) return "A thorn already grows here.";
  if (state.beetles.some(beetle => beetle.cell === cell || beetle.to === cell))
    return "A beetle is on this tile.";
  if ((state.coins[slot] ?? 0) < cost) return `You need ${cost} coins.`;
  const walk = routes([...state.thorns.map(thorn => thorn.cell), cell]);
  if (
    entries.some(entry => walk(entry).distance < 0) ||
    state.beetles.some(({ to }) => walk(to).distance < 0)
  )
    return "Leave a way through for the beetles.";
  return null;
}

const wholeCell = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < columns * rows;

export function initial(seed = 1): State {
  return {
    wave: 1,
    rest,
    coming: 0,
    lives: startLives,
    coins: [40, 40],
    thorns: [],
    beetles: [],
    shots: [],
    serial: 1,
    random: seed,
    outcome: null,
  };
}

function shoot(next: State) {
  const walk = routes(next.thorns.map(thorn => thorn.cell));
  // Aim at the beetle with the shortest walk left. Break a tie by age.
  const targets = next.beetles
    .map(beetle => ({ beetle, at: position(beetle), left: walk(beetle.to).distance }))
    .sort((a, b) => a.left - b.left || a.beetle.id - b.beetle.id);
  for (const thorn of next.thorns) {
    if (thorn.wait > 0) {
      thorn.wait--;
      continue;
    }
    const x = thorn.cell % columns,
      y = row(thorn.cell);
    const target = targets.find(
      ({ beetle, at }) => beetle.hp > 0 && (at.x - x) ** 2 + (at.y - y) ** 2 <= range ** 2,
    );
    if (!target) continue;
    const { beetle, at } = target;
    beetle.hp--;
    thorn.wait = reload - 1;
    next.shots.push({ from: thorn.cell, ...at });
    if (beetle.hp > 0) continue;
    // Both players share each bounty, so neither gains from taking the best tiles.
    const share = kinds[beetle.kind].bounty / 2;
    next.coins = [next.coins[0] + share, next.coins[1] + share];
  }
  next.beetles = next.beetles.filter(beetle => beetle.hp > 0);
}

function walkOn(next: State) {
  const walk = routes(next.thorns.map(thorn => thorn.cell));
  next.beetles = next.beetles.filter(beetle => {
    if (++beetle.walked < kinds[beetle.kind].pace) return true;
    beetle.walked = 0;
    beetle.cell = beetle.to;
    if (beetle.cell === nest) {
      next.lives = Math.max(0, next.lives - 1);
      return false;
    }
    beetle.to = walk(beetle.cell).next;
    return true;
  });
}

function enter(next: State) {
  const random = createRandom(next.random);
  const cell = random.pick(entries);
  // Shells first appear in wave 2 and grow more common.
  const kind = random.integer(10) < next.wave - 1 ? "shell" : "scout";
  next.random = random.state;
  const walk = routes(next.thorns.map(thorn => thorn.cell));
  const hp = kinds[kind].hp + next.wave - 1;
  next.beetles.push({ id: next.serial++, kind, hp, maxHp: hp, cell, to: walk(cell).next, walked: 0 });
  next.coming--;
}

export const game: Game<State, Move> = {
  slots: 2,
  tickMs: 100,
  initial: () => initial(),
  accepts(value): value is Move {
    if (value === "ready" || value === "restart") return true;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    if (Object.keys(value).length !== 1) return false;
    return wholeCell("build" in value ? value.build : "sell" in value ? value.sell : undefined);
  },
  legal(state, slot, move) {
    if (move === "restart") return state.outcome !== null;
    if (move === "ready") return state.outcome === null && state.rest > 0;
    if ("build" in move) return refusal(state, slot, move.build) === null;
    return !state.outcome && state.thorns.some(({ cell, owner }) => cell === move.sell && owner === slot);
  },
  step(state, inputs) {
    // Continue the sequence, so a new round brings different beetles.
    if (inputs.includes("restart")) return initial(state.random);
    if (state.outcome) return state;
    const next: State = {
      ...state,
      coins: [...state.coins],
      thorns: state.thorns.map(thorn => ({ ...thorn })),
      beetles: state.beetles.map(beetle => ({ ...beetle })),
      shots: [],
    };
    for (const [slot, move] of inputs.entries()) {
      if (move === null || typeof move === "string") continue;
      // The first player can take the tile or close the last way in the same tick. Check again.
      if ("build" in move) {
        if (refusal(next, slot, move.build)) continue;
        next.thorns.push({ cell: move.build, owner: slot, wait: 0 });
        next.coins[slot] = (next.coins[slot] ?? 0) - cost;
      } else {
        next.thorns = next.thorns.filter(thorn => thorn.cell !== move.sell);
        next.coins[slot] = (next.coins[slot] ?? 0) + refund;
      }
    }
    if (next.rest > 0) {
      for (const thorn of next.thorns) thorn.wait = Math.max(0, thorn.wait - 1);
      next.rest = inputs.includes("ready") ? 0 : next.rest - 1;
      if (next.rest === 0) next.coming = 4 + next.wave * 3;
      return next;
    }
    walkOn(next);
    // The next beetle enters once the last one has left its gate or died, so shells enter further apart.
    const last = next.beetles.at(-1);
    if (next.coming > 0 && !(last && entries.includes(last.cell))) enter(next);
    shoot(next);
    if (next.lives === 0) next.outcome = "lost";
    else if (next.coming === 0 && next.beetles.length === 0) {
      if (next.wave === waves) next.outcome = "won";
      else {
        next.wave++;
        next.rest = rest;
      }
    }
    return next;
  },
};

/** What must hold in every match, however the players act. */
export function invariant(state: State) {
  const walk = routes(state.thorns.map(thorn => thorn.cell));
  if (entries.some(entry => walk(entry).distance < 0)) return "A gate has no way to the nest";
  if (state.beetles.some(({ to }) => to !== nest && walk(to).distance < 0)) return "A beetle is trapped";
  if (state.coins.some(count => count < 0 || !Number.isInteger(count))) return "A purse is invalid";
  if (new Set(state.thorns.map(({ cell }) => cell)).size !== state.thorns.length)
    return "Two thorns share a tile";
  if (state.lives < 0) return "Lives fell below zero";
  return undefined;
}
