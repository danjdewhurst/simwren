import { defineProject } from "simwren/project";
import { game, solution } from "./game.ts";

export default defineProject(game, {
  gameId: "{{genre}}",
  rulesRevision: "1",
  bots: [(_, tick) => solution[tick - 1] ?? null],
  maxTicks: solution.length,
  done: state => state.result === "won",
  check: state =>
    state.result === "lost" ? "The demo route lost. Check the rules and solution." : undefined,
  report: state => ({ result: state.result }),
});
