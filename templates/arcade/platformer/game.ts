import type { Game } from "simwren";
export const moves = ["left", "right", "jump", "reset"] as const;
export type Move = (typeof moves)[number];
const gaps = [2, 3, 6, 7, 10, 11];

function initial() {
  return { result: "play" as "play" | "lost" | "won", gaps: [...gaps], x: 0, air: 0, direction: 1 };
}
export type State = ReturnType<typeof initial>;
export const solution: (Move | null)[] = [
  "right",
  "jump",
  null,
  null,
  "right",
  "jump",
  null,
  null,
  "right",
  "jump",
  null,
  null,
  "right",
  "right",
];
export const game: Game<State, Move> = {
  slots: 1,
  tickMs: 100,
  initial,
  accepts: (value): value is Move => moves.some(move => move === value),
  step(state, [move]) {
    if (move === "reset") return initial();
    const s = { ...state };
    if (s.result !== "play") return s;

    if (!s.air && move === "jump") s.air = 3;
    if (s.air) {
      s.x += s.direction;
      s.air--;
    } else if (move === "left" || move === "right") {
      s.direction = move === "left" ? -1 : 1;
      s.x += s.direction;
    }
    s.x = Math.max(0, Math.min(14, s.x));
    if (!s.air) {
      if (s.gaps.includes(s.x)) s.result = "lost";
      if (s.x === 14) s.result = "won";
    }

    return s;
  },
};
