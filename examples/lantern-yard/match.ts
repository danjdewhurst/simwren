import { defineProject } from "../../src/project.ts";
import { game } from "./game.ts";

export const { playtest, rulesRevision } = defineProject(game, {
  gameId: "lantern-yard",
  rulesRevision: "1",
  bots: [
    (_, tick) => ({ x: 0, z: tick <= 35 ? -1 : 1, jump: 0, throw: tick % 15 === 0 ? tick : 0 }),
    (_, tick) => ({
      x: tick > 25 ? -1 : 0,
      z: tick <= 15 ? -1 : 0,
      jump: tick === 1 || tick === 22 ? tick : 0,
      throw: tick % 10 === 0 ? tick : 0,
    }),
  ],
  maxTicks: 60,
  done: s => s.view.tick === 60,
  report: s => ({ crates: s.view.crates.length, balls: s.view.balls.length }),
});
