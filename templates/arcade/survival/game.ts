import type { Game } from "simwren";
export const moves = ["fish", "chop", "stoke", "reset"] as const;
export type Move = (typeof moves)[number];

function initial() {
  return { result: "play" as "play" | "lost" | "won", food: 4, wood: 1, heat: 6, hour: 0 };
}
export type State = ReturnType<typeof initial>;
export const solution: Move[] = [
  "fish",
  "stoke",
  "chop",
  "fish",
  "stoke",
  "chop",
  "fish",
  "stoke",
  "chop",
  "fish",
  "stoke",
  "fish",
];
export const game: Game<State, Move> = {
  slots: 1,
  tickMs: 100,
  initial,
  accepts: (value): value is Move => moves.some(move => move === value),
  legal: (s, _slot, move) => move !== "stoke" || s.wood > 0,
  step(state, [move]) {
    if (move === "reset") return initial();
    const s = { ...state };
    if (s.result !== "play") return s;

    if (!move) return s;
    if (move === "stoke" && !s.wood) return s;
    if (move === "fish") s.food = Math.min(8, s.food + 4);
    if (move === "chop") s.wood += 2;
    if (move === "stoke") {
      s.wood--;
      s.heat = Math.min(9, s.heat + 5);
    }
    s.hour++;
    s.food--;
    s.heat = Math.max(0, s.heat - (s.hour % 3 === 0 ? 2 : 1));
    if (!s.food || !s.heat) s.result = "lost";
    else if (s.hour === 12) s.result = "won";

    return s;
  },
};
