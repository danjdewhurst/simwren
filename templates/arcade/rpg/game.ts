import type { Game } from "simwren";
export const moves = ["strike", "guard", "potion", "reset"] as const;
export type Move = (typeof moves)[number];

const attack = (turn: number) => (turn % 3 === 1 ? 6 : 2);
const hp = 9,
  foe = 5;
function initial() {
  return {
    result: "play" as "play" | "lost" | "won",
    hp,
    maxHp: hp,
    foe,
    maxFoe: foe,
    attack: attack(0),
    rank: 1,
    tonics: 1,
    turn: 0,
  };
}
export type State = ReturnType<typeof initial>;
export const solution: Move[] = ["strike", "guard", "strike", "strike", "guard", "strike", "strike"];
export const game: Game<State, Move> = {
  slots: 1,
  tickMs: 100,
  initial,
  accepts: (value): value is Move => moves.some(move => move === value),
  legal: (s, _slot, move) => move !== "potion" || s.tonics > 0,
  step(state, [move]) {
    if (move === "reset") return initial();
    const s = { ...state };
    if (s.result !== "play") return s;

    if (!move) return s;
    if (move === "potion") {
      if (!s.tonics) return s;
      s.tonics--;
      s.hp = Math.min(s.maxHp, s.hp + 6);
    }
    if (move === "strike") s.foe -= s.rank + 2;
    if (s.foe <= 0) {
      s.foe = 0;
      if (s.rank === 2) s.result = "won";
      else {
        s.rank++;
        s.foe = s.maxFoe = 11;
        s.turn = 0;
      }
    } else {
      if (move !== "guard") s.hp = Math.max(0, s.hp - s.attack);
      s.turn++;
      if (!s.hp) s.result = "lost";
    }

    s.attack = attack(s.turn);
    return s;
  },
};
