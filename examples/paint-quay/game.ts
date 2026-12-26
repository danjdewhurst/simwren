import type { PrivateGame } from "../../src/game.ts";
import { createRandom } from "../../src/random.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";

export type Point = { x: number; y: number };
export type Painter = Point & { active: boolean };
/** One line of a result. `gone` means that a new player has taken the seat since the round ended. */
export type Standing = { slot: number; score: number; place: number; gone: boolean };
/**
 * Every player sees everything except the random position. That stops only a direct read. A modified client can
 * compute the position from the pots it has seen, because `simwren/random` is predictable. Foggy Pane shows how to
 * keep a real secret.
 */
export type View = {
  /** One character for each tile, row by row: the slot that painted it, or a dot. */
  owners: string;
  players: Painter[];
  pots: Point[];
  /** Ticks left in the round. It waits at `roundTicks` for a second painter, then runs until the round ends. */
  clock: number;
  /** Ticks left to show the result, or 0 during a round. */
  rest: number;
  round: number;
  /** The result of the round that just ended, or empty during a round. Seat changes do not change its scores. */
  result: Standing[];
};
export type State = View & { random: number };
export type Move = keyof typeof moves;

export const columns = 20;
export const rows = 14;
export const slots = 8;
export const roundTicks = 600;
export const resultTicks = 80;
export const bare = ".";
const potCount = 3;

export const moves = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
// One place for each slot, so there is always a free one.
const spawns: readonly Point[] = [
  { x: 3, y: 3 },
  { x: 16, y: 10 },
  { x: 16, y: 3 },
  { x: 3, y: 10 },
  { x: 10, y: 2 },
  { x: 9, y: 11 },
  { x: 7, y: 7 },
  { x: 12, y: 6 },
];

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const inside = ({ x, y }: Point) => x >= 0 && y >= 0 && x < columns && y < rows;
export const cellOf = ({ x, y }: Point) => y * columns + x;

/** Count the tiles of each slot. */
export function tally(owners: string) {
  const scores = Array<number>(slots).fill(0);
  for (const owner of owners) if (owner !== bare) scores[Number(owner)] = (scores[Number(owner)] ?? 0) + 1;
  return scores;
}

/** List the painters in the round by score. Equal scores share a place. */
export function standings({ owners, players }: Pick<View, "owners" | "players">): Standing[] {
  const scores = tally(owners);
  return scores
    .map((score, slot) => ({
      slot,
      score,
      place: 1 + scores.filter(other => other > score).length,
      gone: false,
    }))
    .filter(({ slot, score }) => score > 0 || players[slot]?.active)
    .sort((a, b) => b.score - a.score || a.slot - b.slot);
}

/** Tell whether the result includes this player, and not only an earlier player in the same seat. */
export const inResult = ({ result }: View, slot: number) =>
  result.some(line => line.slot === slot && !line.gone);

/** Fill the list up to three pots, away from the painters and the other pots. */
function placePots(pots: readonly Point[], players: readonly Painter[], position: number) {
  const random = createRandom(position);
  const placed = [...pots];
  while (placed.length < potCount) {
    const taken = [...placed, ...players.filter(player => player.active)];
    const free: Point[] = [];
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < columns; x++) if (!taken.some(tile => same(tile, { x, y }))) free.push({ x, y });
    placed.push(random.pick(free));
  }
  return { pots: placed, random: random.state };
}

function startRound(active: readonly boolean[], round: number, random: number): State {
  const players = spawns.map((spawn, slot) => ({ ...spawn, active: active[slot] ?? false }));
  return {
    owners: bare.repeat(columns * rows),
    players,
    clock: roundTicks,
    rest: 0,
    round,
    result: [],
    ...placePots([], players, random),
  };
}

/** Start with empty seats, as a room does. Bots need `active` painters, because they join no room. */
export const initial = (seed = 1, active = 0) =>
  startRound(
    spawns.map((_, slot) => slot < active),
    1,
    seed,
  );

/** Move each painter at most one tile and paint the tiles that they enter. */
export function walk<Shown extends View>(state: Shown, inputs: readonly (Move | null)[]): Shown {
  const { players } = state;
  const goals = players.map((player, slot): Point => {
    const input = inputs[slot];
    if (!input || !player.active) return player;
    const goal = { x: player.x + moves[input].x, y: player.y + moves[input].y };
    return inside(goal) ? goal : player;
  });
  // A painter who stays keeps the tile. Otherwise the lower slot wins it. A painter who has to stay can block
  // another one, so repeat. Two painters can swap places.
  for (let settled = false; !settled; ) {
    settled = true;
    goals.forEach((goal, slot) => {
      const player = players[slot];
      if (!player?.active || goal === player) return;
      const blocked = goals.some(
        (other, i) =>
          i !== slot && players[i]?.active && same(other, goal) && (i < slot || other === players[i]),
      );
      if (!blocked) return;
      goals[slot] = player;
      settled = false;
    });
  }
  const owners = [...state.owners];
  goals.forEach((goal, slot) => {
    if (goal !== players[slot]) owners[cellOf(goal)] = String(slot);
  });
  return {
    ...state,
    owners: owners.join(""),
    players: goals.map(({ x, y }, slot) => ({ x, y, active: players[slot]?.active ?? false })),
  };
}

