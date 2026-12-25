import { defineProject } from "../../src/project.ts";
import { courier } from "./bot.ts";
import { game, type Move } from "./game.ts";
import { goalOf, tickMs } from "./timing.ts";

// Each tick of a trace holds the whole physics world, so this short match ends at the first hit.
export const project = defineProject(game, {
  gameId: "lantern-yard",
  rulesRevision: "3",
  bots: [courier(0), courier(1)],
  maxTicks: 600,
  done: ({ view }) => view.scores.some(Boolean),
  invariant({ view }) {
    const { players, crates, balls, scores, winner } = view;
    // Bodies sink slightly into each other before the solver parts them.
    const lost = [...players, ...crates, ...balls].find(
      ({ x, y, z }) => Math.abs(x) > 9 || Math.abs(z) > 6 || y < 0.1 || y > 8,
    );
    if (lost) return `A body left the yard at ${lost.x}, ${lost.y}, ${lost.z}`;
    const [a = 0, b = 0] = scores;
    if (winner !== null && scores[winner] !== Math.max(a, b)) return "The winner has fewer hits";
    if (Math.max(a, b) > goalOf(view) && Math.abs(a - b) > 1) return "The duel went on after a win";
    return undefined;
  },
  commands: ({ tick }) =>
    [-1, 0, 1].flatMap(x =>
      [-1, 0, 1].flatMap(z =>
        [0, tick + 1].map((press): Move => ({ x, z, jump: x ? press : 0, throw: z || !x ? press : 0 })),
      ),
    ),
  report: ({ view }) => ({ scores: view.scores, seconds: (view.tick * tickMs) / 1000 }),
});
export const { playtest, rulesRevision } = project;
