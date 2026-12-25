import { overlaps } from "../../src/physics.ts";
import { defineProject } from "../../src/project.ts";
import { bots } from "./bot.ts";
import { courseOf, finished, game, homeTicks, sparkTotal } from "./game.ts";
import type { Move } from "./motion.ts";

export const project = defineProject(game, {
  gameId: "lantern-leap",
  rulesRevision: "1",
  bots,
  maxTicks: 3000,
  done: finished,
  invariant(state) {
    const course = courseOf(state);
    for (const [slot, { x, y, vx, vy, width, height }] of state.players.entries()) {
      if (course.solids.some(box => overlaps(box, { x, y, width, height })))
        return `Runner ${slot} is inside a solid`;
      if (![x, y, vx, vy].every(value => Number.isInteger(value * 1024)))
        return `Runner ${slot} left the grid of 1/1024`;
      if (y > course.height) return `Runner ${slot} fell and did not return`;
    }
    if (new Set(state.sparks).size !== state.sparks.length) return "A spark counts twice";
    if (state.lit >= course.lanterns.length) return "The great lantern counts as a checkpoint";
    if (state.left < 0 || state.left > homeTicks || (state.left && state.over))
      return "The countdown is wrong";
    return undefined;
  },
  commands: ({ players }, slot) => {
    const presses = players[slot]?.hold.presses ?? 0;
    return ([-1, 0, 1] as const).flatMap(x => [
      { x, jump: false, presses },
      { x, jump: true, presses },
      { x, jump: true, presses: (presses + 1) % 256 },
      // A tap that ends within one tick.
      { x, jump: false, presses: (presses + 1) % 256 },
    ]) satisfies Move[];
  },
  report: ({ time, saved, sparks, players }) => ({
    seconds: (time * game.tickMs) / 1000,
    sparks: `${saved + sparks.length}/${sparkTotal}`,
    falls: players.map(({ falls }) => falls),
  }),
});
