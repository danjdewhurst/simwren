import type { Game } from "../src/game.ts";
import type { SaveOptions, SaveStore } from "../src/server/saves.ts";

/** A two-player test game. Points are durable progress. The step counter is not. */
export interface Tally {
  points: number[];
  steps: number;
}
export interface Points {
  points: number;
}

export const tally: Game<Tally, number> = {
  slots: 2,
  tickMs: 20,
  initial: () => ({ points: [0, 0], steps: 0 }),
  accepts: (value): value is number => value === 1,
  step: (state, frame) => ({
    points: state.points.map((points, slot) => points + (frame[slot] ?? 0)),
    steps: state.steps + 1,
  }),
};

export function tallySaves(store: SaveStore): SaveOptions<Tally, Points> {
  return {
    store,
    gameId: "tally",
    progress: (state, slot) => ({ points: state.points[slot] ?? 0 }),
    accepts: (value): value is Points =>
      !!value &&
      typeof value === "object" &&
      Object.keys(value).join() === "points" &&
      Number.isSafeInteger((value as Points).points) &&
      (value as Points).points >= 0,
    restore: (state, slot, saved) => ({
      ...state,
      points: state.points.map((points, index) => (index === slot ? saved.points : points)),
    }),
  };
}
