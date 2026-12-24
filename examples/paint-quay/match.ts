import { defineProject } from "../../src/project.ts";
import { bots } from "./bot.ts";
import { game, initial, invariant, type Move, moves, roundTicks, slots } from "./game.ts";

// Bots join no room, so each seat starts active.
const start = (seed: number) => initial(seed, slots);

export const project = defineProject(
  { ...game, initial: () => start(1) },
  {
    gameId: "paint-quay",
    rulesRevision: "1",
    bots,
    maxTicks: roundTicks,
    done: state => state.rest > 0,
    invariant,
    start,
    commands: () => Object.keys(moves) as Move[],
    report: ({ result }) => ({ winner: result[0]?.slot, tiles: result[0]?.score }),
  },
);
