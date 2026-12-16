import type { PredictionOptions } from "../../src/predict.ts";
import { game, type Field, type Point } from "./game.ts";

/** Seed Dash shares its whole field with both players, so the client can run the same rules. */
export const motion = {
  tickMs: game.tickMs,
  // Other birds keep their known destinations. The room corrects them when their players choose new ones.
  predict: (state, slot, input) =>
    game.step(
      state,
      state.birds.map((_, i) => (i === slot ? input : null)),
    ),
  // A bird walks one tile per tick. A longer jump is a new round, so show it at once.
  blend: (from, to, t) => ({
    ...to,
    birds: to.birds.map((bird, i) => {
      const before = from.birds[i];
      if (!before || Math.abs(bird.x - before.x) + Math.abs(bird.y - before.y) > 1) return bird;
      return { ...bird, x: before.x + (bird.x - before.x) * t, y: before.y + (bird.y - before.y) * t };
    }),
  }),
  distance: (a, b, slot) => {
    const first = a.birds[slot];
    const second = b.birds[slot];
    return first && second ? Math.abs(first.x - second.x) + Math.abs(first.y - second.y) : 0;
  },
} satisfies PredictionOptions<Field, Point>;
