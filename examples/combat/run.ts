import { simulate } from "../../src/game.ts";
import { fire, game } from "./game.ts";

const frames = [
  [fire(0, 1), fire(0, -1)],
  [null, null],
  [fire(2, 1), null],
  [null, fire(3, -1)],
];
const result = simulate(game, frames);
console.log(JSON.stringify({ health: result.fighters.map(f => f.health), hits: result.hits }));
