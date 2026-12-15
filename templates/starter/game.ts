import type { Game } from "simwren";

export type Move = 1 | 2 | "restart";
export type State = { lights: number; turn: number; winner: number | null };

export const game: Game<State, Move> = {
  slots: 2,
  tickMs: 100,
  initial: () => ({ lights: 11, turn: 0, winner: null }),
  accepts(value): value is Move {
    return value === 1 || value === 2 || value === "restart";
  },
  legal(state, slot, move) {
    if (move === "restart") return state.winner !== null;
    return state.winner === null && slot === state.turn && move <= state.lights;
  },
  step(state, inputs) {
    if (inputs.includes("restart")) return this.initial();
    const move = inputs[state.turn];
    if (move !== 1 && move !== 2) return { ...state };
    const lights = state.lights - move;
    return { lights, turn: 1 - state.turn, winner: lights === 0 ? state.turn : null };
  },
};
