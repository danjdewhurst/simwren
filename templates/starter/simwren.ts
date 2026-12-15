import { defineProject } from "simwren/project";
import { game } from "./game.ts";

export default defineProject(game, {
  gameId: "last-light",
  rulesRevision: "1",
  bots: [
    state => (state.turn === 0 ? (state.lights >= 2 ? 2 : 1) : null),
    state => (state.turn === 1 ? 1 : null),
  ],
  maxTicks: 11,
  done: state => state.winner !== null,
  report: state => ({ winner: state.winner }),
});
