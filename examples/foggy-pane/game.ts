import { createHmac } from "node:crypto";
import type { PrivateGame } from "../../src/game.ts";
import { anyOf, type CommandOf, command, flag, integer, oneOf, text } from "../../src/input.ts";
import { createRandom } from "../../src/random.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import {
  applyInk,
  maxGuess,
  maxPoints,
  maxStrokes,
  needed,
  pointsIn,
  slots,
  type Stroke,
  strokePoints,
  tickMs,
} from "./ink.ts";
import { plurals, words } from "./words.ts";

export const turnTicks = 600;
export const revealTicks = 60;
/**
 * The turn ends without points when the drawer is away for this long. It waits this long for a guesser too,
 * so a reload does not end it.
 */
export const awayTicks = 100;
/** Time between two guesses of one player, so a program cannot try the whole word list. */
export const guessTicks = 10;
const logLines = 40;

/** One guess. A correct or close one has no text, because every player can read this log. */
export type Guess = { id: string; slot: number; kind: "miss" | "close" | "found"; text: string };
/** One line of the final result. `gone` means that a new player has taken the seat since then. */
export type Standing = { slot: number; score: number; place: number; gone: boolean };
export type Player = {
  active: boolean;
  score: number;
  /** Points of this turn. They count only when the turn ends well. */
  gain: number;
  found: boolean;
  /** The commands of this player that counted in this turn. */
  sent: number;
  wait: number;
  /** Ticks since this player lost the connection, up to `awayTicks`. */
  away: number;
};
type Public = {
  phase: "lobby" | "draw" | "reveal" | "final";
  round: number;
  /** This number never repeats in a room, so a late command cannot reach another turn. */
  turn: number;
  /** The slot that draws, or -1. */
  drawer: number;
  clock: number;
  /** Ticks since the drawer lost the connection. */
  away: number;
  /** The slots that still draw in this round. */
  order: number[];
  ending: "" | "time" | "all" | "away";
  result: Standing[];
};
export type State = Public & {
  players: Player[];
  strokes: readonly Stroke[];
  log: Guess[];
  guesses: number;
  word: string;
  /** All words in the order of this pass. */
  deck: readonly string[];
  /** The host makes this value for each room. It gives the order of the later passes. */
  secret: string;
};
export type View = Public & {
  /** The word for the drawer, and for everyone after the turn. Otherwise it is empty. */
  word: string;
  /** The length of each part of the word. */
  letters: number[];
  scores: number[];
  gains: number[];
  found: boolean[];
  /** The commands of this player that counted in this turn. No other player's count is here. */
  sent: number;
  /** The host sends only the changes in this list. */
  entities: (Stroke | Guess)[];
};

const mark = { turn: integer(0, 1e9), n: integer(0, 1e9) };
const move = anyOf(
  "start",
  command({
    ...mark,
    line: text({ max: strokePoints * 4, pattern: /^(?:[\w-]{4})+$/ }),
    wide: flag(),
    more: flag(),
  }),
  command({ ...mark, tool: oneOf("undo", "clear") }),
  // One letter at least, and no control or invisible characters.
  command({ ...mark, guess: text({ max: maxGuess, pattern: /^\P{C}*\p{L}\P{C}*$/u }) }),
);
export type Move = CommandOf<typeof move>;

const plain = (value: string) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

/** Tell whether one added, missing or different letter separates two texts. */
function oneApart(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  return Math.max(a.length, b.length) - start - end <= 1;
}

/** The word and its plurals. The score and the log use the same list, so no accepted text can be in the log. */
export function forms(word: string) {
  const all = [word, `${word}s`, ...(plurals[word] ?? [])];
  if (/(?:[sxzo]|ch|sh)$/.test(word)) all.push(`${word}es`);
  if (/[^aeiou]y$/.test(word)) all.push(`${word.slice(0, -1)}ies`);
  return all.map(plain);
}

/** Judge a guess. A close one includes each text that would give the word to the other players. */
export function judge(guess: string, word: string): Guess["kind"] {
  const goals = forms(word);
  const said = plain(guess);
  const short = plain(guess.trim().replace(/^(?:an?|the)\s+/i, ""));
  if (goals.includes(said) || goals.includes(short)) return "found";
  return goals.some(goal => said.includes(goal) || oneApart(short, goal)) ? "close" : "miss";
}

