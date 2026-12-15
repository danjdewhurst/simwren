import { defineProject } from "simwren/project";
import { game } from "./game.ts";

export default defineProject(game, {
  gameId: "consumer",
  rulesRevision: "1",
  bots: [view => Number(view) + 1, () => null],
  maxTicks: 2,
  done: state => state.hidden === 1,
  report: state => ({ complete: state.hidden === 1 }),
});
