import { simulate } from "simwren";
import { game, frames } from "./game.ts";

const state = simulate(game, frames);
console.log(JSON.stringify(game.view(state, 1)));