/** Order the words for one pass. Nobody can compute this without the secret, also after a whole pass. */
export function secretDeck(deck: readonly string[], secret: string, pass: number) {
  const key = (word: string) => createHmac("sha256", secret).update(`${pass}:${word}`).digest("hex");
  const keys = new Map(deck.map(word => [word, key(word)]));
  return [...deck].sort((a, b) => ((keys.get(a) ?? "") < (keys.get(b) ?? "") ? -1 : 1));
}

const fresh = (active: boolean, score = 0): Player => ({
  active,
  score,
  gain: 0,
  found: false,
  sent: 0,
  wait: 0,
  // The turn does not wait for an empty seat or for a player who is away when it starts.
  away: active ? 0 : awayTicks,
});
const count = (state: State) => state.players.filter(({ active }) => active).length;

/** Start with empty seats, as a room does. Bots need `active` players, because they join no room. */
export const initial = (deck: readonly string[] = words, active = 0, secret = ""): State => ({
  phase: "lobby",
  round: 0,
  turn: 0,
  drawer: -1,
  clock: 0,
  away: 0,
  order: [],
  ending: "",
  result: [],
  players: Array.from({ length: slots }, (_, slot) => fresh(slot < active)),
  strokes: [],
  log: [],
  guesses: 0,
  word: "",
  deck,
  secret,
});
export const shuffled = (seed: number) => createRandom(seed).shuffle(words);

function finish(state: State): State {
  const { players } = state;
  const result = players
    .map(({ score }, slot) => ({
      slot,
      score,
      place: 1 + players.filter(other => other.score > score).length,
      gone: false,
    }))
    .filter(({ slot, score }) => score || players[slot]?.active)
    .sort((a, b) => a.place - b.place || a.slot - b.slot);
  return {
    ...state,
    phase: "final",
    drawer: -1,
    clock: 0,
    word: "",
    strokes: [],
    log: [],
    order: [],
    result,
  };
}

/** The next player in the order who is here draws. An absent one keeps the place in the order. */
function nextTurn(state: State): State {
  const drawer = state.order.find(slot => state.players[slot]?.active);
  if (drawer === undefined || count(state) < 2) return finish(state);
  let { deck } = state;
  const place = state.turn % deck.length;
  if (state.turn && !place) {
    const last = deck.at(-1);
    deck = secretDeck(deck, state.secret, state.turn / deck.length);
    // The last word of one pass must not be the first of the next.
    const [first = "", ...rest] = deck;
    if (first === last) deck = [...rest, first];
  }
  return {
    ...state,
    deck,
    phase: "draw",
    turn: state.turn + 1,
    drawer,
    clock: turnTicks,
    away: 0,
    ending: "",
    order: state.order.filter(slot => slot !== drawer),
    players: state.players.map(({ active, score }) => fresh(active, score)),
    strokes: [],
    log: [],
    word: deck[place] ?? "",
  };
}

function endTurn(state: State, ending: "time" | "all" | "away"): State {
  const counts = ending !== "away";
  return {
    ...state,
    phase: "reveal",
    clock: revealTicks,
    ending,
    players: state.players.map(player => ({
      ...player,
      gain: counts ? player.gain : 0,
      score: player.score + (counts ? player.gain : 0),
    })),
  };
}

/** Points for a correct guess: 100 at the start of the turn, 50 at the end. */
export const pointsAt = (clock: number) => 50 + Math.ceil((50 * clock) / turnTicks);
export const drawerPoints = 25;

function play(state: State, inputs: readonly (Move | null)[]): State {
  const players = state.players.map(player => ({
    ...player,
    wait: Math.max(0, player.wait - 1),
    away: player.active ? 0 : Math.min(awayTicks, player.away + 1),
  }));
  let { strokes, guesses } = state;
  const log = [...state.log];
  inputs.forEach((input, slot) => {
    const player = players[slot];
    if (!player || !input || input === "start") return;
    player.sent++;
    if (!("guess" in input)) {
      strokes = applyInk(strokes, "tool" in input ? input.tool : input);
      return;
    }
    const kind = judge(input.guess, state.word);
    log.push({ id: `g${++guesses}`, slot, kind, text: kind === "miss" ? input.guess.trim() : "" });
    player.wait = guessTicks;
    if (kind !== "found") return;
    player.found = true;
    player.gain = pointsAt(state.clock);
    const drawer = players[state.drawer];
    if (drawer) drawer.gain += drawerPoints;
  });
  const here = players[state.drawer]?.active;
  const next: State = {
    ...state,
    players,
    strokes,
    guesses,
    log: log.slice(-logLines),
    clock: state.clock - 1,
    away: here ? 0 : state.away + 1,
  };
  const guessers = players.filter(({ away }, slot) => away < awayTicks && slot !== state.drawer);
  if (guessers.length && guessers.every(({ found }) => found)) return endTurn(next, "all");
  if (next.away >= awayTicks) return endTurn(next, "away");
  return next.clock ? next : endTurn(next, "time");
}

