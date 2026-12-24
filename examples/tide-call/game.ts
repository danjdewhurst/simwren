import { createHash } from "node:crypto";
import type { PrivateGame } from "../../src/game.ts";

type Pair<T> = [T, T];
type Tide = "flood" | "ebb";

export interface Choice {
  dealId: string;
  round: number;
  card: number;
}

/** Ask for another match in the same room. The next deal needs a request from both players. */
export interface Rematch {
  dealId: string;
  rematch: true;
}

export type Command = Choice | Rematch;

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

function accepts(value: unknown): value is Command {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { dealId, round, card, rematch } = value as Partial<Choice & Rematch>;
  if (!Object.hasOwn(value, "dealId") || typeof dealId !== "string" || !/^[a-f0-9]{64}$/.test(dealId))
    return false;
  const fields = Object.keys(value).length;
  if (Object.hasOwn(value, "rematch")) return fields === 2 && rematch === true;
  return (
    fields === 3 &&
    Object.hasOwn(value, "round") &&
    typeof round === "number" &&
    Number.isInteger(round) &&
    round >= 1 &&
    round <= 5 &&
    Object.hasOwn(value, "card") &&
    typeof card === "number" &&
    Number.isInteger(card) &&
    card >= 1 &&
    card <= 15
  );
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
  return { slots: 2, tickMs: 100, initial: () => deal(seed), view, accepts, legal, step };
}
