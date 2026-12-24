import { defineProject } from "../../src/project.ts";
import { bots } from "./bot.ts";
import { game, initial } from "./game.ts";

export const project = defineProject(game, {
  gameId: "burrowbound",
  rulesRevision: "1",
  bots,
  maxTicks: 150,
  done: state => state.outcome !== null,
  // Call initial with the seed alone. Its second parameter is the upgrade rank.
  start: seed => initial(seed),
  report: ({ outcome, floor, gold }) => ({ outcome, floor, gold }),
});
