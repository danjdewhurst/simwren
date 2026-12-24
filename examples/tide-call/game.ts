import { createHash } from "node:crypto";
import type { PrivateGame } from "../../src/game.ts";
import { anyOf, type CommandOf, command, integer, oneOf, text } from "../../src/input.ts";

type Pair<T> = [T, T];
type Tide = "flood" | "ebb";

const dealId = text({ min: 64, max: 64, pattern: /^[a-f0-9]+$/ });
const choice = command({ dealId, round: integer(1, 5), card: integer(1, 15) });
/** Ask for another match in the same room. The next deal needs a request from both players. */
const rematch = command({ dealId, rematch: oneOf(true) });
const commands = anyOf(choice, rematch);

export type Choice = CommandOf<typeof choice>;
export type Rematch = CommandOf<typeof rematch>;
export type Command = CommandOf<typeof commands>;

interface Table {
  dealId: string;
  round: number;
  scores: Pair<number>;
  last: { round: number; cards: Pair<number>; winner: number } | null;
  winner: number | null;
  /** Who asked for another match, in slot order. */
  rematch: Pair<boolean>;
}

export interface Deal extends Table {
  seed: string;
  /** Matches dealt from this seed, starting at 1. */
  match: number;
  hands: Pair<number[]>;
  pending: Pair<number | null>;
}

export interface View extends Table {
  tide: Tide;
  hand: number[];
  pending: number | null;
  actions: Choice[];
}

export const defaultSeed = "harbour";

export function isSeed(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

function deal(seed: string, match = 1): Deal {
  // Separate the public ID from the private shuffle keys. Never publish the seed.
  // The first match keeps its original key, so a seed always starts with the same deal.
  const scope = match === 1 ? seed : `${seed}:${match}`;
  const key = (label: string) => createHash("sha256").update(`tide-call:1:${scope}:${label}`).digest("hex");
  const deck = Array.from({ length: 15 }, (_, i) => ({ card: i + 1, key: key(String(i + 1)) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.card - b.card))
    .map(entry => entry.card);
  const hand = (start: number) => deck.slice(start, start + 5).sort((a, b) => a - b);
  return {
    seed,
    match,
    dealId: key("id"),
    round: 1,
    hands: [hand(0), hand(5)],
    pending: [null, null],
    scores: [0, 0],
    last: null,
    winner: null,
    rematch: [false, false],
  };
}

function tide(round: number): Tide {
  return round % 2 ? "flood" : "ebb";
}

function view(state: Deal, slot: number): View {
  const { dealId, round, scores, last, winner, rematch } = state;
  const hand = state.hands[slot]?.slice() ?? [];
  const pending = state.pending[slot] ?? null;
  return {
    dealId,
    round,
    tide: tide(round),
    scores: [...scores],
    last: structuredClone(last),
    winner,
    rematch: [...rematch],
    hand,
    pending,
    actions: winner === null && pending === null ? hand.map(card => ({ dealId, round, card })) : [],
  };
}

function legal(state: Deal, slot: number, command: Command): boolean {
  // Each deal has its own ID, so no command from a finished match can reach the next one.
  if (state.dealId !== command.dealId) return false;
  if ("rematch" in command) return state.winner !== null && state.rematch[slot] === false;
  return (
    state.winner === null &&
    state.round === command.round &&
    state.pending[slot] === null &&
    state.hands[slot]?.includes(command.card) === true
  );
}

function step(state: Deal, inputs: readonly (Command | null)[]): Deal {
  const next = structuredClone(state);
  for (const slot of [0, 1]) {
    const command = inputs[slot];
    if (!command || !legal(state, slot, command)) continue;
    if ("rematch" in command) next.rematch[slot] = true;
    else next.pending[slot] = command.card;
  }
  if (next.rematch.every(Boolean)) return deal(state.seed, state.match + 1);
  const [left, right] = next.pending;
  if (left === null || right === null) return next;

  const leftWins = tide(state.round) === "flood" ? left > right : left < right;
  const winner = leftWins ? 0 : 1;
  next.last = { round: state.round, cards: [left, right], winner };
  next.hands = [next.hands[0].filter(card => card !== left), next.hands[1].filter(card => card !== right)];
  next.pending = [null, null];
  next.scores[winner]++;
  if (state.round === 5) next.winner = next.scores[0] > next.scores[1] ? 0 : 1;
  else next.round++;
  return next;
}

/** Supply a fresh, unpredictable seed for each live roster. Short seeds are for offline tests only. */
export function createTideCall(seed: string): PrivateGame<Deal, Command, View> {
  if (!isSeed(seed))
    throw new RangeError("Use 1–64 ASCII letters, digits, underscores or hyphens for the deal seed.");
  return { slots: 2, tickMs: 100, initial: () => deal(seed), view, ...commands, legal, step };
}
