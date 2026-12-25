import { defineProject } from "../../src/project.ts";
import { bots } from "./bot.ts";
import { game, initial, invariant, type Move, revealTicks, shuffled, turnTicks } from "./game.ts";
import { encode, slots } from "./ink.ts";
import { words } from "./words.ts";

// Bots join no room, so each seat starts active. One round needs one word for each seat.
const start = (seed: number) => initial(shuffled(seed).slice(0, slots), slots);

export const project = defineProject(
  { ...game, initial: () => start(1) },
  {
    gameId: "foggy-pane",
    rulesRevision: "1",
    bots,
    maxTicks: slots * (turnTicks + revealTicks) + 10,
    done: state => state.phase === "final",
    invariant,
    start,
    commands({ turn, sent: n, word }): Move[] {
      const mark = { turn, n };
      const line = (points: number) => encode(Array.from({ length: points }, (_, i) => ({ x: i, y: 9 })));
      return [
        "start",
        { ...mark, line: line(1), wide: true, more: false },
        { ...mark, line: line(64), wide: false, more: true },
        { ...mark, tool: "undo" },
        { ...mark, tool: "clear" },
        { ...mark, guess: word || words[n % words.length] || "kite" },
        { ...mark, guess: "zzz" },
        { ...mark, turn: turn + 1, guess: "too early" },
      ];
    },
    // A report is developer output, so it names no word.
    report: ({ result, turn }) => ({ turns: turn, winner: result[0]?.slot, points: result[0]?.score }),
  },
);
