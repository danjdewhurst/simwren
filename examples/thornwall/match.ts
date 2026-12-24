import { defineProject } from "../../src/project.ts";
import { bots } from "./bot.ts";
import { game, invariant } from "./game.ts";

export const project = defineProject(game, {
  gameId: "thornwall",
  rulesRevision: "1",
  bots,
  maxTicks: 3000,
  done: state => state.outcome !== null,
  invariant,
  // The bots already build. List what they never send.
  commands: ({ thorns }) => ["ready", "restart", ...thorns.map(({ cell }) => ({ sell: cell }))],
  report: ({ outcome, wave, lives, thorns }) => ({ outcome, wave, lives, thorns: thorns.length }),
});
