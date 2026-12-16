import type { Game } from "simwren";

export type State = { lights: number; turn: number; winner: number | null; match: string; step: number };
export type Move = { match: string; step: number; take: 1 | 2 | "restart" };

export const game: Game<State, Move> = {
  slots: 2,
  tickMs: 100,
  initial: () => ({ lights: 11, turn: 0, winner: null, match: "offline", step: 0 }),
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3)
      return false;
    const { match, step, take } = value as Partial<Move>;
    return (
      typeof match === "string" &&
      Number.isSafeInteger(step) &&
      (take === 1 || take === 2 || take === "restart")
    );
  },
  legal(state, slot, move) {
    if (move.match !== state.match || move.step !== state.step) return false;
    if (move.take === "restart") return state.winner !== null;
    return state.winner === null && slot === state.turn && move.take <= state.lights;
  },
  step(state, inputs) {
    const next = { match: state.match, step: state.step + 1 };
    if (inputs.some(move => move?.take === "restart")) return { ...game.initial(), ...next };
    const take = inputs[state.turn]?.take;
    if (take !== 1 && take !== 2) return { ...state };
    const lights = state.lights - take;
    return { ...next, lights, turn: 1 - state.turn, winner: lights === 0 ? state.turn : null };
  },
};
