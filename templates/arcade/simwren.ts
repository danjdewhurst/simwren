import { defineProject } from "simwren/project";
import { game, moves, solution } from "./game.ts";

export default defineProject(game, {
  gameId: "{{genre}}",
  rulesRevision: "1",
  bots: [(_, tick) => solution[tick - 1] ?? null],
  maxTicks: solution.length,
  done: state => state.result === "won",
  check: state =>
    state.result === "lost" ? "The demo route lost. Check the rules and solution." : undefined,
  commands: () => moves,
  report: state => ({ result: state.result }),
});