/** Empty the pots under the painters. The lower slot wins a tile that two splashes reach. */
function splash(state: State): State {
  const { players, pots } = state;
  const owners = [...state.owners];
  const left = pots.filter(pot => !players.some(player => player.active && same(player, pot)));
  if (left.length === pots.length) return state;
  for (let slot = slots - 1; slot >= 0; slot--) {
    const player = players[slot];
    if (!player?.active || !pots.some(pot => same(pot, player))) continue;
    for (let y = player.y - 1; y <= player.y + 1; y++)
      for (let x = player.x - 1; x <= player.x + 1; x++)
        if (inside({ x, y })) owners[cellOf({ x, y })] = String(slot);
  }
  // Each painter keeps their own tile underfoot, even inside the splash of a rival.
  players.forEach((player, slot) => {
    if (player.active && state.owners[cellOf(player)] === String(slot)) owners[cellOf(player)] = String(slot);
  });
  return { ...state, owners: owners.join(""), ...placePots(left, players, state.random) };
}

const canMove = (state: View, slot: number) => !state.rest && state.players[slot]?.active === true;

export const game: PrivateGame<State, Move, View> = {
  slots,
  tickMs: 100,
  initial: () => initial(),
  view: ({ random: _random, ...view }) => view,
  accepts: (value): value is Move => typeof value === "string" && Object.hasOwn(moves, value),
  legal: canMove,
  step(state, inputs) {
    if (state.rest > 1) return { ...state, rest: state.rest - 1 };
    const active = state.players.map(player => player.active);
    if (state.rest) return startRound(active, state.round + 1, state.random);
    const next = splash(walk(state, inputs));
    // Only practice stops the clock. A round that started ends on time, also after the rivals drop.
    const started = state.clock < roundTicks || active.filter(Boolean).length > 1;
    const clock = state.clock - Number(started);
    return clock ? { ...next, clock } : { ...next, clock, rest: resultTicks, result: standings(next) };
  },
};

/** Show this player's own step before the room confirms it. */
export const predict = (view: View, slot: number, input: Move | null) =>
  input && canMove(view, slot)
    ? walk(
        view,
        view.players.map((_, i) => (i === slot ? input : null)),
      )
    : view;

/**
 * Seat changes between steps. Paint stays when a painter drops, and goes when a new player takes the seat.
 * During a result all paint stays, because the next round clears it.
 */
export const roster: NonNullable<RoomOptions<State, Move>["roster"]> = (state, slot, change) => {
  const player = state.players[slot];
  if (!player) throw new RangeError("Unknown Paint the Quay seat.");
  const seat = (next: Painter) => state.players.map((other, i) => (i === slot ? next : other));
  if (change === "disconnected") return { ...state, players: seat({ ...player, active: false }) };

  const others = state.players.filter((other, i) => i !== slot && other.active);
  const free = (tile: Point) => !others.some(other => same(other, tile));
  const home = [...spawns.slice(slot), ...spawns].find(free) ?? player;
  const { x, y } = change === "resumed" && free(player) ? player : home;
  const players = seat({ x, y, active: true });
  // A painter alone could practise without a clock, so a round starts on a clean quay.
  if (others.length && state.clock === roundTicks)
    return startRound(
      players.map(({ active }) => active),
      state.round,
      state.random,
    );
  if (change === "resumed") return { ...state, players };
  if (state.rest) {
    const result = state.result.map(line => (line.slot === slot ? { ...line, gone: true } : line));
    return { ...state, players, result };
  }
  return { ...state, players, owners: state.owners.replaceAll(String(slot), bare) };
};

/** Return a reason if the state breaks a rule that every match must keep. */
export function invariant({ owners, players, pots, clock, rest, result }: State) {
  if (owners.length !== columns * rows || !/^[0-7.]*$/.test(owners)) return "the grid is damaged";
  const painted = [...owners].filter(owner => owner !== bare).length;
  if (tally(owners).reduce((sum, score) => sum + score, 0) !== painted) return "the scores miss some paint";
  if (players.length !== slots || ![...players, ...pots].every(inside))
    return "a painter or pot left the quay";
  const active = players.filter(player => player.active);
  for (const tiles of [active, pots])
    if (new Set(tiles.map(cellOf)).size !== tiles.length) return "two painters or pots share a tile";
  if (pots.length !== potCount) return `there are ${pots.length} pots`;
  if (clock < 0 || clock > roundTicks || rest < 0 || rest > resultTicks) return "the clock is out of range";
  if ((clock === 0) !== rest > 0 || (!rest && result.length)) return "the result does not follow the round";
  const scores = tally(owners);
  if (result.some(({ slot, score }) => score !== scores[slot])) return "the result differs from the paint";
  return undefined;
}
