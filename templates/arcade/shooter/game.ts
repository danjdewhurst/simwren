import type { Game } from "simwren";
export const moves = ["left", "right", "fire", "reset"] as const;
export type Move = (typeof moves)[number];

function initial() {
  return {
    result: "play" as "play" | "lost" | "won",
    lane: 2,
    targets: [0, 2, 4, 1, 3],
    budget: 14,
    turn: 0,
    beam: false,
  };
}
export type State = ReturnType<typeof initial>;
export const solution: Move[] = [
  "fire",
  "left",
  "fire",
  "left",
  "fire",
  "right",
  "right",
  "right",
  "fire",
  "right",
  "fire",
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

    if (!move) return s;
    s.beam = move === "fire";
    if (s.beam) s.targets = s.targets.filter(lane => lane !== s.lane);
    if (move === "left" && s.lane > 0) s.lane--;
    if (move === "right" && s.lane < 4) s.lane++;
    s.turn++;
    if (!s.targets.length) s.result = "won";
    else if (s.turn >= s.budget) s.result = "lost";

    return s;
  },
};
