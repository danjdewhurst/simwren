import { acceptsCommand, type Game } from "simwren";

type Direction = "north" | "east" | "south" | "west";
type Pair<T> = [T, T];
export type State = {
  match: string;
  score: number;
  targets: Pair<Direction> | null;
  choices: Pair<Direction | null>;
};
export type Move = { match: string; stage: number; direction: Direction };

const route: Pair<Direction>[] = [
  ["north", "east"],
  ["south", "west"],
  ["east", "south"],
];

function stage(match: string, score: number): State {
  const targets = route[score];
  return { match, score, targets: targets ? [...targets] : null, choices: [null, null] };
}

export const game: Game<State, Move> = {
  slots: 2,
  tickMs: 100,
  initial: () => stage("offline", 0),
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3)
      return false;
    const { match, stage, direction } = value as Partial<Move>;
    return (
      typeof match === "string" &&
      Number.isSafeInteger(stage) &&
      (direction === "north" || direction === "east" || direction === "south" || direction === "west")
    );
  },
  legal(state, slot, move) {
    return (
      (slot === 0 || slot === 1) &&
      state.targets !== null &&
      move.match === state.match &&
      move.stage === state.score
    );
  },
  step(state, inputs) {
    const choices: State["choices"] = [...state.choices];
    for (const slot of [0, 1] as const) {
      const input = inputs[slot];
      if (acceptsCommand(game, state, slot, input)) choices[slot] = input.direction;
    }
    if (state.targets?.every((target, i) => target === choices[i])) {
      return stage(state.match, state.score + 1);
    }
    return { ...state, choices };
  },
};
