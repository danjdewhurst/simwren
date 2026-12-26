import assert from "node:assert/strict";
import { game, initial, type Move, type State } from "../examples/castle-crash/game.ts";

export const move: Move = { match: 0, round: 0, aim: 0, power: 65, weapon: 0, turn: 0 };

export function advance(state: State, ticks: number) {
  for (let i = 0; i < ticks; i++) state = game.step(state, [null, null]);
  return state;
}

/** The start of a round for each starter. */
export const starts = [initial(0, 0), initial(0, 1)] as const;
const landings = new Map<State, Map<string, State>>();

/** Fire for the player whose turn it is and wait for the landing. Tests share the result of an equal shot. */
export function shoot(state: State, shot: Partial<Move>) {
  const { match, round, turn } = state.view;
  const command = { ...move, ...shot, match, round, turn };
  const known = landings.get(state) ?? new Map<string, State>();
  landings.set(state, known);
  const key = JSON.stringify(command);
  let landed = known.get(key);
  if (!landed) {
    const straight = state === starts[0] && command.aim === 0 && command.power === move.power;
    const inputs = turn % 2 === 0 ? [command, null] : [null, command];
    landed = straight ? flight(command.weapon)(99) : advance(game.step(state, inputs), 99);
    known.set(key, landed);
  }
  assert.equal(landed.view.elapsed, 0);
  return landed;
}
// The weakest shot falls into the sea. A boulder at power 90 hits the crown itself.
export const miss = { power: 0 };
export const sink = { power: 90 };

const flights = new Map<number, State[]>();
/** Every state of a straight first shot, from its launch to the hand-over at index 99. Tests share the result. */
export function flight(weapon: number) {
  let states = flights.get(weapon);
  if (!states) {
    let state = game.step(starts[0], [{ ...move, weapon }, null]);
    states = [state];
    while (states.length < 100) {
      state = game.step(state, [null, null]);
      states.push(state);
    }
    flights.set(weapon, states);
  }
  return (tick: number) => states[tick] as State;
}
