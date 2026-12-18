import { trial } from "./explore.ts";

console.log(JSON.stringify([false, true].flatMap(coop => [trial(coop, false), trial(coop, true)])));