export const game: PrivateGame<State, Move, View> = {
  ...move,
  slots,
  tickMs,
  initial: () => initial(),
  /** Build the view from public fields only. The word, the deck and other secrets need a reason to be here. */
  view({ players, strokes, log, guesses: _guesses, deck: _deck, secret: _secret, word, ...open }, slot) {
    return {
      ...open,
      word: open.phase === "reveal" || (open.phase === "draw" && slot === open.drawer) ? word : "",
      letters: word ? word.split(" ").map(part => part.length) : [],
      scores: players.map(({ score }) => score),
      gains: players.map(({ gain }) => gain),
      found: players.map(({ found }) => found),
      sent: players[slot]?.sent ?? 0,
      entities: [...strokes, ...log],
    };
  },
  legal(state, slot, input) {
    const player = state.players[slot];
    if (!player?.active) return false;
    if (input === "start")
      return (state.phase === "lobby" || state.phase === "final") && count(state) >= needed;
    // The count makes a repeated command harmless, so the page can send a lost one again.
    if (state.phase !== "draw" || input.turn !== state.turn || input.n !== player.sent) return false;
    if ("guess" in input) return slot !== state.drawer && !player.found && !player.wait;
    return slot === state.drawer;
  },
  step(state, inputs) {
    if (state.phase === "draw") return play(state, inputs);
    if (state.phase === "reveal")
      return state.clock > 1 ? { ...state, clock: state.clock - 1 } : nextTurn(state);
    if (!inputs.includes("start")) return state;
    // Each player who is here now draws once in this round.
    return nextTurn({
      ...state,
      round: state.round + 1,
      order: state.players.flatMap(({ active }, slot) => (active ? [slot] : [])),
      players: state.players.map(({ active }) => fresh(active)),
      result: [],
    });
  },
};

/** Seat changes between steps. A returning player keeps everything. A new one guesses now and draws later. */
export const roster: NonNullable<RoomOptions<State, Move>["roster"]> = (state, slot, change) => {
  const player = state.players[slot];
  if (!player) throw new RangeError("Unknown Foggy Pane seat.");
  const seat = (next: Player) => state.players.map((other, i) => (i === slot ? next : other));
  if (change !== "joined") return { ...state, players: seat({ ...player, active: change === "resumed" }) };
  // The new player must not see the word of the lost drawer, so that turn ends first.
  const next = state.phase === "draw" && slot === state.drawer ? endTurn(state, "away") : state;
  return {
    ...next,
    players: next.players.map((other, i) => (i === slot ? fresh(true) : other)),
    order: next.order.filter(other => other !== slot),
    log: next.log.filter(line => line.slot !== slot),
    result: next.result.map(line => (line.slot === slot ? { ...line, gone: true } : line)),
  };
};

/** Return a reason if the state breaks a rule that every match must keep. Never put the word in a reason. */
export function invariant(state: State) {
  const { phase, players, strokes, log, clock, drawer, word, order, away, result } = state;
  const live = phase === "draw" || phase === "reveal";
  if (players.length !== slots) return "a seat is missing";
  if (live !== drawer >= 0 || live !== word.length > 0) return "a turn needs a drawer and a word";
  if (clock < 0 || clock > (phase === "draw" ? turnTicks : revealTicks) || live !== clock > 0)
    return "the clock is out of range";
  if (away > awayTicks) return "the turn outlived its drawer";
  if (pointsIn(strokes) > maxPoints || strokes.length > maxStrokes) return "the pane has too much ink";
  if (strokes.some(({ points }) => !points || points.length > strokePoints * 4))
    return "a stroke is too long";
  if (new Set(strokes.map(({ id }) => id)).size !== strokes.length) return "two strokes share an ID";
  if (!live && (strokes.length || log.length)) return "the pane is not clean";
  if (order.includes(drawer) || new Set(order).size !== order.length) return "a player draws twice";
  if (players[drawer]?.found) return "the drawer guessed";
  if (log.some(({ kind, text }) => (kind === "miss") !== text.length > 0)) return "the log shows a secret";
  if (live && log.some(({ text }) => forms(word).some(form => plain(text).includes(form))))
    return "the log shows the word";
  if ((phase === "final") !== result.length > 0) return "the result does not follow the round";
  return undefined;
}
