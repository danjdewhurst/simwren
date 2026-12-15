import { simulate } from "../../src/game.ts";
import { runBots } from "../../src/testing/runner.ts";
import { game, type Point } from "./game.ts";

const frames: (readonly (Point | null)[])[] = [];
const result = runBots(game, {
  // One bot reacts immediately. Its opponent samples the field every third tick from tick 1.
  bots: [state => state.seed, (state, tick) => (tick % 3 === 1 ? state.seed : null)],
  maxTicks: 500,
  done: state => state.winner !== null,
  onStep: inputs => frames.push(inputs),
});
const { state, ticks } = result;
const replay = simulate(game, frames);
const repeatable = JSON.stringify(replay) === JSON.stringify(state);
const ok = repeatable && result.ok;
console.log(
  JSON.stringify({
    ok,
    repeatable,
    ticks,
    winner: state.winner,
    scores: state.birds.map(b => b.score),
  }),
);
if (!result.ok) console.error(`Tick ${result.tick}: ${result.reason}`);
if (!ok) process.exitCode = 1;
