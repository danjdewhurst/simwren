import type { Snapshot } from "../../src/game.ts";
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
  // A bird walks one tile per tick. A longer jump is a new round or a missed snapshot, so show it at once.
  blend: (from, to, t) => ({
    ...to,
    birds: to.birds.map((bird, i) => {
      const before = from.birds[i];
      if (!before || Math.abs(bird.x - before.x) + Math.abs(bird.y - before.y) > 1) return bird;
      return { ...bird, x: before.x + (bird.x - before.x) * t, y: before.y + (bird.y - before.y) * t };
    }),
  }),
} satisfies PredictionOptions<Field, Point>;

/** How far one bird differs between two views, in tiles. */
export function distance(a: Field, b: Field, slot: number) {
  const first = a.birds[slot];
  const second = b.birds[slot];
  return first && second ? Math.abs(first.x - second.x) + Math.abs(first.y - second.y) : 0;
}

export type Mode = "off" | "smooth" | "predict";

/**
 * Choose the display for a #motion value. "off" shows each snapshot, "smooth" interpolates, and any other value
 * predicts and interpolates. Reduced motion keeps prediction but moves in whole tiles, unless the address names a mode.
 */
export function displayOptions(mode: string | null, reduceMotion = false) {
  const { tickMs, predict, blend } = motion;
  if (mode === "off") return { options: { tickMs }, label: "Prediction off" };
  if (mode === "smooth") return { options: { tickMs, blend }, label: "Smoothing only" };
  if (reduceMotion && mode !== "predict")
    return { options: { tickMs, predict }, label: "Prediction on, no smoothing" };
  return { options: { tickMs, predict, blend }, label: "Prediction on" };
}

export const names = ["Coral", "Sky"];

/** The text and seed come from the room. Only the birds come from the display, which can run ahead. */
export function scene({ slot, connected, state, names: given }: Snapshot<Field>, shown: Field) {
  const name = (i: number) => given?.[i] ?? names[i];
  return {
    birds: shown.birds,
    seed: state.seed,
    labels: state.birds.map(
      (bird, i) => name(i) + (i === slot ? " (you)" : "") + " · " + (connected[i] ? bird.score : "—"),
    ),
    message:
      state.winner !== null
        ? name(state.winner) + " wins! New round soon."
        : connected.every(Boolean)
          ? "Two players · Race for the gold seed."
          : "Solo practice · Open a second tab to start a match.",
  };
}

/** Trial: remember a tap even if the pointer moves before the next step. */
export type PointerCommand = Point & { button: "press" | "release" | "move" };
export const taps = {
  limit: 8,
  select(commands: readonly PointerCommand[]) {
    return commands.find(c => c.button === "press") ?? commands.at(-1) ?? null;
  },
};
