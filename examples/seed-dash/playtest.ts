import { simulate } from "../../src/game.ts";
import { game, type Point } from "./game.ts";

let state = game.initial();
const frames: (Point | null)[][] = [];
for (let tick = 0; tick < 500 && state.winner === null; tick++) {
  // One bot reacts immediately. Its opponent samples the field every third tick.
  const frame = [state.seed, tick % 3 === 0 ? state.seed : null];
  frames.push(frame);
  state = game.step(state, frame);
}
const replay = simulate(game, frames);
const repeatable = JSON.stringify(replay) === JSON.stringify(state);
const ok = repeatable && state.winner !== null;
console.log(
  JSON.stringify({
    ok,
    repeatable,
    ticks: frames.length,
    winner: state.winner,
    scores: state.birds.map(b => b.score),
  }),
);
if (!ok) process.exitCode = 1;
